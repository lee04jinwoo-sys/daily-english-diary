"""What a review may change on an essay: its review, never the text the user kept writing meanwhile."""
import asyncio
import json
import sqlite3

import pytest

from app.services.gemini_service import gemini_service
from tests.fakes import Router
from tests.test_lean_review import review_payload, router_for

TEXT = "Many people works long hours."
NEWER = TEXT + " A paragraph written while waiting."
PAIR = {"index": 1, "corrected": "Many people work long hours.", "translation": "많은 사람이 오래 일한다.", "vocab": []}


class Paused(Router):
    """A Router whose calls of one role wait until `go` is set; `waiting` is set when the first one arrives."""

    def __init__(self, inner: Router, role: str):
        self.waiting, self.go = asyncio.Event(), asyncio.Event()
        paused, generate, marker = self, inner.aio.models.generate_content, {
            "pairs": "[문장별 다시 쓰기]", "detect": "[오류 탐지]"}[role]

        class Models:
            async def generate_content(self, *a, **k):
                if marker in k["contents"]:
                    paused.waiting.set()
                    await paused.go.wait()
                return await generate(*a, **k)

        class Aio:
            models = Models()
        self.aio = Aio()


async def new_essay(client, content=TEXT):
    e = (await client.post("/api/essays", json={"prompt": "Work?", "essay_type": "free"})).json()
    if content:
        await client.patch(f"/api/essays/{e['id']}", json={"content": content})
    return e["id"]


async def get(client, essay_id):
    return (await client.get(f"/api/essays/{essay_id}")).json()


def rows(path, sql, *args):
    with sqlite3.connect(path) as con:
        return con.execute(sql, args).fetchall()


async def start_review(client, monkeypatch, essay_id, url="/api/review", text=TEXT):
    slow = Paused(router_for(review_payload()), "detect")
    monkeypatch.setattr(gemini_service, "_client", slow)
    task = asyncio.create_task(client.post(url, json={"essay_id": essay_id, "content": text}))
    await slow.waiting.wait()
    return slow, task


@pytest.mark.anyio
@pytest.mark.parametrize("url", ["/api/review", "/api/review/stream"])
async def test_text_saved_during_the_review_is_kept(client, monkeypatch, url):
    essay_id = await new_essay(client)
    slow, task = await start_review(client, monkeypatch, essay_id, url)
    await client.patch(f"/api/essays/{essay_id}", json={"content": NEWER, "prompt": "Work today?"})
    slow.go.set()
    assert (await task).status_code == 200
    e = await get(client, essay_id)
    assert e["content"] == NEWER and e["word_count"] == len(NEWER.split()) and e["prompt"] == "Work today?"
    assert e["is_reviewed"] is True and e["review"]["original_text"] == TEXT
    first = (await client.get(f"/api/essays/{essay_id}/suggestions")).json()[0]
    assert TEXT[first["start_idx"]:first["end_idx"]] == first["original_phrase"]


@pytest.mark.anyio
async def test_reviewing_an_older_text_does_not_put_it_back(client, monkeypatch):
    """A window that still shows an old text asks for a review of it."""
    essay_id = await new_essay(client, NEWER)
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload()))
    await client.post("/api/review", json={"essay_id": essay_id, "content": TEXT})
    e = await get(client, essay_id)
    assert e["content"] == NEWER and e["review"]["original_text"] == TEXT


@pytest.mark.anyio
async def test_an_essay_without_text_gets_the_reviewed_text(client, monkeypatch):
    essay_id = await new_essay(client, "")
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload()))
    await client.post("/api/review", json={"essay_id": essay_id, "content": TEXT})
    e = await get(client, essay_id)
    assert e["content"] == TEXT and e["word_count"] == len(TEXT.split())


@pytest.mark.anyio
@pytest.mark.parametrize("url", ["/api/review", "/api/review/stream"])
async def test_a_review_of_a_deleted_essay_leaves_nothing_behind(client, monkeypatch, fresh_db, url):
    essay_id = await new_essay(client)
    slow, task = await start_review(client, monkeypatch, essay_id, url)
    await client.delete(f"/api/essays/{essay_id}")
    slow.go.set()
    res = await task
    if url.endswith("stream"):
        assert json.loads(res.text.strip().split("\n")[-1])["event"] == "error"
    else:
        assert res.status_code == 404
    assert rows(fresh_db, "SELECT COUNT(*) FROM essay_suggestions") == [(0,)]
    assert (await client.get("/api/stats")).json()["total_errors"] == 0


@pytest.mark.anyio
async def test_corrections_left_by_an_essay_that_is_gone_are_not_counted(client, monkeypatch, fresh_db):
    essay_id = await new_essay(client)
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload()))
    await client.post("/api/review", json={"essay_id": essay_id, "content": TEXT})
    with sqlite3.connect(fresh_db) as con:      # what an older version left in the database
        con.execute("DELETE FROM essays")
    stats = (await client.get("/api/stats")).json()
    assert stats["total_errors"] == 0 and stats["category_counts"] == {}


@pytest.mark.anyio
async def test_late_sentence_pairs_do_not_bring_an_old_review_back(client, monkeypatch):
    essay_id = await new_essay(client)
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload()))
    await client.post("/api/review", json={"essay_id": essay_id, "content": TEXT})
    slow = Paused(router_for(review_payload(), pairs={"pairs": [PAIR]}), "pairs")
    monkeypatch.setattr(gemini_service, "_client", slow)
    late = asyncio.create_task(client.post(f"/api/essays/{essay_id}/sentence-pairs"))
    await slow.waiting.wait()

    fixed = "Many people work long hours. I agree."
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload(suggestions=[])))
    await client.patch(f"/api/essays/{essay_id}", json={"content": fixed})
    await client.post("/api/review", json={"essay_id": essay_id, "content": fixed})
    slow.go.set()
    assert (await late).status_code == 409
    e = await get(client, essay_id)
    assert e["review"]["original_text"] == fixed and e["review"]["sentence_pairs"] == []


@pytest.mark.anyio
async def test_sentence_pairs_are_stored_without_touching_the_rest(client, monkeypatch):
    essay_id = await new_essay(client)
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload(), pairs={"pairs": [PAIR]}))
    await client.post("/api/review", json={"essay_id": essay_id, "content": TEXT})
    before = await get(client, essay_id)
    await client.patch(f"/api/essays/{essay_id}", json={"content": NEWER})
    pairs = (await client.post(f"/api/essays/{essay_id}/sentence-pairs")).json()
    after = await get(client, essay_id)
    assert after["content"] == NEWER
    assert after["review"] == {**before["review"], "sentence_pairs": pairs} and len(pairs) == 1
