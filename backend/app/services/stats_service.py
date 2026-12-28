import datetime
import difflib
import json
import re
from collections import defaultdict
from types import SimpleNamespace
from typing import Dict, List, Optional

import aiosqlite

from app.core.config import settings
from app.schemas.stats import (
    DailyActivity, EssayTrendItem, MistakeSample, StatsResponse, WritingTrendItem,
)
from app.services.essay_service import current_streak
from app.services.grammar_metrics import grammar_metrics
from app.services.text_utils import corrected_sentence


def _avg(xs: List[float], digits: int = 2) -> float:
    return round(sum(xs) / len(xs), digits) if xs else 0.0


# Changes smaller than these are treated as noise when comparing an essay with its baseline.
WPM_NOISE = 0.10          # 10% of the baseline speed
ACCURACY_NOISE = 0.15     # 15% of the baseline must-fix density ...
ACCURACY_NOISE_FLOOR = 0.5  # ... but at least 0.5 per 100 words
BASELINE_ESSAYS = 3
MIN_WRITING_SECONDS = 60


def writing_signal(base_wpm: Optional[float], base_acc: Optional[float], wpm: float, acc: float) -> Optional[str]:
    """How an essay compares with the baseline in speed (wpm) and must-fix errors per 100 words (acc)."""
    if base_wpm is None or base_acc is None:
        return None
    faster = wpm > base_wpm * (1 + WPM_NOISE)
    slower = wpm < base_wpm * (1 - WPM_NOISE)
    band = max(base_acc * ACCURACY_NOISE, ACCURACY_NOISE_FLOOR)
    more_errors = acc > base_acc + band
    fewer_errors = acc < base_acc - band
    if faster:
        return "rushed" if more_errors else "improving"
    if slower:
        return "careful" if fewer_errors else "declining" if more_errors else "slower"
    if fewer_errors:
        return "improving"
    if more_errors:
        return "declining"
    return "steady"


def essay_numbers(essays) -> Dict[str, int]:
    """1, 2, 3 ... for essays with text, in the order they were created."""
    numbers: Dict[str, int] = {}
    for e in essays:
        if (e["word_count"] or 0) > 0:
            numbers[e["id"]] = len(numbers) + 1
    return numbers


def _readable_review(review_json: Optional[str]) -> Optional[dict]:
    """The stored review, or None when there is none or it is damaged: one bad row must not stop the statistics."""
    try:
        review = json.loads(review_json) if review_json else None
    except ValueError:
        return None
    if not isinstance(review, dict):
        return None
    suggestions = review.get("suggestions")
    text = review.get("original_text")
    return {**review,
            "suggestions": [s for s in suggestions if isinstance(s, dict)] if isinstance(suggestions, list) else [],
            "original_text": text if isinstance(text, str) else ""}


def _reviewed_words(review: dict, essay) -> int:
    """Words of the text the corrections were counted in. The essay may have grown since its review, so its own
    word count would make the errors look rarer; old reviews without their text fall back to it."""
    return len(review["original_text"].split()) or essay["word_count"]


def _writing_trends(essays, tier_counts, numbers: Dict[str, int], reviews: Dict[str, dict]) -> List[WritingTrendItem]:
    items: List[WritingTrendItem] = []
    baseline: List[WritingTrendItem] = []  # non-revision essays only
    for e in essays:
        words, seconds = e["word_count"] or 0, e["writing_seconds"] or 0
        if e["id"] not in reviews or words == 0 or seconds < MIN_WRITING_SECONDS:
            continue
        reviewed_words = _reviewed_words(reviews[e["id"]], e)
        tiers = tier_counts[e["id"]]
        minutes = seconds / 60
        wpm = words / minutes  # current words: the time also covers what was typed after the review
        acc = tiers.get("accuracy", 0) * 100 / reviewed_words
        recent = baseline[-BASELINE_ESSAYS:]
        base_wpm = sum(b.wpm for b in recent) / len(recent) if recent else None
        base_acc = sum(b.accuracy_density for b in recent) / len(recent) if recent else None
        item = WritingTrendItem(
            essay_id=e["id"], number=numbers[e["id"]], date=e["date"], essay_type=e["essay_type"],
            is_revision=bool(e["revision_of"]), word_count=words, minutes=round(minutes, 1), wpm=round(wpm, 2),
            error_density=round(sum(tiers.values()) * 100 / reviewed_words, 2), accuracy_density=round(acc, 2),
            signal=writing_signal(base_wpm, base_acc, wpm, acc),
        )
        items.append(item)
        if not item.is_revision:
            baseline.append(item)
    return items


def _sentence_count(text: str) -> int:
    return len([s for s in re.split(r"[.!?]+", text) if s.strip()])


class StatsService:
    async def get_stats(self, today: Optional[str] = None) -> StatsResponse:
        async with aiosqlite.connect(settings.DATABASE_PATH) as db:
            db.row_factory = aiosqlite.Row
            essays = await (await db.execute("SELECT * FROM essays ORDER BY created_at")).fetchall()
            sugs = await (await db.execute(
                "SELECT essay_id, category, subcategory, tier, original_phrase, suggested_phrase, explanation, "
                "start_idx, end_idx "
                "FROM essay_suggestions WHERE essay_id IN (SELECT id FROM essays)")).fetchall()

        reviews = {e["id"]: r for e in essays if (r := _readable_review(e["review_json"])) is not None}
        by_essay: Dict[str, List[SimpleNamespace]] = defaultdict(list)
        for s in sugs:
            by_essay[s["essay_id"]].append(SimpleNamespace(**dict(s)))

        def sentence_of(s) -> str:
            text = reviews.get(s["essay_id"], {}).get("original_text") or ""
            return corrected_sentence(text, by_essay[s["essay_id"]], s["start_idx"], s["end_idx"]) or ""

        tier_counts: Dict[str, Dict[str, int]] = defaultdict(lambda: defaultdict(int))
        category_counts: Dict[str, int] = defaultdict(int)
        subcats: Dict[str, dict] = {}
        for s in sugs:
            tier_counts[s["essay_id"]][s["tier"]] += 1
            category_counts[s["category"]] += 1
            key = s["subcategory"] or s["category"]
            entry = subcats.setdefault(key, {"category": s["category"], "count": 0, "examples": []})
            entry["count"] += 1
            if len(entry["examples"]) < 3:
                entry["examples"].append({"original": s["original_phrase"], "suggested": s["suggested_phrase"],
                                          "explanation": s["explanation"], "sentence": sentence_of(s)})
        top_subcategories = [
            MistakeSample(category=v["category"], subcategory=k, count=v["count"], examples=v["examples"])
            for k, v in sorted(subcats.items(), key=lambda kv: kv[1]["count"], reverse=True)[:6]
        ]

        # Trends follow writing order: one point per reviewed essay, numbered among essays with text.
        numbers = essay_numbers(essays)
        activity: Dict[str, DailyActivity] = {}
        essay_trends: List[EssayTrendItem] = []
        total_words = total_sentences = 0

        for e in essays:
            date, words = e["date"], e["word_count"] or 0
            if words == 0:
                continue
            act = activity.setdefault(date, DailyActivity(date=date, essay_count=0, word_count=0))
            act.essay_count += 1
            act.word_count += words
            total_words += words

            review = reviews.get(e["id"])
            if review is None:
                continue
            original = review["original_text"] or e["content"]
            metrics = grammar_metrics(original, review["suggestions"])
            act.reviewed = True
            if act.best_errors_per_100 is None or metrics.errors_per_100 < act.best_errors_per_100:
                act.best_errors_per_100 = metrics.errors_per_100
            sents = _sentence_count(original)
            total_sentences += sents
            t = tier_counts[e["id"]]
            err = sum(t.values())
            reviewed_words = _reviewed_words(review, e)
            orig_w, corr_w = original.lower().split(), (review.get("corrected_text") or "").lower().split()
            nci = difflib.SequenceMatcher(None, orig_w, corr_w).ratio() * 100 if orig_w and corr_w else 0.0
            essay_trends.append(EssayTrendItem(
                essay_id=e["id"], number=numbers[e["id"]], date=date, essay_type=e["essay_type"],
                word_count=words, sentence_count=sents, error_count=err,
                error_density=round(err / reviewed_words * 100, 2),
                accuracy_density=round(t.get("accuracy", 0) / reviewed_words * 100, 2),
                idiom_density=round(t.get("idiom", 0) / reviewed_words * 100, 2),
                style_density=round(t.get("style", 0) / reviewed_words * 100, 2),
                nci=round(nci, 1),
                clean_sentence_pct=metrics.clean_sentence_pct,
            ))

        written = set(activity)
        return StatsResponse(
            total_essays=sum(a.essay_count for a in activity.values()),
            current_streak=current_streak(written, today),
            max_streak=max_streak(written),
            total_words=total_words,
            total_sentences=total_sentences,
            total_errors=len(sugs),
            avg_error_density=_avg([d.error_density for d in essay_trends]),
            avg_accuracy_density=_avg([d.accuracy_density for d in essay_trends]),
            avg_idiom_density=_avg([d.idiom_density for d in essay_trends]),
            avg_style_density=_avg([d.style_density for d in essay_trends]),
            avg_nci=_avg([d.nci for d in essay_trends], 1),
            avg_clean_sentence_pct=_avg([d.clean_sentence_pct for d in essay_trends], 1) if essay_trends else None,
            category_counts=dict(category_counts),
            top_subcategories=top_subcategories,
            daily_activity=activity,
            essay_trends=essay_trends,
            writing_trends=_writing_trends(essays, tier_counts, numbers, reviews),
        )


def max_streak(dates: set) -> int:
    days = sorted(datetime.date.fromisoformat(d) for d in dates)
    best = run = 0
    prev = None
    for d in days:
        run = run + 1 if prev and d - prev == datetime.timedelta(days=1) else 1
        best = max(best, run)
        prev = d
    return best


stats_service = StatsService()
