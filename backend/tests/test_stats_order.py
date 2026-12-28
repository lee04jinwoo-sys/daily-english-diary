"""Stats trends follow the order essays were written, not calendar dates.

- Every essay with text gets a number (1, 2, 3 ...) in creation order; the same number is used
  in essay_trends and writing_trends.
- Two essays written on the same day are two points, not one merged day.
- Averages are over essays.
"""
import sqlite3

import pytest

from app.services.gemini_service import gemini_service
from tests.fakes import Router, accept_all


def text(n):
    return " ".join(f"Line {i} has teh error." for i in range(n))  # 5 words per sentence


async def essay(client, monkeypatch, n_sentences, n_errors=0, review=True, minutes=10):
    e = (await client.post("/api/essays", json={"prompt": "Topic?", "essay_type": "free"})).json()
    if n_sentences:
        await client.patch(f"/api/essays/{e['id']}", json={"content": text(n_sentences), "writing_seconds": minutes * 60})
    if review:
        cands = [{"sentence": i + 1, "original_phrase": "has teh error", "suggested_phrase": "has the error",
                  "tier": "accuracy", "category": "Spelling", "subcategory": "철자", "explanation": "x"}
                 for i in range(n_errors)]
        monkeypatch.setattr(gemini_service, "_client", Router(detect={"suggestions": cands}, verify=accept_all(n_errors)))
        assert (await client.post("/api/review", json={"essay_id": e["id"], "content": text(n_sentences)})).status_code == 200
    return e["id"]


@pytest.mark.anyio
async def test_trends_are_per_essay_and_numbered_in_writing_order(client, monkeypatch):
    a = await essay(client, monkeypatch, 20, n_errors=10)            # 1: 100 words, 10/100
    await essay(client, monkeypatch, 0, review=False)                  # empty draft: no number
    await essay(client, monkeypatch, 20, review=False)                 # 2: written, not reviewed
    c = await essay(client, monkeypatch, 40, n_errors=2)               # 3: 200 words, 1/100 (same day as 1)

    s = (await client.get("/api/stats")).json()
    assert "daily_trends" not in s

    t = s["essay_trends"]
    assert [(x["essay_id"], x["number"]) for x in t] == [(a, 1), (c, 3)]
    assert [x["word_count"] for x in t] == [100, 200]
    assert [x["error_density"] for x in t] == [10.0, 1.0]
    assert t[0]["date"] == t[1]["date"]                                 # same day, still two points
    assert [w["number"] for w in s["writing_trends"]] == [1, 3]
    assert s["avg_error_density"] == 5.5                                # mean over essays


@pytest.mark.anyio
async def test_words_added_after_the_review_do_not_make_errors_look_rarer(client, monkeypatch):
    essay_id = await essay(client, monkeypatch, 10, n_errors=1)        # 50 words, 1 error
    await client.patch(f"/api/essays/{essay_id}", json={"content": text(40)})   # 200 words, not reviewed again
    s = (await client.get("/api/stats")).json()
    assert s["essay_trends"][0]["error_density"] == s["essay_trends"][0]["accuracy_density"] == 2.0
    assert s["avg_error_density"] == 2.0
    w = s["writing_trends"][0]
    assert w["error_density"] == w["accuracy_density"] == 2.0
    # speed still counts every word: the writing time covers them too
    assert (w["word_count"], w["wpm"], s["essay_trends"][0]["word_count"]) == (200, 20.0, 200)


@pytest.mark.anyio
@pytest.mark.parametrize("damaged", ['{"original_text": "cut o', "[1, 2]", '"text"', "5", '{"suggestions": 5, "original_text": 7}'])
async def test_a_damaged_review_does_not_stop_the_statistics(client, monkeypatch, fresh_db, damaged):
    broken = await essay(client, monkeypatch, 10, n_errors=1)
    good = await essay(client, monkeypatch, 20, n_errors=2)
    with sqlite3.connect(fresh_db) as con:
        con.execute("UPDATE essays SET review_json = ? WHERE id = ?", (damaged, broken))
    res = await client.get("/api/stats")
    assert res.status_code == 200
    s = res.json()
    assert s["total_essays"] == 2 and good in [t["essay_id"] for t in s["essay_trends"]]


@pytest.mark.anyio
async def test_an_old_review_without_its_text_uses_the_essays_words(client, monkeypatch, fresh_db):
    essay_id = await essay(client, monkeypatch, 10, n_errors=1)
    with sqlite3.connect(fresh_db) as con:
        con.execute("UPDATE essays SET review_json = json_remove(review_json, '$.original_text') WHERE id = ?", (essay_id,))
    assert (await client.get("/api/stats")).json()["essay_trends"][0]["error_density"] == 2.0


@pytest.mark.anyio
async def test_mistake_examples_carry_the_whole_corrected_sentence(client, monkeypatch):
    content = "I loves the pets and he like cats. A fragment with teh error"
    cands = [{"sentence": n, "original_phrase": o, "suggested_phrase": s, "tier": "accuracy", "category": "Grammar",
              "subcategory": "수일치", "explanation": "x"}
             for n, o, s in [(1, "I loves", "I love"), (1, "he like", "he likes"), (2, "teh", "the")]]
    monkeypatch.setattr(gemini_service, "_client", Router(detect={"suggestions": cands}, verify=accept_all(3)))
    e = (await client.post("/api/essays", json={"prompt": "Topic?", "essay_type": "free"})).json()
    await client.patch(f"/api/essays/{e['id']}", json={"content": content})
    assert (await client.post("/api/review", json={"essay_id": e["id"], "content": content})).status_code == 200
    await client.patch(f"/api/essays/{e['id']}", json={"content": "Another text by now."})
    [top] = (await client.get("/api/stats")).json()["top_subcategories"]
    whole = "I love the pets and he likes cats."
    assert {x["original"]: x["sentence"] for x in top["examples"]} == {
        "I loves": whole, "he like": whole, "teh": ""}      # not a complete sentence: nothing to put on a card
