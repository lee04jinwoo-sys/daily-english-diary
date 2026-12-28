import datetime
import re
from typing import Annotated, Dict, List, Literal, Optional
from pydantic import AfterValidator, BaseModel, Field

from app.schemas.review import GrammarMetrics, ReviewResponse

EssayType = Literal["agree_disagree", "discuss_both", "adv_disadv", "problem_solution", "two_part",
                    "hypothetical", "free"]
# general/domain/issues: essays from the earlier hand-made bank; new bank topics are "ielts".
EssayCategory = Literal["ielts", "general", "domain", "issues", "free"]


def _real_day(v: str) -> str:
    """A YYYY-MM-DD day up to the user's today. The user's day can be one ahead of the server's (the server's
    clock may run in another time zone), so the server's tomorrow is accepted; the app itself stops at today."""
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        raise ValueError("날짜는 YYYY-MM-DD 형식이어야 합니다.")
    try:
        day = datetime.date.fromisoformat(v)
    except ValueError:
        raise ValueError("존재하지 않는 날짜입니다.")
    if day > datetime.date.today() + datetime.timedelta(days=1):
        raise ValueError("미래 날짜로는 바꿀 수 없습니다.")
    if day.year < 2000:  # a year that was not typed to the end, e.g. 0025
        raise ValueError("연도를 네 자리로 입력해주세요.")
    return v


Day = Annotated[str, AfterValidator(_real_day)]


class EssayCreateRequest(BaseModel):
    prompt: str = Field(..., min_length=3, description="Essay question (from the bank or the user's own)")
    essay_type: EssayType = "free"
    category: Optional[EssayCategory] = None
    topic_id: Optional[str] = Field(default=None, description="Topic bank id; None for a free topic")
    date: Optional[Day] = Field(default=None, description="The user's local day; the server's day if missing")


class EssayUpdateRequest(BaseModel):
    content: Optional[str] = None
    prompt: Optional[str] = None
    writing_seconds: Optional[int] = Field(default=None, ge=0, description="Active writing time; never decreases")
    date: Optional[Day] = Field(default=None, description="Day the essay counts for (YYYY-MM-DD, not in the future)")


class EssayResponse(BaseModel):
    id: str
    date: str
    topic_id: Optional[str] = None
    prompt: str
    essay_type: EssayType
    category: EssayCategory
    content: str = ""
    word_count: int = 0
    revision_of: Optional[str] = None
    is_reviewed: bool = False
    is_completed: bool = False
    overall_band: Optional[float] = None
    writing_seconds: int = 0
    review: Optional[ReviewResponse] = None
    created_at: str
    updated_at: str


class EssayListItem(BaseModel):
    id: str
    date: str
    prompt: str
    essay_type: EssayType
    category: EssayCategory
    word_count: int
    revision_of: Optional[str] = None
    is_reviewed: bool
    is_completed: bool
    overall_band: Optional[float] = None
    writing_seconds: int = 0
    preview: str
    updated_at: str
    metrics: Optional[GrammarMetrics] = Field(default=None, description="Grammar numbers of the stored review")
    correction_count: int = 0
    grammar_count: int = 0


class EssayListResponse(BaseModel):
    essays: List[EssayListItem]
    total_count: int
    streak: int


class TopicResponse(BaseModel):
    id: str
    category: EssayCategory
    type: EssayType
    prompt: str
    theme: Optional[str] = None
    essays: int = Field(default=0, description="How many test takers in the source dataset wrote on this question")
