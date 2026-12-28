"""scripts/compare_reviews.py re-reviews saved essays without writing to the database."""
import importlib.util
import json
import sqlite3
from pathlib import Path

import pytest

from app.core.config import settings
from app.services.gemini_service import ERROR_RUNS, gemini_service
from tests.test_lean_review import _reviewed_essay, review_payload, router_for

BAND = {"band": 6.0, "comment": "", "spread": 0.0}
OLD_RUBRIC = {"task_response": BAND, "coherence": BAND, "lexical": BAND, "grammar": BAND, "overall_band": 6.0}


@pytest.mark.anyio
@pytest.mark.parametrize("rubric", [None, OLD_RUBRIC])
async def test_it_compares_reviews_with_and_without_bands(client, monkeypatch, fresh_db, tmp_path, capsys, rubric):
    essay_id, _, _ = await _reviewed_essay(client, monkeypatch)
    with sqlite3.connect(fresh_db) as con:
        con.execute("UPDATE essays SET review_json = json_set(review_json, '$.rubric', json(?))", (json.dumps(rubric),))
        before = con.execute("SELECT * FROM essays").fetchall()
    path = Path(__file__).resolve().parents[1] / "scripts" / "compare_reviews.py"
    spec = importlib.util.spec_from_file_location("compare_reviews", path)
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    monkeypatch.setattr(script, "OUT_DIR", tmp_path / "eval")
    monkeypatch.setattr(settings, "REVIEW_METRICS_PATH", None)
    monkeypatch.setattr(gemini_service, "_verify", gemini_service._verify)   # the script replaces it: undone afterwards
    monkeypatch.setattr(gemini_service, "_client", router_for(review_payload()))

    await script.main([])

    [result] = json.loads(next((tmp_path / "eval").glob("compare-*.json")).read_text())
    assert result["id"] == essay_id and len(result["verify_runs"]) == ERROR_RUNS
    assert "bands" not in capsys.readouterr().out
    with sqlite3.connect(fresh_db) as con:
        assert con.execute("SELECT * FROM essays").fetchall() == before
