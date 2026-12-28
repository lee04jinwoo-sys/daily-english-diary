import datetime
import json
import logging
import uuid
from typing import List, Optional, Union

import aiosqlite

from app.core.config import settings
from app.schemas.essay import (
    EssayCreateRequest,
    EssayListItem,
    EssayListResponse,
    EssayResponse,
    EssayUpdateRequest,
)
from app.schemas.review import ReviewResponse, SentencePair, SuggestionItem
from app.services.grammar_metrics import grammar_metrics

logger = logging.getLogger(__name__)


def _count_words(text: str) -> int:
    return len(text.split()) if text and text.strip() else 0


def _connect():
    return aiosqlite.connect(settings.DATABASE_PATH)


class EssayService:
    def _row_to_response(self, row: aiosqlite.Row) -> EssayResponse:
        review = None
        if row["review_json"]:
            try:
                review = ReviewResponse(**json.loads(row["review_json"]))
            except Exception as e:
                logger.warning(f"Unreadable review for essay {row['id']}: {e}")
        return EssayResponse(
            id=row["id"],
            date=row["date"],
            topic_id=row["topic_id"],
            prompt=row["prompt"],
            essay_type=row["essay_type"],
            category=row["category"],
            content=row["content"],
            word_count=row["word_count"],
            revision_of=row["revision_of"],
            is_reviewed=review is not None,
            is_completed=bool(row["is_completed"]),
            overall_band=row["overall_band"],
            writing_seconds=row["writing_seconds"],
            review=review,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    async def create(self, req: EssayCreateRequest, content: str = "", revision_of: Optional[str] = None) -> EssayResponse:
        now = datetime.datetime.now()
        essay_id = uuid.uuid4().hex[:12]
        category = req.category or ("free" if req.topic_id is None else "general")
        async with _connect() as db:
            await db.execute(
                """INSERT INTO essays (id, date, topic_id, prompt, essay_type, category, content, word_count,
                                       revision_of, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (essay_id, req.date or now.strftime("%Y-%m-%d"), req.topic_id, req.prompt.strip(), req.essay_type, category,
                 content, _count_words(content), revision_of, now.isoformat(), now.isoformat()),
            )
            await db.commit()
        return await self.get(essay_id)

    async def get(self, essay_id: str) -> Optional[EssayResponse]:
        async with _connect() as db:
            db.row_factory = aiosqlite.Row
            row = await (await db.execute("SELECT * FROM essays WHERE id = ?", (essay_id,))).fetchone()
        return self._row_to_response(row) if row else None

    async def update(self, essay_id: str, req: EssayUpdateRequest) -> Optional[EssayResponse]:
        # Only the provided fields are written, in one statement, so a timer save and a
        # content autosave arriving together cannot overwrite each other with stale values.
        sets, params = ["updated_at = ?"], [datetime.datetime.now().isoformat()]
        if req.content is not None:
            sets += ["content = ?", "word_count = ?"]
            params += [req.content, _count_words(req.content)]
        if req.prompt is not None:
            sets.append("prompt = ?")
            params.append(req.prompt.strip())
        if req.writing_seconds is not None:
            sets.append("writing_seconds = MAX(writing_seconds, ?)")
            params.append(req.writing_seconds)
        if req.date is not None:
            sets.append("date = ?")
            params.append(req.date)
        async with _connect() as db:
            cur = await db.execute(f"UPDATE essays SET {', '.join(sets)} WHERE id = ?", (*params, essay_id))
            await db.commit()
            if cur.rowcount == 0:
                return None
        return await self.get(essay_id)

    async def revise(self, essay_id: str, today: Optional[str] = None) -> Optional[EssayResponse]:
        """Start a rewrite of the same prompt, pre-filled with the previous draft."""
        src = await self.get(essay_id)
        if not src:
            return None
        req = EssayCreateRequest(prompt=src.prompt, essay_type=src.essay_type, category=src.category,
                                 topic_id=src.topic_id, date=today)
        return await self.create(req, content=src.content, revision_of=src.id)

    async def save_review(self, essay_id: str, reviewed_text: str, review: ReviewResponse, text_before: str) -> bool:
        """Store a finished review with its corrections; False when the essay was deleted meanwhile.

        A review takes minutes and the user may go on writing, so the essay's own text is never replaced: the
        reviewed text is in review.original_text. Only an essay that had no text when the review started
        (text_before) and still has none gets the reviewed text.
        """
        async with _connect() as db:
            cur = await db.execute(
                "UPDATE essays SET overall_band = ?, review_json = ?, updated_at = ? WHERE id = ?",
                (review.rubric.overall_band if review.rubric else None, review.model_dump_json(),
                 datetime.datetime.now().isoformat(), essay_id),
            )
            if cur.rowcount == 0:
                return False
            if not text_before.strip():
                await db.execute("UPDATE essays SET content = ?, word_count = ? WHERE id = ? AND content = ?",
                                 (reviewed_text, _count_words(reviewed_text), essay_id, text_before))
            await self._write_suggestions(db, essay_id, review.suggestions)
            await db.commit()
        return True

    async def save_sentence_pairs(self, essay_id: str, review: ReviewResponse, pairs: List[SentencePair]) -> bool:
        """Store generated sentence pairs inside the review they were made from, touching nothing else.

        False when the essay has another review by now (or is gone): its pairs would not fit.
        """
        def made_from(text, suggestions):
            return text, [(s.get("id"), s["original_phrase"], s["suggested_phrase"]) for s in suggestions]

        async with _connect() as db:
            await db.execute("BEGIN IMMEDIATE")  # nothing can change the review between reading and writing it
            row = await (await db.execute("SELECT review_json FROM essays WHERE id = ?", (essay_id,))).fetchone()
            stored = json.loads(row[0]) if row and row[0] else None
            if not stored or made_from(stored["original_text"], stored.get("suggestions") or []) != made_from(
                    review.original_text, [s.model_dump() for s in review.suggestions]):
                return False
            stored["sentence_pairs"] = [p.model_dump() for p in pairs]
            await db.execute("UPDATE essays SET review_json = ? WHERE id = ?",
                             (json.dumps(stored, ensure_ascii=False), essay_id))
            await db.commit()
        return True

    async def toggle_complete(self, essay_id: str) -> Optional[EssayResponse]:
        async with _connect() as db:
            cur = await db.execute(
                "UPDATE essays SET is_completed = 1 - is_completed WHERE id = ?", (essay_id,))
            await db.commit()
            if cur.rowcount == 0:
                return None
        return await self.get(essay_id)

    async def delete(self, essay_id: str) -> bool:
        async with _connect() as db:
            await db.execute("DELETE FROM essay_suggestions WHERE essay_id = ?", (essay_id,))
            cur = await db.execute("DELETE FROM essays WHERE id = ?", (essay_id,))
            await db.commit()
            return cur.rowcount > 0

    async def search(self, query: str) -> List[str]:
        """Ids of the essays whose text contains the query (any case, any line breaks)."""
        def plain(text: Optional[str]) -> str:
            return " ".join((text or "").split()).lower()

        async with _connect() as db:
            rows = await (await db.execute("SELECT id, content FROM essays")).fetchall()
        return [id_ for id_, content in rows if plain(query) in plain(content)]

    async def list(self, today: Optional[str] = None) -> EssayListResponse:
        async with _connect() as db:
            db.row_factory = aiosqlite.Row
            rows = await (await db.execute("SELECT * FROM essays ORDER BY created_at DESC")).fetchall()
        items = []
        for r in rows:
            preview = (r["content"] or "").strip().replace("\n", " ")
            items.append(EssayListItem(
                id=r["id"],
                date=r["date"],
                prompt=r["prompt"],
                essay_type=r["essay_type"],
                category=r["category"],
                word_count=r["word_count"],
                revision_of=r["revision_of"],
                is_reviewed=bool(r["review_json"]),
                is_completed=bool(r["is_completed"]),
                overall_band=r["overall_band"],
                writing_seconds=r["writing_seconds"],
                preview=preview[:80] + ("..." if len(preview) > 80 else ""),
                updated_at=r["updated_at"],
                **review_summary(r["review_json"]),
            ))
        written_dates = {i.date for i in items if i.word_count > 0}
        return EssayListResponse(essays=items, total_count=len(items), streak=current_streak(written_dates, today))

    async def used_topic_ids(self) -> set:
        async with _connect() as db:
            rows = await (await db.execute("SELECT DISTINCT topic_id FROM essays WHERE topic_id IS NOT NULL")).fetchall()
        return {r[0] for r in rows}

    async def last_essay_topic(self) -> tuple[Optional[str], Optional[str]]:
        """(essay_type, topic_id) of the most recent essay, or (None, None)."""
        async with _connect() as db:
            row = await (await db.execute(
                "SELECT essay_type, topic_id FROM essays ORDER BY created_at DESC LIMIT 1")).fetchone()
        return (row[0], row[1]) if row else (None, None)

    async def save_suggestions(self, essay_id: str, suggestions: List[SuggestionItem]) -> None:
        async with _connect() as db:
            await self._write_suggestions(db, essay_id, suggestions)
            await db.commit()

    @staticmethod
    async def _write_suggestions(db: aiosqlite.Connection, essay_id: str, suggestions: List[SuggestionItem]) -> None:
        """Replace the essay's corrections; the caller commits."""
        now = datetime.datetime.now().isoformat()
        await db.execute("DELETE FROM essay_suggestions WHERE essay_id = ?", (essay_id,))
        for s in suggestions:
            await db.execute(
                """INSERT INTO essay_suggestions (id, essay_id, original_phrase, suggested_phrase, category,
                       subcategory, tier, explanation, start_idx, end_idx, is_applied, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (s.id or uuid.uuid4().hex[:8], essay_id, s.original_phrase, s.suggested_phrase, s.category,
                 s.subcategory, s.tier, s.explanation, s.start_idx, s.end_idx, int(s.is_applied), now),
            )

    async def get_suggestions(self, essay_id: str) -> List[SuggestionItem]:
        async with _connect() as db:
            db.row_factory = aiosqlite.Row
            rows = await (await db.execute(
                "SELECT * FROM essay_suggestions WHERE essay_id = ? ORDER BY start_idx", (essay_id,))).fetchall()
        return [
            SuggestionItem(
                id=r["id"], original_phrase=r["original_phrase"], suggested_phrase=r["suggested_phrase"],
                category=r["category"], subcategory=r["subcategory"], tier=r["tier"],
                explanation=r["explanation"], start_idx=r["start_idx"], end_idx=r["end_idx"],
                is_applied=bool(r["is_applied"]),
            )
            for r in rows
        ]


def _metrics(review: dict, suggestions: list):
    text = review.get("original_text")
    if not isinstance(text, str):
        return None
    try:
        return grammar_metrics(text, suggestions)
    except Exception:  # an odd stored review must not break the list
        return None


def review_summary(review_json: Optional[str]) -> dict:
    """Grammar numbers and correction counts for the sidebar, read from the stored review.

    Never raises: an odd review must not break the whole list.
    """
    empty = {"metrics": None, "correction_count": 0, "grammar_count": 0}
    if not review_json:
        return empty
    try:
        review = json.loads(review_json)
    except ValueError:
        return empty
    if not isinstance(review, dict):
        return empty
    suggestions = review.get("suggestions")
    suggestions = [x for x in suggestions if isinstance(x, dict)] if isinstance(suggestions, list) else []
    return {
        "metrics": _metrics(review, suggestions),
        "correction_count": len(suggestions),
        "grammar_count": sum(1 for x in suggestions if x.get("category") == "Grammar"),
    }


def current_streak(dates: set, today: Union[datetime.date, str, None] = None) -> int:
    """Consecutive writing days ending today (or yesterday, so the streak survives until tonight).
    `today` is the user's day; the server's day if missing."""
    if isinstance(today, str):
        today = datetime.date.fromisoformat(today)
    today = today or datetime.date.today()
    day = today if today.isoformat() in dates else today - datetime.timedelta(days=1)
    streak = 0
    while day.isoformat() in dates:
        streak += 1
        day -= datetime.timedelta(days=1)
    return streak


essay_service = EssayService()
