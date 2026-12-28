import asyncio
import hashlib
import json
import math
import statistics
import logging
import re
import time
from datetime import datetime, timezone
from typing import Optional, List
from google import genai
from google.genai import types
from app.core.config import settings
from app.services import claude_cli, gec_client, llm_router
from app.schemas.review import (
    ReviewResponse, SuggestionItem, KeyExpression, SentencePair, VocabItem,
    EssayRubric, CriterionScore, ArgumentFeedback, ParagraphComment, RecurringPattern,
)
from app.schemas.anki import CardPreviewResponse, CardType
from app.services.grammar_metrics import grammar_metrics
from app.services.text_utils import apply_suggestions, split_sentences
from app.services.review_prompts import (
    build_main_prompt, build_detect_prompt, build_verify_prompt,
    build_content_score_prompt, build_language_score_prompt,
)

logger = logging.getLogger(__name__)

# The calls of one essay review; with REVIEW_BACKEND=claude_cli only these go to the Claude CLI.
REVIEW_LABELS = {"main", "detect", "verify", "score_content", "score_language"}

_PLAIN_PLACEHOLDER = re.compile(r"\s*(doing|someone|somebody|something)\s*", re.IGNORECASE)


def normalize_vocab_placeholders(word: str) -> str:
    """Normalize placeholders like someone, something, sb, sth to A, B, C and doing to V-ing."""
    if not word:
        return ""
    if _PLAIN_PLACEHOLDER.fullmatch(word):  # the word itself was looked up, not a pattern with a slot in it
        return word
    # 1. Normalize '~ing', '~-ing', '~ ing', 'doing something', 'doing sth', 'doing' to 'V-ing'
    word = re.sub(r"~\s*-?ing\b", "V-ing", word, flags=re.IGNORECASE)
    word = re.sub(r"~\s*동사원형\b", "V", word, flags=re.IGNORECASE)
    word = re.sub(r"~\s*원형\b", "V", word, flags=re.IGNORECASE)
    word = re.sub(r"\bdoing\s+(something|sth)\b", "V-ing", word, flags=re.IGNORECASE)
    word = re.sub(r"\bdoing\b", "V-ing", word, flags=re.IGNORECASE)
    word = re.sub(r"~\b", "A", word)

    # 2. Normalize 'sb', 'sth', 'someone', 'something', 'somebody', 'sbd' to A, B, C
    pattern = r"\b(someone|somebody|sb|sbd|something|sth)\b"
    placeholders = ["A", "B", "C"]
    placeholder_idx = 0

    def repl(match: re.Match) -> str:
        nonlocal placeholder_idx
        if placeholder_idx < len(placeholders):
            res = placeholders[placeholder_idx]
            placeholder_idx += 1
            return res
        return match.group(0)

    normalized = re.sub(pattern, repl, word, flags=re.IGNORECASE)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return normalized

def clean_vocab_example(example: str) -> str:
    """Removes any Korean translations or bracketed Korean notes from English example sentences."""
    if not example:
        return ""
    # Remove (한글...), [한글...]
    cleaned = re.sub(r"\s*[\(\[][^()\[\]]*[가-힣]+[^()\[\]]*[\)\]]", "", example)
    # Remove - 한글... or : 한글... at end
    cleaned = re.sub(r"\s*[-:]\s*[가-힣\s,.~!?]+$", "", cleaned)
    return cleaned.strip()

ESSAY_TYPE_GUIDE = {
    "agree_disagree": "찬반형 - 분명한 입장, 반대 측 인정 후 반박(양보-반박 구조)이 핵심",
    "discuss_both": "양쪽 견해 논의형 - 두 견해를 공정하게 설명한 뒤 자신의 결론을 분명히",
    "adv_disadv": "장단점형 - 장단점을 비교하고 어느 쪽이 더 큰지 판단과 근거 제시",
    "problem_solution": "원인·해결책형 - 인과관계의 구체성, 해결책의 실행 가능성",
    "two_part": "두 질문형 - 두 질문 각각에 직접적이고 분명한 답, 질문별 근거와 예시",
    "hypothetical": "가정형 - 가정법의 정확한 사용, 결과의 논리적 추론",
    "free": "자유 주제 - 학습자가 정한 질문에 대한 논증문",
}


MAX_SUGGESTION_WORDS = 12
REVIEW_THINKING_BUDGET = 2048
DETECT_THINKING_BUDGET = 2048
VERIFY_THINKING_BUDGET = 1024
SCORE_RUNS = 3
ERROR_RUNS = 3  # whole detect -> verify runs; the median one is shown (the CLI cannot fix the temperature)
SCORE_TEMPERATURE = 0.7  # independent runs, so the median can smooth out one-off swings
SCORE_THINKING_BUDGET = 1024
CRITERIA = ("task_response", "coherence", "lexical", "grammar")
CONTENT_CRITERIA = ("task_response", "coherence")
LANGUAGE_CRITERIA = ("grammar", "lexical")


def record_metric(row: dict) -> None:
    """Append one JSON line to the review metrics file (never fails the review)."""
    path = settings.REVIEW_METRICS_PATH
    if not path:
        return
    try:
        row = {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), **row}
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    except OSError as e:
        logger.warning(f"Could not write review metrics: {e}")


def _text(value) -> str:
    """A model answer's string field: null and missing are "", a list of words becomes one line."""
    if isinstance(value, list):
        return ", ".join(_text(v) for v in value if v is not None)
    return "" if value is None else str(value).strip()


def correction_ids(essay_id: str, content: str, spans: List[tuple], suggestions: List[SuggestionItem]) -> List[str]:
    """One id per correction, made from the correction itself (its sentence, the phrase and the fix).

    Anki cards are tagged with these ids, so the same mistake found again by a later review is recognised as
    already having a card. The same mistake in a repeated sentence gets a number to stay unique.
    """
    ids: List[str] = []
    seen: dict = {}
    for s in suggestions:
        sentence = next((content[a:b] for a, b in spans if a <= s.start_idx < b), "")
        key = "\0".join((essay_id, " ".join(sentence.split()), s.original_phrase, s.suggested_phrase))
        seen[key] = seen.get(key, 0) + 1
        ids.append(hashlib.sha256(f"{key}\0{seen[key]}".encode()).hexdigest()[:12])
    return ids


_CONTRACTIONS = [
    (r"\bwon't\b", "will not"), (r"\bcan't\b", "cannot"), (r"\bcan not\b", "cannot"), (r"\bshan't\b", "shall not"),
    (r"n't\b", " not"), (r"'re\b", " are"), (r"'m\b", " am"), (r"'ve\b", " have"), (r"'ll\b", " will"),
]


def _expand(text: str, s_form: str, d_form: str) -> str:
    t = text.lower().replace("\u2019", "'")
    for pat, repl in _CONTRACTIONS:
        t = re.sub(pat, repl, t)
    t = re.sub(r"'s\b", " " + s_form, t)
    t = re.sub(r"'d\b", " " + d_form, t)
    return " ".join(t.split())


def is_contraction_only(original: str, suggested: str) -> bool:
    """True when the suggestion merely expands (or creates) contractions."""
    if not original or not suggested or original.strip() == suggested.strip():
        return False
    for s_form in ("is", "has"):
        for d_form in ("would", "had"):
            if _expand(original, s_form, d_form) == _expand(suggested, s_form, d_form):
                return True
    return False


def parse_patterns(raw) -> list[RecurringPattern]:
    out: list[RecurringPattern] = []
    for p in raw or []:
        if not isinstance(p, dict) or not _text(p.get("pattern")):
            continue
        examples = p.get("examples") or []
        if isinstance(examples, str):
            examples = [examples]
        try:
            count = int(p.get("count", len(examples)))
        except (TypeError, ValueError):
            count = len(examples)
        out.append(RecurringPattern(
            pattern=str(p["pattern"]).strip(),
            count=max(count, 1),
            examples=[_text(x) for x in examples if _text(x)],
            fix=_text(p.get("fix")),
            tip=_text(p.get("tip")),
        ))
    return out[:4]


def half_band(value: float) -> float:
    """Nearest 0.5, halves rounded up (6.25 -> 6.5), clamped to 0-9."""
    return min(9.0, max(0.0, math.floor(value * 2 + 0.5) / 2))


def ielts_overall(bands) -> float:
    """IELTS overall: mean of the criteria; .25 rounds up to .5 and .75 up to the next band."""
    return half_band(sum(bands) / len(bands))


def parse_score_run(raw, criteria=CRITERIA) -> Optional[dict]:
    """{criterion: (band, comment)} from one scoring answer, or None if it is unusable."""
    if not isinstance(raw, dict):
        return None
    if isinstance(raw.get("rubric"), dict):
        raw = raw["rubric"]
    out = {}
    for k in criteria:
        c = raw.get(k)
        if not isinstance(c, dict):
            c = {"band": c}
        try:
            band = float(c.get("band"))
        except (TypeError, ValueError):
            return None
        out[k] = (min(9.0, max(0.0, band)), str(c.get("comment", "")))
    return out


def combine_score_runs(runs: List[dict], criteria=CRITERIA) -> dict:
    """{criterion: CriterionScore} with the median band across runs; the comment comes from a run near it."""
    parts = {}
    for k in criteria:
        bands = [r[k][0] for r in runs]
        median = half_band(statistics.median(bands))
        closest = min(runs, key=lambda r: abs(r[k][0] - median))
        parts[k] = CriterionScore(band=median, comment=closest[k][1], spread=max(bands) - min(bands))
    return parts


def build_rubric(parts: dict) -> EssayRubric:
    return EssayRubric(**parts, overall_band=ielts_overall([parts[k].band for k in CRITERIA]))


def parse_argument(raw) -> ArgumentFeedback:
    raw = raw if isinstance(raw, dict) else {}
    comments = []
    for c in raw.get("paragraph_comments") or []:
        try:
            comments.append(ParagraphComment(paragraph=int(c.get("paragraph", 0)), comment=_text(c.get("comment"))))
        except (TypeError, ValueError, AttributeError):
            continue
    return ArgumentFeedback(
        thesis=_text(raw.get("thesis")),
        strongest_point=_text(raw.get("strongest_point")),
        weakest_point=_text(raw.get("weakest_point")),
        missing_counterargument=_text(raw.get("missing_counterargument")),
        paragraph_comments=comments,
    )


def _phrase_pattern(phrase: str) -> str:
    """The phrase, not cut out of a longer word (the ends that are punctuation match anywhere)."""
    return (r"(?<!\w)" if re.match(r"\w", phrase) else "") + re.escape(phrase) \
        + (r"(?!\w)" if re.search(r"\w$", phrase) else "")


def _whole_word(phrase: str) -> "re.Pattern[str]":
    """The same match the Anki grammar card uses to make its blank: the phrase as whole words, any case."""
    return re.compile(r"\b" + re.escape(phrase.strip()) + r"\b", re.IGNORECASE)


def is_valid_similar_sentence(sentence: str, answer: str, mistake: str, reference: str) -> bool:
    """A new one-sentence example that gives the grammar card exactly one blank and no wrong-form hint."""
    s = (sentence or "").strip()
    if not s or len(split_sentences(s)) != 1 or s.lower() == (reference or "").strip().lower():
        return False
    if not re.match(r"[\"'(\[\u201c\u2018]?[A-Z0-9]", s) or not re.search(r"[.!?][\"')\]\u201d\u2019]*$", s):
        return False  # a whole sentence: starts like one and ends with . ! or ?
    blank = _whole_word(answer)
    if len(blank.findall(s)) != 1:
        return False
    return not (mistake or "").strip() or not _whole_word(mistake).search(blank.sub(" ", s))


_CONTEXT_OPENER_RE = re.compile(
    r"^(?:Therefore|However|Conversely|Moreover|Furthermore|In\s+this\s+case|For\s+these\s+reasons|"
    r"In\s+addition|On\s+the\s+other\s+hand|In\s+conclusion|As\s+a\s+result|Also)\s*,",
    re.IGNORECASE,
)
MAX_CARD_WORDS = 20


def card_draft_problem(sentence: str, translation: str, answer: str, reference: str = "") -> Optional[str]:
    """Why a prepared grammar-card draft cannot be used, or None: one whole standalone natural-length sentence
    (fresh, not copied verbatim from the raw essay), the blank answer exactly once as whole words, and Korean translation."""
    if not sentence or len(split_sentences(sentence)) != 1 \
            or not re.match(r"[\"'(\[\u201c\u2018]?[A-Z0-9]", sentence) \
            or not re.search(r"[.!?][\"')\]\u201d\u2019]*$", sentence):
        return "완전한 한 문장이 아닙니다."
    if reference and sentence.strip().lower() == reference.strip().lower():
        return "에세이 원문 문장을 그대로 쓸 수 없습니다. 10~18단어의 새 원어민 예문을 작성하세요."
    if len(_whole_word(answer).findall(sentence)) != 1:
        return f"빈칸 정답 '{answer}'이(가) 문장에 정확히 한 번 있어야 합니다."
    if _CONTEXT_OPENER_RE.match(sentence) and not sentence.lower().startswith(answer.strip().lower()):
        return "문두 접속부사(Therefore, Conversely, In this case 등)를 빼고 단독 문장으로 쓰세요."
    if len(sentence.split()) > MAX_CARD_WORDS:
        return f"문장이 너무 깁니다 ({len(sentence.split())}단어 > {MAX_CARD_WORDS}단어). 10~18단어로 간결하게 쓰세요."
    if not re.search(r"[가-힣]", translation or ""):
        return "한국어 해설이 없습니다."
    return None


def distractor_problem(distractors: List[str], answer: str, mistake: str) -> Optional[str]:
    """Why Sonnet's wrong options cannot be used, or None: exactly two, non-empty, different from each other,
    from the answer and from my mistake (case-insensitive, as the gateway compares them)."""
    seen = {answer.strip().lower(), mistake.strip().lower()} - {""}
    if len(distractors) != 2 or any(not d for d in distractors):
        return "오답 보기 2개가 필요합니다."
    lowered = [d.lower() for d in distractors]
    if len(set(lowered)) != 2 or seen & set(lowered):
        return "오답 보기가 정답·틀린 형태·서로와 겹칩니다."
    return None


class GeminiError(RuntimeError):
    """Raised when the AI review could not be produced. Never replaced with fake results."""


class GeminiService:
    def __init__(self):
        self._client: Optional[genai.Client] = None

    @property
    def client(self) -> genai.Client:
        if self._client is None:
            if not settings.GEMINI_API_KEY:
                raise ValueError("GEMINI_API_KEY가 설정되지 않았습니다. .env 파일을 확인해주세요.")
            self._client = genai.Client(
                api_key=settings.GEMINI_API_KEY,
                http_options=types.HttpOptions(
                    timeout=60000,  # 60 seconds (in milliseconds)
                    retry_options=types.HttpRetryOptions(attempts=2, initial_delay=1.0, max_delay=3.0),
                ),
            )
        return self._client

    async def _generate_json_cli(self, prompt: str, label: str, essay_id: str) -> dict:
        """A review call on the local Claude CLI. No fallback to Gemini: it would mix two models' scores."""
        for attempt in range(2):
            started = time.monotonic()
            try:
                data, usage = await claude_cli.generate_json(prompt, settings.CLAUDE_REVIEW_MODEL)
            except json.JSONDecodeError:
                if attempt == 1:
                    raise
                logger.warning("Claude CLI returned malformed JSON; retrying once")
                continue
            record_metric({
                "label": label, "essay_id": essay_id, "attempt": attempt + 1,
                "seconds": round(time.monotonic() - started, 2),
                "input_tokens": usage["input_tokens"], "output_tokens": usage["output_tokens"],
                "thinking_tokens": usage["thinking_tokens"], "model": settings.CLAUDE_REVIEW_MODEL,
            })
            return data

    async def _generate_json(self, prompt: str, temperature: float, thinking_budget: int = 0,
                             label: str = "", essay_id: str = "", free_first: bool = False) -> dict:
        """Call Gemini in JSON mode; a response that is not valid JSON is retried once.

        When label is given, the call's time and token counts are appended to the metrics file.
        free_first tries the free-tier routes (llm_router) before the paid key. Only for work that
        does not feed scoring, so band scores always come from one model.
        """
        if free_first:
            try:
                data, _ = await llm_router.generate_json(prompt, temperature)
                return data
            except llm_router.AllRoutesFailed as e:
                logger.warning(f"Free routes failed, using the paid key: {e}")
        if label in REVIEW_LABELS and settings.REVIEW_BACKEND == "claude_cli":
            return await self._generate_json_cli(prompt, label, essay_id)
        for attempt in range(2):
            started = time.monotonic()
            try:
                response = await asyncio.wait_for(
                    self.client.aio.models.generate_content(
                        model=settings.GEMINI_MODEL,
                        contents=prompt,
                        config=types.GenerateContentConfig(
                            response_mime_type="application/json",
                            temperature=temperature,
                            thinking_config=types.ThinkingConfig(thinking_budget=thinking_budget),
                        ),
                    ),
                    timeout=65.0,
                )
            except asyncio.TimeoutError as err:
                logger.error(f"Gemini API timed out after 65s for label={label}, attempt={attempt + 1}")
                if attempt == 1:
                    raise GeminiError(f"AI 모델 응답 시간 초과 ({label})") from err
                continue
            if label:
                usage = getattr(response, "usage_metadata", None)
                record_metric({
                    "label": label, "essay_id": essay_id, "attempt": attempt + 1,
                    "seconds": round(time.monotonic() - started, 2),
                    "input_tokens": getattr(usage, "prompt_token_count", None),
                    "output_tokens": getattr(usage, "candidates_token_count", None),
                    "thinking_tokens": getattr(usage, "thoughts_token_count", None),
                    "model": settings.GEMINI_MODEL,
                })
            try:
                return json.loads(response.text or "{}")
            except json.JSONDecodeError:
                if attempt == 1:
                    raise
                logger.warning("Gemini returned malformed JSON; retrying once")

    async def _review_answer(self, prompt: str, label: str, essay_id: str, thinking_budget: int, usable) -> dict:
        """A review call whose answer must have the expected parts: asked once more if not, then an error.
        An answer without them must not pass for "no mistakes" or an empty feedback."""
        for attempt in range(2):
            data = await self._generate_json(prompt, 0, thinking_budget=thinking_budget, label=label, essay_id=essay_id)
            if usable(data):
                return data
            logger.warning(f"Unusable {label} answer (attempt {attempt + 1}): {str(data)[:200]}")
        raise GeminiError(f"AI 응답 형식이 잘못되었습니다 ({label})")

    def _find_exact_offsets(self, text: str, phrase: str, existing_spans: List[tuple],
                            start: int = 0, end: Optional[int] = None) -> tuple[int, int]:
        """Offsets of the first occurrence of phrase in text[start:end] that does not overlap existing spans.
        Whole words come first ("at" is not the end of "cat"); a part of a word is only the last resort."""
        if not phrase or not text:
            return -1, -1
        end = len(text) if end is None else end
        window = text[start:end]
        for pattern, flags in ((_phrase_pattern(phrase), 0), (_phrase_pattern(phrase), re.IGNORECASE),
                               (re.escape(phrase), 0), (re.escape(phrase), re.IGNORECASE)):
            for match in re.finditer(pattern, window, flags):
                idx, stop = start + match.start(), start + match.end()
                if not any(not (stop <= s or idx >= e) for s, e in existing_spans):
                    return idx, stop
        return -1, -1

    def _locate(self, content: str, spans: List[tuple], sentence, phrase: str,
                matched: List[tuple]) -> tuple[int, int]:
        """Position of a candidate: inside its numbered sentence, or anywhere if the phrase is unique."""
        try:
            n = int(sentence)
        except (TypeError, ValueError):
            n = 0
        if 1 <= n <= len(spans):
            a, b = spans[n - 1]
            return self._find_exact_offsets(content, phrase, matched, a, b)
        # No usable sentence number: only a phrase that occurs once can be pinned down.
        whole = len(re.findall(_phrase_pattern(phrase), content))
        if (whole or content.count(phrase)) != 1:
            return -1, -1
        return self._find_exact_offsets(content, phrase, matched)

    def _candidates(self, content: str, spans: List[tuple], raw: list) -> tuple[List[SuggestionItem], int]:
        """Turn detected errors into located suggestions (ids c1, c2, ...). Returns (located, dropped)."""
        located: List[SuggestionItem] = []
        matched: List[tuple] = []
        dropped = 0
        for item in raw or []:
            if not isinstance(item, dict):
                continue
            orig = _text(item.get("original_phrase"))
            suggested = _text(item.get("suggested_phrase"))
            # Phrase-level fixes only; no-op edits and contraction expansions are not corrections.
            if not orig or len(orig.split()) > MAX_SUGGESTION_WORDS:
                dropped += 1
                continue
            if suggested == orig or is_contraction_only(orig, suggested):
                continue
            start_idx, end_idx = self._locate(content, spans, item.get("sentence"), orig, matched)
            if start_idx == -1:
                dropped += 1  # not in that sentence: cannot be applied and may be hallucinated
                continue
            matched.append((start_idx, end_idx))

            cat = item.get("category", "Grammar")
            if cat not in ["Grammar", "Spelling", "Clarity", "Natural Expression", "Vocabulary"]:
                cat = "Grammar"
            tier = item.get("tier", "accuracy")
            if tier not in ["accuracy", "idiom", "style"]:
                tier = ("accuracy" if cat in ["Grammar", "Spelling"]
                        else "idiom" if cat in ["Vocabulary", "Natural Expression"] else "style")

            located.append(SuggestionItem(
                id=f"c{len(located) + 1}",
                original_phrase=content[start_idx:end_idx],
                suggested_phrase=suggested,
                category=cat,
                subcategory=_text(item.get("subcategory")) or "기타 문법",
                tier=tier,
                explanation=_text(item.get("explanation")),
                start_idx=start_idx,
                end_idx=end_idx,
                is_applied=False,
            ))
        return located, dropped

    async def _verify(self, essay_id: str, prompt_text: str, content: str, spans: List[tuple],
                      candidates: List[SuggestionItem]) -> tuple[List[SuggestionItem], List[RecurringPattern], bool]:
        """Keep only the candidates the verifier accepts and group them into patterns.

        Returns (kept, patterns, verified). If the verifier answer is unusable, all candidates are
        kept and verified is False, so a failed check never silently wipes the corrections.
        """
        if not candidates:
            return [], [], True
        try:
            data = await self._generate_json(build_verify_prompt(prompt_text, content, spans, candidates), 0,
                                             thinking_budget=VERIFY_THINKING_BUDGET, label="verify", essay_id=essay_id)
        except Exception as e:
            logger.warning(f"Verification call failed; keeping unverified candidates: {e}")
            return candidates, [], False
        verdicts = data.get("verdicts") if isinstance(data, dict) else None
        if not isinstance(verdicts, list):
            logger.warning("Verification answer had no verdicts; keeping unverified candidates")
            return candidates, [], False

        judged = {str(v.get("id")) for v in verdicts if isinstance(v, dict)}
        if not judged & {c.id for c in candidates}:
            logger.warning("Verification answer judged none of the candidates; keeping unverified candidates")
            return candidates, [], False
        accepted = {str(v.get("id")) for v in verdicts
                    if isinstance(v, dict) and _text(v.get("valid")).lower() == "true"}
        reasons = {str(v.get("id")): str(v.get("reason") or "").strip() for v in verdicts if isinstance(v, dict)}
        kept = [c if c.explanation or not reasons.get(c.id) else c.model_copy(update={"explanation": reasons[c.id]})
                for c in candidates if c.id in accepted]
        by_id = {c.id: c for c in kept}

        patterns: List[RecurringPattern] = []
        for p in data.get("patterns") or []:
            if not isinstance(p, dict) or not _text(p.get("pattern")):
                continue
            raw_ids = p.get("ids") or []
            if isinstance(raw_ids, str):
                raw_ids = [raw_ids]
            ids = []
            for i in raw_ids:
                i = str(i)
                if i in by_id and i not in ids:
                    ids.append(i)
            if len(ids) < 2:
                continue  # a pattern needs at least two verified corrections behind it
            patterns.append(RecurringPattern(
                pattern=str(p["pattern"]).strip(),
                count=len(ids),
                examples=[by_id[i].original_phrase for i in ids],
                fix=_text(p.get("fix")),
                tip=_text(p.get("tip")),
            ))
        return kept, patterns[:4], True

    async def _find_errors(self, essay_id: str, prompt_text: str, content: str, spans: List[tuple],
                           gec_task: Optional[asyncio.Task] = None):
        # The local GECToR server runs while the main detector does; its finds are extra candidates.
        # A task passed in is shared by several runs, so only a task made here is cancelled on failure.
        own = gec_task is None
        if own:
            gec_task = asyncio.create_task(gec_client.correct([content[a:b] for a, b in spans]))
        try:
            data = await self._review_answer(
                build_detect_prompt(prompt_text, content, spans), "detect", essay_id, DETECT_THINKING_BUDGET,
                usable=lambda d: isinstance(d, dict) and isinstance(d.get("suggestions"), list))
        except BaseException:
            if own:
                gec_task.cancel()
            raise
        candidates, dropped = self._candidates(content, spans, data["suggestions"])
        main_count = len(candidates)
        corrected = await gec_task
        if corrected is not None:
            taken = [(c.start_idx, c.end_idx) for c in candidates]
            for g in gec_client.edits_to_candidates(content, spans, corrected):
                if any(not (g["end_idx"] <= s or g["start_idx"] >= e) for s, e in taken):
                    continue                  # the main detector already covers this spot
                taken.append((g["start_idx"], g["end_idx"]))
                candidates.append(SuggestionItem(id=f"c{len(candidates) + 1}", is_applied=False,
                                                 **{k: g[k] for k in ("original_phrase", "suggested_phrase", "category",
                                                                      "subcategory", "tier", "explanation",
                                                                      "start_idx", "end_idx")}))
        kept, patterns, verified = await self._verify(essay_id, prompt_text, content, spans, candidates)
        if corrected is not None:
            gec_ids = {c.id for c in candidates[main_count:]}
            record_metric({"label": "gec", "essay_id": essay_id, "candidates": len(gec_ids),
                           "kept": sum(1 for c in kept if c.id in gec_ids)})
        return candidates, dropped, kept, patterns, verified

    async def _find_errors_median(self, essay_id: str, prompt_text: str, content: str, spans: List[tuple]):
        """Run the error step ERROR_RUNS times in parallel and return the whole run whose accuracy-error count
        is the median, plus every run's count. Verified runs beat unverified ones; failed runs are skipped
        (with two left, the lower count is used); if all fail, the first error is raised."""
        # GECToR answers one request at a time and gives the same output for the same input: call it once.
        gec_task = asyncio.create_task(gec_client.correct([content[a:b] for a, b in spans]))
        try:
            results = await asyncio.gather(*[self._find_errors(essay_id, prompt_text, content, spans, gec_task)
                                             for _ in range(ERROR_RUNS)], return_exceptions=True)
        finally:
            gec_task.cancel()
        ok = [r for r in results if not isinstance(r, BaseException)]
        for r in results:
            if isinstance(r, BaseException):
                logger.warning(f"error run failed for {essay_id}: {r}")
        if not ok:
            raise results[0]

        def accuracy(run):
            return sum(1 for s in run[2] if s.tier == "accuracy")

        pool = sorted([r for r in ok if r[4]] or ok, key=accuracy)
        return pool[(len(pool) - 1) // 2], [accuracy(r) for r in ok]

    async def _score(self, essay_id: str, prompt: str, label: str, criteria) -> dict:
        # Not called since 2026-11-26 (reviews show grammar numbers instead of bands); kept with the band
        # helpers so the scoring can be restored or compared with old reviews.
        """Score SCORE_RUNS times in parallel and keep the median per criterion; failed runs are skipped."""
        answers = await asyncio.gather(*[
            self._generate_json(prompt, SCORE_TEMPERATURE, thinking_budget=SCORE_THINKING_BUDGET,
                                label=label, essay_id=essay_id)
            for _ in range(SCORE_RUNS)
        ], return_exceptions=True)
        runs = [r for r in (parse_score_run(a, criteria) for a in answers if not isinstance(a, BaseException)) if r]
        if not runs:
            raise GeminiError(f"밴드 채점({label}) 응답을 하나도 받지 못했습니다.")
        if len(runs) < SCORE_RUNS:
            logger.warning(f"Only {len(runs)}/{SCORE_RUNS} {label} runs were usable")
        return combine_score_runs(runs, criteria)

    def _feedback(self, data: dict) -> dict:
        """The main call's output: everything except corrections and bands."""
        key_exprs = [
            KeyExpression(
                expression=normalize_vocab_placeholders(_text(k["expression"])),
                meaning=_text(k.get("meaning")),
                pos=_text(k.get("pos")) or "idiom",
                synonyms=_text(k.get("synonyms")),
                example=clean_vocab_example(_text(k.get("example"))),
                explanation=_text(k.get("explanation"))
            )
            for k in data.get("key_expressions") or []
            if isinstance(k, dict) and k.get("expression")
        ]
        focus = data.get("revision_focus") or []
        return {
            "overall_feedback": _text(data.get("overall_feedback")),
            "argument": parse_argument(data.get("argument")),
            "revision_focus": [_text(x) for x in (focus if isinstance(focus, list) else [focus]) if _text(x)][:3],
            "upgraded_text": _text(data.get("upgraded_text")),
            "key_expressions": key_exprs,
        }

    async def review_essay_events(self, essay_id: str, prompt_text: str, essay_type: str, content: str):
        """Reviews an essay, yielding (event, data) as each part finishes; the last item is ("done", review).

        Two branches run at the same time:
        - feedback: argument feedback, revision focus, the C1+ rewrite and key expressions;
        - corrections: find errors sentence by sentence -> verify each -> group verified ones into patterns
          (three whole runs; the one with the median accuracy count is used), with the grammar numbers
          counted from them (no band scores since 2026-11-26).
        Sentence pairs and the corrected full text are not generated by the model
        (see generate_sentence_pairs / apply_suggestions). Any failure raises GeminiError.
        """
        type_guide = ESSAY_TYPE_GUIDE.get(essay_type, ESSAY_TYPE_GUIDE["free"])
        spans = split_sentences(content)
        started = time.monotonic()
        queue: asyncio.Queue = asyncio.Queue()
        stats = {}

        async def feedback_branch():
            data = await self._review_answer(
                build_main_prompt(type_guide, prompt_text, content), "main", essay_id, REVIEW_THINKING_BUDGET,
                usable=lambda d: isinstance(d, dict) and "overall_feedback" in d and "argument" in d)
            await queue.put(("feedback", self._feedback(data)))

        async def errors_branch():
            (candidates, dropped, kept, patterns, verified), counts = await self._find_errors_median(
                essay_id, prompt_text, content, spans)
            stats.update(candidates=len(candidates), dropped=dropped, error_runs=counts)
            kept.sort(key=lambda s: s.start_idx)
            for s, id_ in zip(kept, correction_ids(essay_id, content, spans, kept)):
                s.id = id_
            await queue.put(("corrections", {
                "suggestions": kept,
                "recurring_patterns": patterns,
                "corrected_text": apply_suggestions(content, kept),
                "suggestions_verified": verified,
                "metrics": grammar_metrics(content, kept),
            }))

        def guarded(branch):
            async def run():
                try:
                    await branch()
                except Exception as e:  # reported through the queue so the consumer stops at once
                    await queue.put(("_error", e))
            return run

        tasks = [asyncio.create_task(guarded(b)()) for b in (feedback_branch, errors_branch)]
        parts = {}
        try:
            while len(parts) < 2:
                event, data = await queue.get()
                if event == "_error":
                    logger.error(f"Gemini review error: {data}", exc_info=data)
                    raise GeminiError(str(data)) from data
                parts[event] = data
                yield event, data
        finally:
            for t in tasks:
                t.cancel()

        corrections, feedback = parts["corrections"], parts["feedback"]
        suggestions = corrections["suggestions"]
        record_metric({
            "label": "summary", "essay_id": essay_id, "seconds": round(time.monotonic() - started, 2),
            "sentences": len(spans), "candidates": stats["candidates"], "dropped_unlocated": stats["dropped"],
            "kept": len(suggestions),
            "rejected": stats["candidates"] - len(suggestions) if corrections["suggestions_verified"] else 0,
            "patterns": len(corrections["recurring_patterns"]), "verified": corrections["suggestions_verified"],
            "error_runs": stats["error_runs"],
        })
        yield "done", ReviewResponse(
            essay_id=essay_id,
            original_text=content,
            corrected_text=corrections["corrected_text"],
            upgraded_text=feedback["upgraded_text"] or corrections["corrected_text"],
            overall_feedback=feedback["overall_feedback"],
            metrics=corrections["metrics"],
            argument=feedback["argument"],
            revision_focus=feedback["revision_focus"],
            recurring_patterns=corrections["recurring_patterns"],
            suggestions=suggestions,
            sentence_pairs=[],
            key_expressions=feedback["key_expressions"],
            suggestions_verified=corrections["suggestions_verified"],
        )

    async def review_essay(self, essay_id: str, prompt_text: str, essay_type: str, content: str) -> ReviewResponse:
        """The whole review at once (see review_essay_events)."""
        async for event, data in self.review_essay_events(essay_id, prompt_text, essay_type, content):
            if event == "done":
                return data
        raise GeminiError("review ended without a result")

    async def generate_sentence_pairs(self, review: ReviewResponse) -> List[SentencePair]:
        """Sentence-by-sentence study pairs, generated only when the user opens that tab.

        original/corrected come from code (the stored suggestions); the model only aligns each
        sentence with the upgraded version and adds a translation, a short note and up to 3 words.
        """
        text = review.original_text
        spans = split_sentences(text)
        rows = []
        for i, (a, b) in enumerate(spans, start=1):
            rows.append({"index": i, "original": text[a:b],
                         "corrected": apply_suggestions(text, review.suggestions, start=a, end=b)})
        if not rows:
            return []

        listing = "\n".join(f'{r["index"]}. {r["corrected"]}' for r in rows)
        prompt = f"""
아래는 학습자 문장(1차 문법 교정본) 목록입니다. 문장 번호마다 다음을 JSON으로 주세요. 번호마다 정확히 하나씩, 번호를 바꾸거나 건너뛰거나 다른 문장의 내용을 섞지 마세요.
- corrected: 학습자의 의미·어휘 수준·어조를 유지하되, 문법 오류·단어 반복(예: house...rent a house)·번역투(예: make it advantageous for landlords)·부자연스러운 복수/연어까지 다듬어 **Anki에 그대로 넣어 외워도 좋은 자연스러운 원어민 표준 문장**으로 완성하세요. 과도한 C1+ 격식체 점프는 피하고, 이미 충분히 자연스러우면 그대로 두세요.
- translation: 최종 corrected 문장의 자연스러운 한국어 번역
- explanation: 초안에서 표현·문법을 다듬은 핵심 이유 한국어 한 문장 (고칠 게 없으면 빈 문자열 "")
- vocab: corrected에서 배울 만한 단어·표현 최대 3개 (word, meaning(한국어), pos)

{{"pairs": [{{"index": 1, "corrected": "...", "translation": "...", "explanation": "...", "vocab": [{{"word": "...", "meaning": "...", "pos": "v"}}]}}]}}

[문장별 다시 쓰기]
{listing}
"""
        # A half-filled answer must never be stored: Anki cards are made from these pairs.
        by_index = None
        for attempt in range(2):
            try:
                data = await self._generate_json(prompt, 0.2, free_first=True)
            except Exception as e:
                logger.error(f"Sentence pair generation error: {e}", exc_info=True)
                raise GeminiError(str(e)) from e
            by_index = self._complete_pairs(data, [r["index"] for r in rows])
            if by_index is not None:
                break
            logger.warning(f"Sentence pairs incomplete (attempt {attempt + 1}); {'retrying' if attempt == 0 else 'giving up'}")
        if by_index is None:
            raise GeminiError("문장별 대조가 완전하게 만들어지지 않았습니다. 다시 시도해주세요.")

        pairs = []
        for r in rows:
            p = by_index[r["index"]]
            pairs.append(SentencePair(
                id=f"S{r['index']}",
                index=r["index"],
                original=r["original"],
                corrected=p["corrected"].strip(),
                native="",
                translation=p["translation"].strip(),
                native_translation="",
                explanation=_text(p.get("explanation")),
                vocab=[VocabItem(word=_text(v["word"]), meaning=_text(v.get("meaning")), pos=_text(v.get("pos")))
                       for v in (p["vocab"] if isinstance(p.get("vocab"), list) else [])[:3]
                       if isinstance(v, dict) and v.get("word")],
            ))
        return pairs

    @staticmethod
    def _complete_pairs(data, indexes: List[int]) -> Optional[dict]:
        """index -> pair when every sentence has a natural corrected sentence and Korean translation, else None.
        Free models sometimes drop the wrapping {"pairs": [...]}."""
        rows = data.get("pairs") if isinstance(data, dict) else data
        by_index = {}
        for p in rows if isinstance(rows, list) else []:
            try:
                by_index[int(p.get("index"))] = p
            except (TypeError, ValueError, AttributeError):
                continue
        for i in indexes:
            p = by_index.get(i)
            if not p or not all(isinstance(p.get(k), str) and p[k].strip()
                                for k in ("corrected", "translation")):
                return None
        return {i: by_index[i] for i in indexes}

    async def lookup_word(self, word: str, context: str = "") -> dict:
        """Instant dictionary lookup adhering to Anki Manager / Shadowing Player standards."""
        raw_word = word.strip()
        cleaned_word = re.sub(r"^[^\w\s'-]+|[^\w\s'-]+$", "", raw_word).strip()
        if not cleaned_word:
            cleaned_word = raw_word
        norm_word = normalize_vocab_placeholders(cleaned_word)

        prompt = f"""
당신은 Anki Manager의 전문 어휘 학습 강사입니다.
문맥 "{context}" 속 영단어/숙어/표현 "{norm_word}"를 분석하여 JSON 객체를 반환하십시오.

[작성 규칙 (Anki Manager 4대 원칙)]:
1. "word": 원본 영단어 또는 숙어 (A, B, V, V-ing 등의 표준 플레이스홀더 사용: 예 'look forward to V-ing', 'spring A on B')
2. "phonetic": IPA 발음기호 (숙어나 긴 구문이면 "-")
3. "pos": 품사 ("n", "v", "adj", "adv", "idiom", "prep", "conj" 중 하나)
4. "meaning": 문맥에 맞는 정확하고 자연스러운 한국어 뜻
5. "explanation": Anki Manager 3단계 공식 엄수 (3~4문장):
   - ① 의미/뉘앙스: "[단어]는 '[뜻]'이라는 의미로, [구체적 쓰임새]를 나타냅니다."
   - ② 유의어 비교: "[유의어]와 비슷하지만, [단어]는 [차이점]을 강조합니다."
   - ③ 콜로케이션: "자주 쓰이는 표현으로는 '[영어표현](한글뜻)' 등이 있습니다."
6. "synonyms": 2~4개의 영단어/유의어 (쉼표 구분)
7. "example": 해당 표현이 사용된 자연스러운 실용 영어 예문 (단어에 A, B가 있다면 예문에서는 실제 문맥에 맞는 단어로 대체할 것. 괄호나 한국어 번역은 절대 넣지 말고 100% 순수 영어 문장으로만 작성할 것)

반드시 유효한 JSON 형식으로만 응답하십시오.
"""
        try:
            data = await self._generate_json(prompt, 0.2, free_first=True)
            return {
                "word": _text(data.get("word")) or norm_word,
                "phonetic": _text(data.get("phonetic")),
                "pos": _text(data.get("pos")) or "idiom",
                "meaning": _text(data.get("meaning")),  # empty: Anki Manager writes one when the card is added
                "explanation": _text(data.get("explanation")),
                "synonyms": _text(data.get("synonyms")),
                "example": clean_vocab_example(_text(data.get("example")))
            }
        except Exception as e:
            logger.error(f"Lookup error for {word}: {e}")
            return {
                "word": norm_word,
                "phonetic": "",
                "pos": "idiom",
                "meaning": "",
                "explanation": "",
                "synonyms": "",
                "example": ""
            }

    async def generate_anki_card_preview(self, card_type: CardType, text: str, context: str = "") -> CardPreviewResponse:
        """Enriches a sentence or vocabulary item for Anki card creation."""
        if card_type == "sentence":
            prompt = f"""
다음 영어 문장에 대한 정확하고 자연스러운 한국어 해석과 핵심 문법/표현 해설을 작성해주세요.

[영어 문장]: {text}
[문맥/배경]: {context}

JSON 응답 규격:
{{
  "translation": "자연스러운 한국어 번역",
  "explanation": "문법 및 표현 포인트 해설 (간결하게 1~2문장)"
}}
"""
            try:
                res = await self._generate_json(prompt, 0.2, free_first=True)
                return CardPreviewResponse(
                    card_type="sentence",
                    deck_name="1. Language::1.1. English::Sentence",
                    model_name="English Sentence",
                    front=text.strip(),
                    meaning=res.get("translation", ""),
                    explanation=res.get("explanation", ""),
                    example="",
                    pos="",
                    synonyms=""
                )
            except Exception as e:
                logger.error(f"Error generating sentence preview: {e}")
                return CardPreviewResponse(
                    card_type="sentence",
                    deck_name="1. Language::1.1. English::Sentence",
                    model_name="English Sentence",
                    front=text.strip(),
                    meaning="",
                    explanation="",
                    example="",
                    pos="",
                    synonyms=""
                )

        else: # vocab
            norm_text = normalize_vocab_placeholders(text.strip())
            prompt = f"""
다음 영어 단어/숙어에 대해 Anki Manager 규격에 맞춘 전문 단어 카드 정보를 작성해주세요.

[단어/숙어]: {norm_text}
[문맥]: {context}

[작성 규칙]:
1. "front": 표준화된 표제어 (someone/something 대신 A, B, V-ing 기호 적용: 예 'spring A on B', 'look forward to V-ing')
2. "meaning": 문맥에 맞는 자연스러운 한국어 뜻
3. "pos": 품사 ("n", "v", "adj", "adv", "idiom", "prep", "conj" 중 하나)
4. "synonyms": 2~3개의 유의어 (쉼표 구분)
5. "example": 100% 순수 영어 예문 (A, B는 실제 구체적인 단어로 치환. 괄호나 한국어 해석 절대 금지)
6. "explanation": Anki Manager 3단계 공식 엄수 (3~4문장):
   - ① 의미/뉘앙스: "[단어]는 '[뜻]'이라는 의미로, [구체적 쓰임새]를 나타냅니다."
   - ② 유의어 비교: "[유의어]와 비슷하지만, [단어]는 [차이점]을 강조합니다."
   - ③ 콜로케이션: "자주 쓰이는 표현으로는 '[영어표현](한글뜻)' 등이 있습니다."

JSON 응답 규격:
{{
  "front": "{norm_text}",
  "meaning": "...",
  "pos": "idiom",
  "synonyms": "...",
  "example": "...",
  "explanation": "..."
}}
"""
            try:
                res = await self._generate_json(prompt, 0.2, free_first=True)
                return CardPreviewResponse(
                    card_type="vocab",
                    deck_name="1. Language::1.1. English::Vocabulary",
                    model_name="English Vocabulary",
                    front=res.get("front", norm_text),
                    meaning=res.get("meaning", ""),
                    explanation=res.get("explanation", ""),
                    example=clean_vocab_example(res.get("example", "")),
                    pos=res.get("pos", "idiom"),
                    synonyms=res.get("synonyms", "")
                )
            except Exception as e:
                logger.error(f"Error generating vocab preview: {e}")
                return CardPreviewResponse(
                    card_type="vocab",
                    deck_name="1. Language::1.1. English::Vocabulary",
                    model_name="English Vocabulary",
                    front=norm_text,
                    meaning="",
                    explanation="",
                    example="",
                    pos="",
                    synonyms=""
                )
    async def generate_similar_sentences(self, items: List[dict]) -> dict:
        """New example sentences for grammar fixes that share a sentence with another fix.

        items: {id, answer, mistake, sentence} (sentence = the learner's corrected sentence, as reference).
        A sentence is kept only when it passes the code rules (is_valid_similar_sentence) and a second
        model call that checks grammar and naturalness; a failing item is written once more and then left
        out. Returns {id: sentence}. Free routes first, like the other non-scoring calls.
        """
        pending = {i["id"]: i for i in items}
        done: dict = {}
        for _ in range(2):
            if not pending:
                break
            candidates = await self._draft_similar(pending, {s.lower() for s in done.values()})
            for id_ in await self._check_similar(candidates):
                done[id_] = candidates[id_]
                del pending[id_]
        return done

    @staticmethod
    def _rows(data) -> List[dict]:
        """The rows of a model answer; free models sometimes drop the wrapping {"items": [...]}."""
        rows = data if isinstance(data, list) else (data or {}).get("items") or []
        return [r for r in rows if isinstance(r, dict)]

    async def _draft_similar(self, pending: dict, taken: set) -> dict:
        """id -> a new sentence that passes the code rules, for the items still pending."""
        listing = "\n".join(
            f'id={i["id"]} | 표현: {i["answer"]} | 틀린 형태: {i["mistake"]} | 참고 문장: {i["sentence"]}'
            for i in pending.values())
        prompt = f"""
아래 항목은 영어 문법 카드용입니다. 항목마다 [표현]이 들어 있는 새로운 자연스러운 영어 문장 하나를 JSON으로 만들어 주세요.
- 참고 문장과 비슷한 주제와 난이도로 쓰되, 문장 자체는 달라야 합니다.
- 표현은 철자, 대소문자, 어형을 바꾸지 말고 문장에 정확히 한 번만 쓰세요.
- 틀린 형태는 문장 어디에도 쓰지 마세요.
- 문법적으로 완전히 옳은 한 문장이어야 합니다.

{{"items": [{{"id": "...", "sentence": "..."}}]}}

[항목]
{listing}
"""
        try:
            data = await self._generate_json(prompt, 0.7, free_first=True)
        except Exception as e:
            logger.error(f"Similar sentence generation error: {e}", exc_info=True)
            raise GeminiError(str(e)) from e
        candidates: dict = {}
        for row in self._rows(data):
            it = pending.get(str(row.get("id")))
            sentence = row.get("sentence")
            if it is None or not isinstance(sentence, str) or sentence.strip().lower() in taken:
                continue
            if is_valid_similar_sentence(sentence, it["answer"], it["mistake"], it["sentence"]):
                candidates[it["id"]] = sentence.strip()
                taken.add(sentence.strip().lower())
        return candidates

    async def _check_similar(self, candidates: dict) -> List[str]:
        """The ids whose sentence a second model call accepts as grammatical, natural and clear."""
        if not candidates:
            return []
        listing = "\n".join(f"id={id_} | {s}" for id_, s in candidates.items())
        prompt = f"""
아래 영어 문장들은 문법 카드의 예문으로 쓰일 것입니다. 문장마다 엄격하게 검사해 JSON으로 답하세요.
- ok: 문법적으로 완전히 옳고, 원어민이 쓸 만큼 자연스럽고, 뜻이 분명하면 true. 문법 오류가 하나라도 있거나 어색하거나 뜻이 불분명하면 false.
- problem: ok가 false일 때만, 무엇이 문제인지 한국어로 한 줄.

{{"items": [{{"id": "...", "ok": true, "problem": ""}}]}}

[문장]
{listing}
"""
        try:
            data = await self._generate_json(prompt, 0, free_first=True)
        except Exception as e:
            logger.error(f"Similar sentence check error: {e}", exc_info=True)
            raise GeminiError(str(e)) from e
        return [str(r["id"]) for r in self._rows(data) if r.get("ok") is True and str(r.get("id")) in candidates]

    async def prepare_grammar_cards(self, items: List[dict]) -> dict:
        """Make grammar cards right before they are added (Claude CLI, CLAUDE_CARD_MODEL = Sonnet).

        items: {id, sentence, answer, mistake}. Sonnet fixes errors outside the blank and writes the
        Korean translation; the code checks the shape (card_draft_problem); a second Sonnet call checks
        that the sentence is grammatical and the translation matches it. A failing item is redone once
        and then rejected with the reason. Returns {"cards": {id: {sentence, translation}}, "rejected": {id: reason}}.
        """
        pending = {i["id"]: i for i in items}
        cards: dict = {}
        reasons: dict = {}
        for _ in range(2):
            if not pending:
                break
            drafts = await self._fix_and_translate(pending, reasons)
            verdicts = await self._check_cards(drafts)
            for id_, draft in drafts.items():
                problem = verdicts.get(id_, "검사 결과가 없습니다.")
                if problem is None:
                    cards[id_] = {k: draft[k] for k in ("sentence", "translation", "distractors")}
                    del pending[id_]
                else:
                    reasons[id_] = problem
        return {"cards": cards, "rejected": {id_: reasons.get(id_, "검사를 통과하지 못했습니다.") for id_ in pending}}

    async def _card_call(self, prompt: str):
        """One Sonnet call; an unreadable answer is asked again once (long batches sometimes break JSON)."""
        for attempt in range(2):
            try:
                data, _ = await claude_cli.generate_json(prompt, settings.CLAUDE_CARD_MODEL)
                if isinstance(data, dict) and not isinstance(data.get("items"), list):
                    raise json.JSONDecodeError(f"no items in the answer: {str(data)[:200]}", "", 0)
                return self._rows(data)
            except json.JSONDecodeError as e:
                logger.warning(f"Card preparation answer was not JSON (attempt {attempt + 1}): {e}")
                if attempt == 1:
                    raise GeminiError(f"카드 검사 응답을 읽을 수 없습니다: {e}") from e
            except Exception as e:  # CLI down, limit reached
                logger.error(f"Card preparation call failed: {e}", exc_info=True)
                raise GeminiError(str(e)) from e

    async def _fix_and_translate(self, pending: dict, reasons: dict) -> dict:
        """id -> {sentence, translation} for the drafts that pass the code rules."""
        listing = "\n".join(
            f'id={i["id"]} | 문장: {i["sentence"]} | 빈칸 정답: {i["answer"]} | 틀린 형태: {i["mistake"]}'
            + (f' | 이전 반려 사유(반드시 해결): {reasons[i["id"]]}' if reasons.get(i["id"]) else "")
            for i in pending.values())
        prompt = f"""
아래는 영어 문법·문장 학습 카드(빈칸 객관식 + 듣기 복습)로 만들 항목입니다. 항목마다 JSON으로 답하세요.
- sentence: 참고 원문을 그대로 쓰거나 단순히 고치지 마세요. 해당 문법 포인트(빈칸 정답 vs 틀린 형태)만 정확히 테스트하는 **완전히 새로운 10~18단어 이내의 독립된 원어민 자연 문장**을 새로 작성하세요.
  1) 참고 원문과 같은 문장을 쓰면 안 됩니다. 실생활·직장·일상 등 항목마다 서로 다른 자연스러운 소재를 쓰세요.
  2) 문법 오류(수일치, 관사, 불가산명사, 시제, comma splice 등)와 콩글리시·부자연스러운 연어가 전혀 없는 원어민 영어여야 합니다.
  3) 앞 문맥 없이 단독으로 읽어도 뜻이 완전히 분명해야 합니다. 문두 접속부사(Therefore, However, Conversely, In this case, Also 등)와 모호한 지시어(this/these)는 쓰지 마세요.
  4) 길이는 **10~18단어(최대 20단어)**로 간결하게 작성하세요.
  5) **빈칸 정답(answer)은 철자와 형태를 바꾸지 말고 정확히 한 번만** 포함하세요.
- translation: 최종 sentence의 자연스러운 한국어 번역. 빠뜨리거나 덧붙이지 말고 주어와 내용을 그대로 옮기세요.
- distractors: 빈칸 정답 자리에 들어갈 오답 보기 2개. 정답과 같은 종류의 형태(관사·시제·전치사·수 등)로 만들되,
  빈칸에 넣으면 문장이 문법적으로 분명히 틀려야 합니다. 맞는 문장이 될 수 있는 표현(동의어, 다른 맞는 전치사 등)은 쓰지 마세요.
  빈칸 정답, 틀린 형태와 달라야 하고, 둘이 서로 달라야 합니다. 문장 맨 앞 빈칸이면 첫 글자를 대문자로 쓰세요.

{{"items": [{{"id": "...", "sentence": "...", "translation": "...", "distractors": ["...", "..."]}}]}}

[항목]
{listing}
"""
        out: dict = {}
        for row in await self._card_call(prompt):
            it = pending.get(str(row.get("id")))
            if it is None:
                continue
            sentence = str(row.get("sentence") or "").strip()
            translation = str(row.get("translation") or "").strip()
            raw = row.get("distractors")
            distractors = [str(d).strip() for d in raw] if isinstance(raw, list) else []
            problem = card_draft_problem(sentence, translation, it["answer"], reference=it.get("sentence", "")) \
                or distractor_problem(distractors, it["answer"], it.get("mistake", ""))
            if problem:
                reasons[it["id"]] = problem
            else:
                out[it["id"]] = {"sentence": sentence, "translation": translation, "distractors": distractors,
                                 "answer": it["answer"], "mistake": it.get("mistake", "")}
        return out

    async def _check_cards(self, drafts: dict) -> dict:
        """id -> None when Sonnet accepts grammar, naturalness, translation, and single answer, else the problem."""
        if not drafts:
            return {}
        listing = "\n".join(
            f'id={id_} | 문장: {d["sentence"]} | 해설: {d["translation"]} | 빈칸 정답: {d["answer"]} | '
            f'오답 보기: {" / ".join(o for o in [d["mistake"], *d["distractors"]] if o)}'
            for id_, d in drafts.items())
        prompt = f"""
아래는 영어 학습 카드입니다. 카드마다 엄격하게 검사해 JSON으로만 답하세요.
- grammar_ok: 영어 문장이 문법적으로 완전히 옳은 한 문장이면 true. 수일치, 관사, 셀 수 없는 명사, 쉼표로 문장을 이어 붙인 것(comma splice) 등 오류가 하나라도 있으면 false.
- natural_ok: 원어민이 실제로 쓸 만큼 자연스러운 영어이고, 앞 문맥 없이 단독으로 읽어도 뜻이 명확하면 true. 콩글리시·어색한 연어(예: 긍정문 much time, 어색한 동사 결합)·모호한 지시어(this/these)·불필요한 단어 중복이 있으면 false.
- translation_ok: 한국어 해설이 영어 문장의 뜻을 빠짐없이, 다르게 바꾸지 않고 옮겼으면 true. 오역, 빠진 내용, 다른 단어(예: 주어가 다름)가 있으면 false.
- single_answer_ok: 문장에서 빈칸 정답 자리에 오답 보기를 하나씩 넣었을 때 모두 틀린 문장이 되면 true. 하나라도 맞는 문장(또는 자연스러운 다른 뜻의 문장)이 되면 false.
- problem: false인 항목이 있을 때만 무엇이 문제인지 한국어로 한 줄.

{{"items": [{{"id": "...", "grammar_ok": true, "natural_ok": true, "translation_ok": true, "single_answer_ok": true, "problem": ""}}]}}

[카드]
{listing}
"""
        verdicts: dict = {}
        for row in await self._card_call(prompt):
            id_ = str(row.get("id"))
            if id_ in drafts:
                ok = all(row.get(k) is True for k in ("grammar_ok", "natural_ok", "translation_ok", "single_answer_ok"))
                verdicts[id_] = None if ok else (str(row.get("problem") or "").strip() or "문법·자연스러움·해설·단일 정답 검사를 통과하지 못했습니다.")
        return verdicts


gemini_service = GeminiService()
