"""Model answers that are cut off, badly quoted, oddly shaped or hold nulls: asked again or read safely,
never taken for "no mistakes" or an empty feedback."""
import asyncio
import json
import os

import pytest

from app.core.config import settings
from app.services import claude_cli
from app.services.gemini_service import gemini_service
from tests.fakes import MAIN, Router, accept_all, role_of
from tests.test_lean_review import CONTENT, PAIRS, _reviewed_essay, review_payload, router_for
from tests.test_sentence_pairs import pair

DETECT = {"suggestions": [
    {"sentence": 1, "original_phrase": "Many people works", "suggested_phrase": "Many people work", "tier": "accuracy",
     "category": "Grammar", "subcategory": "수일치", "explanation": "주어가 복수입니다."}]}


@pytest.fixture
def cli(monkeypatch):
    """Runs the review through the real CLI parser; `answers[role]` is raw model text, one item per call (the last repeats)."""
    answers = {"main": [json.dumps(MAIN)], "detect": [json.dumps(DETECT)], "verify": [json.dumps(accept_all(1))]}
    calls = []

    async def run(args, stdin, cwd, timeout):
        role = role_of(stdin)
        calls.append(role)
        queue = answers[role]
        text = queue.pop(0) if len(queue) > 1 else queue[0]
        return 0, json.dumps({"is_error": False, "result": text, "usage": {}}), ""

    monkeypatch.setattr(settings, "REVIEW_BACKEND", "claude_cli")
    monkeypatch.setattr(claude_cli, "_run", run)
    return answers, calls


async def review(client, content=CONTENT):
    e = (await client.post("/api/essays", json={"prompt": "Work?", "essay_type": "free"})).json()
    return e["id"], await client.post("/api/review", json={"essay_id": e["id"], "content": content})


# --- broken JSON ---------------------------------------------------------------

@pytest.mark.parametrize("text", [
    json.dumps(MAIN)[:-40],                                                       # cut off near the end
    'Here it is: {"suggestions": [{"a": 1}, {"explanation": "a "quoted" word"}]}',  # an unescaped quote
    '[{"id": "a", "sentence": "x"}, {"id": "b", "sentence": "y',                  # a cut-off list
    "{'items': [{\"id\": \"a\"}]}",
])
def test_a_broken_answer_is_an_error_not_one_of_its_pieces(text):
    with pytest.raises(json.JSONDecodeError):
        claude_cli.parse_json_text(text)


@pytest.mark.parametrize("text", [
    'I looked at [S1] and [1] first. {"items": [{"id": "a"}]}',
    'Result:\n[{"id": "a"}]\nDone.',
])
def test_brackets_in_the_prose_are_passed_over(text):
    data = claude_cli.parse_json_text(text)
    assert (data["items"] if isinstance(data, dict) else data) == [{"id": "a"}]


@pytest.mark.anyio
async def test_a_cut_off_feedback_is_asked_again(client, cli):
    answers, calls = cli
    answers["main"] = [json.dumps(MAIN)[:-40], json.dumps(MAIN)]
    _, res = await review(client)
    assert res.status_code == 200 and calls.count("main") == 2
    assert res.json()["overall_feedback"] == MAIN["overall_feedback"]
    assert res.json()["upgraded_text"] == MAIN["upgraded_text"]


@pytest.mark.anyio
@pytest.mark.parametrize("role,text", [
    ("main", json.dumps(MAIN)[:-40]),
    ("main", json.dumps([MAIN])),
    ("main", json.dumps(MAIN["argument"])),
    ("detect", '{"suggestions": [{"original_phrase": "a "b" c"}]}'),
    ("detect", json.dumps({"errors": []})),
])
async def test_an_answer_that_stays_unusable_fails_the_review_and_saves_nothing(client, cli, role, text):
    answers, _ = cli
    answers[role] = [text]
    essay_id, res = await review(client)
    assert res.status_code == 502
    assert (await client.get(f"/api/essays/{essay_id}")).json()["is_reviewed"] is False


@pytest.mark.anyio
async def test_a_card_answer_without_its_rows_is_asked_again(monkeypatch):
    answers = [{"id": "a", "sentence": "inner piece"}, {"items": [{"id": "a"}]}]

    async def fake(prompt, model=None, run=None):
        return answers.pop(0), {}

    monkeypatch.setattr(claude_cli, "generate_json", fake)
    assert await gemini_service._card_call("p") == [{"id": "a"}]


# --- null and odd fields ----------------------------------------------------------

@pytest.mark.anyio
@pytest.mark.parametrize("over", [
    {"overall_feedback": None},
    {"key_expressions": None},
    {"argument": None, "revision_focus": None, "upgraded_text": None},
    {"key_expressions": [{"expression": "work hard", "meaning": None, "synonyms": None, "example": None, "pos": None,
                          "explanation": None}]},
])
async def test_a_null_in_the_feedback_does_not_fail_the_review(client, monkeypatch, over):
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload(**over)))
    _, res = await review(client)
    assert res.status_code == 200, res.text
    assert "None" not in json.dumps(res.json())


@pytest.mark.anyio
async def test_a_null_in_a_correction_or_pattern_does_not_fail_the_review(client, monkeypatch):
    item = {**DETECT["suggestions"][0], "explanation": None, "subcategory": None, "tier": None, "category": None}
    monkeypatch.setattr(gemini_service, "_client", Router(detect={"suggestions": [item]}, verify=accept_all(1)))
    _, res = await review(client)
    assert res.status_code == 200, res.text
    [s] = res.json()["suggestions"]
    assert (s["explanation"], s["subcategory"], s["tier"], s["category"]) == ("", "기타 문법", "accuracy", "Grammar")


@pytest.mark.anyio
async def test_sentence_pairs_as_a_bare_list_are_accepted(client, monkeypatch):
    essay_id, _, _ = await _reviewed_essay(client, monkeypatch, PAIRS["pairs"])
    assert (await client.post(f"/api/essays/{essay_id}/sentence-pairs")).status_code == 200


@pytest.mark.anyio
@pytest.mark.parametrize("bad", [{"pairs": None}, {"pairs": "none"}, "text", [1, 2]])
async def test_sentence_pairs_of_an_unexpected_shape_are_retried_then_502(client, monkeypatch, bad):
    essay_id, _, rec = await _reviewed_essay(client, monkeypatch, bad, bad)
    assert (await client.post(f"/api/essays/{essay_id}/sentence-pairs")).status_code == 502
    assert rec.count("pairs") == 2


@pytest.mark.anyio
async def test_null_vocabulary_fields_of_a_pair_are_empty(client, monkeypatch):
    good = {"pairs": [pair(1, vocab=[{"word": "work", "meaning": None, "pos": None}]), pair(2, vocab={"word": "x"})]}
    essay_id, _, _ = await _reviewed_essay(client, monkeypatch, good)
    res = await client.post(f"/api/essays/{essay_id}/sentence-pairs")
    assert res.status_code == 200, res.text
    assert res.json()[0]["vocab"] == [{"word": "work", "meaning": "", "pos": ""}] and res.json()[1]["vocab"] == []


@pytest.mark.anyio
async def test_a_lookup_without_a_meaning_says_so_with_an_empty_meaning(client, monkeypatch):
    """The gateway writes a meaning only when it is empty; a placeholder text would end up on the card."""
    monkeypatch.setattr(gemini_service, "_client", Router(main={"word": "work", "phonetic": None, "synonyms": None}))
    res = await client.post("/api/dict/lookup", json={"word": "work"})
    assert res.status_code == 200, res.text
    assert res.json()["meaning"] == "" and res.json()["phonetic"] == ""


# --- verdicts ----------------------------------------------------------------------

async def verified_with(client, monkeypatch, verdicts):
    monkeypatch.setattr(gemini_service, "_client", Router(detect=DETECT, verify={"verdicts": verdicts, "patterns": []}))
    _, res = await review(client)
    return res.json()["suggestions_verified"], len(res.json()["suggestions"])


@pytest.mark.anyio
@pytest.mark.parametrize("verdicts,expected", [
    ([], (False, 1)),                              # judged nothing: kept, but not verified
    ([{"id": "1", "valid": True}], (False, 1)),
    ([{"id": "c1", "valid": "true"}], (True, 1)),
    ([{"id": "c1", "valid": False}], (True, 0)),   # a real rejection stays one
])
async def test_only_a_verdict_on_a_candidate_can_remove_it(client, monkeypatch, verdicts, expected):
    assert await verified_with(client, monkeypatch, verdicts) == expected


# --- location and ids ----------------------------------------------------------------

def detect_one(sentence, original, suggested):
    return {"suggestions": [{"sentence": sentence, "original_phrase": original, "suggested_phrase": suggested,
                             "tier": "accuracy", "category": "Grammar", "subcategory": "전치사", "explanation": "x"}]}


@pytest.mark.anyio
@pytest.mark.parametrize("content,sentence,original,suggested,corrected", [
    ("The cat is at home.", 1, "at", "in", "The cat is in home."),
    ("The cat is at home.", None, "at", "in", "The cat is in home."),
    ("He said (yes ) and left.", 1, "(yes )", "(yes)", "He said (yes) and left."),
])
async def test_a_short_word_is_not_found_inside_a_longer_one(client, monkeypatch, content, sentence, original, suggested, corrected):
    monkeypatch.setattr(gemini_service, "_client", Router(detect=detect_one(sentence, original, suggested), verify=accept_all(1)))
    _, res = await review(client, content)
    assert res.json()["corrected_text"] == corrected


@pytest.mark.anyio
async def test_the_same_mistake_keeps_its_id_in_a_later_review(client, monkeypatch):
    monkeypatch.setattr(gemini_service, "_client", Router(detect=DETECT, verify=accept_all(1)))
    essay_id, first = await review(client)
    monkeypatch.setattr(gemini_service, "_client", Router(
        detect={"suggestions": [{**DETECT["suggestions"][0], "sentence": 2}]}, verify=accept_all(1)))
    again = await client.post("/api/review", json={"essay_id": essay_id, "content": "New first line.\n" + CONTENT})
    assert [s["id"] for s in again.json()["suggestions"]] == [s["id"] for s in first.json()["suggestions"]]
    monkeypatch.setattr(gemini_service, "_client", Router(detect=DETECT, verify=accept_all(1)))
    _, other = await review(client)      # another essay with the same sentence is another mistake
    assert len(other.json()["suggestions"]) == 1
    assert first.json()["suggestions"][0]["id"] != other.json()["suggestions"][0]["id"]


@pytest.mark.anyio
async def test_a_repeated_sentence_with_the_same_mistake_gets_two_ids(client, monkeypatch):
    items = [{**DETECT["suggestions"][0], "sentence": n} for n in (1, 2)]
    monkeypatch.setattr(gemini_service, "_client", Router(detect={"suggestions": items}, verify=accept_all(2)))
    essay_id, res = await review(client, "Many people works. Many people works.")
    assert res.status_code == 200, res.text
    ids = [s["id"] for s in (await client.get(f"/api/essays/{essay_id}/suggestions")).json()]
    assert len(ids) == 2 and len(set(ids)) == 2


@pytest.mark.anyio
async def test_the_streamed_corrections_already_have_their_final_ids(client, monkeypatch):
    monkeypatch.setattr(gemini_service, "_client", Router(detect=DETECT, verify=accept_all(1)))
    e = (await client.post("/api/essays", json={"prompt": "Work?", "essay_type": "free"})).json()
    res = await client.post("/api/review/stream", json={"essay_id": e["id"], "content": CONTENT})
    events = {m["event"]: m["data"] for m in map(json.loads, res.text.strip().split("\n"))}
    assert events["corrections"]["suggestions"][0]["id"] == events["done"]["suggestions"][0]["id"]


# --- the CLI process -------------------------------------------------------------------

def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


@pytest.mark.anyio
async def test_a_cancelled_call_does_not_leave_its_process_running(tmp_path):
    pid_file = tmp_path / "pid"
    task = asyncio.create_task(claude_cli._run(
        ["/bin/sh", "-c", f"echo $$ > {pid_file}; exec sleep 30"], "", str(tmp_path), 60))
    while not (pid_file.exists() and pid_file.read_text().strip()):
        await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not alive(int(pid_file.read_text()))


@pytest.mark.anyio
async def test_a_call_that_times_out_is_stopped_and_reported(tmp_path):
    with pytest.raises(claude_cli.ClaudeCliError, match="timed out"):
        await claude_cli._run(["/bin/sh", "-c", "exec sleep 30"], "", str(tmp_path), 0.05)
