import os
from pathlib import Path
from typing import List, Optional
from dotenv import load_dotenv
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent.parent
load_dotenv(BASE_DIR / ".env")

DATA_DIR = BASE_DIR.parent / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "essay.db"
LEGACY_DB_NAME = "diary.db"  # name used while this was a diary app


def resolve_db_path(data_dir: Path) -> Path:
    """Return data_dir/essay.db, first renaming a legacy diary.db (and its -wal/-shm) if essay.db is absent.

    Called at startup (init_db), not at import, so importing the app never touches files.
    An existing essay.db always wins and the legacy file is then left alone.
    """
    target = data_dir / "essay.db"
    legacy = data_dir / LEGACY_DB_NAME
    if not target.exists() and legacy.exists():
        for suffix in ("", "-wal", "-shm"):
            src = data_dir / (LEGACY_DB_NAME + suffix)
            if src.exists():
                src.rename(data_dir / ("essay.db" + suffix))
    return target

class Settings(BaseModel):
    GEMINI_API_KEY: str = Field(default_factory=lambda: os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "")
    # Anki and Anki Manager run on the Oracle server; the Mac reaches them through the
    # SSH tunnel in Projects/infra/anki_tunnel (18765 -> AnkiConnect, 8011 -> Anki Manager).
    ANKI_URL: str = Field(default_factory=lambda: os.getenv("ANKI_URL", "http://127.0.0.1:18765"))
    # Anki Manager's central card gateway: all cards are created through it so its rules apply.
    ANKI_GATEWAY_URL: str = Field(default_factory=lambda: os.getenv("ANKI_GATEWAY_URL", "http://127.0.0.1:8011"))
    # This machine only; HOST=0.0.0.0 opens it to the network (then add the name used to ALLOWED_HOSTS).
    HOST: str = Field(default_factory=lambda: os.getenv("HOST", "127.0.0.1"))
    # Names this app may be opened under, comma separated; requests under any other name are refused.
    ALLOWED_HOSTS: List[str] = Field(default_factory=lambda: [
        h.strip() for h in os.getenv("ALLOWED_HOSTS", "localhost,127.0.0.1").split(",") if h.strip()])
    PORT: int = Field(default_factory=lambda: int(os.getenv("PORT", "8000")))
    DATABASE_PATH: Path = Field(default_factory=lambda: Path(os.getenv("ESSAY_DB_PATH") or DB_PATH))
    GEMINI_MODEL: str = Field(default_factory=lambda: os.getenv("GEMINI_MODEL", "gemini-3.8-flash"))
    # Essay review (error detection, scoring, feedback) runs on the local `claude -p` CLI, i.e. the Claude
    # subscription; "gemini" sends it to the paid Gemini key instead. Band scores of the two are not comparable.
    REVIEW_BACKEND: str = Field(default_factory=lambda: os.getenv("REVIEW_BACKEND", "claude_cli"))
    CLAUDE_REVIEW_MODEL: str = Field(default_factory=lambda: os.getenv("CLAUDE_REVIEW_MODEL", "claude-haiku-5-5"))
    # Second error detector (local GECToR server, ../gec/server.py); off or unreachable = review without it
    GEC_ENABLED: bool = Field(default_factory=lambda: os.getenv("GEC_ENABLED", "1") != "0")
    GEC_URL: str = Field(default_factory=lambda: os.getenv("GEC_URL", "http://127.0.0.1:8010"))
    GEC_TIMEOUT: float = Field(default_factory=lambda: float(os.getenv("GEC_TIMEOUT", "20")))
    # Grammar cards are fixed and checked by Sonnet before they are added: on 53 real cards it caught
    # 7/8 remaining grammar errors and 4/4 wrong translations, Haiku 7/8 and 2/4 (2026-11-22).
    CLAUDE_CARD_MODEL: str = Field(default_factory=lambda: os.getenv("CLAUDE_CARD_MODEL", "claude-sonnet-5-5"))
    # One JSON line per Gemini call of a review (label, seconds, tokens) and one summary line per review.
    REVIEW_METRICS_PATH: Optional[Path] = Field(default_factory=lambda: DATA_DIR / "review_metrics.jsonl")

settings = Settings()
