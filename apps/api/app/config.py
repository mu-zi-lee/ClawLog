from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    db_path: Path
    allowed_origins: list[str]
    sse_poll_seconds: float


def load_settings() -> Settings:
    repo_root = Path(__file__).resolve().parents[3]
    default_data_dir = repo_root / "var"
    data_dir = Path(os.getenv("CLAWLOG_DATA_DIR", str(default_data_dir))).expanduser().resolve()
    db_path = Path(os.getenv("CLAWLOG_DB_PATH", str(data_dir / "clawlog.db"))).expanduser().resolve()

    origins_raw = os.getenv("CLAWLOG_ALLOWED_ORIGINS", "*")
    allowed_origins = [item.strip() for item in origins_raw.split(",") if item.strip()] or ["*"]

    try:
        sse_poll_seconds = float(os.getenv("CLAWLOG_SSE_POLL_SECONDS", "1.0"))
    except ValueError:
        sse_poll_seconds = 1.0

    return Settings(
        db_path=db_path,
        allowed_origins=allowed_origins,
        sse_poll_seconds=max(0.25, sse_poll_seconds),
    )


settings = load_settings()
