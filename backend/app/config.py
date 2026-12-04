"""Runtime configuration.

Every value comes from an environment variable with a safe default.
Nothing secret is hard-coded: ADMIN_TOKEN is optional and only read from the environment.
"""
from __future__ import annotations

import os
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


DATA_PACK_DIR = Path(os.getenv("DATA_PACK_DIR", str(ROOT_DIR / "data" / "Data_Pack")))
VAR_DIR = Path(os.getenv("VAR_DIR", str(ROOT_DIR / "var")))
DB_PATH = Path(os.getenv("DB_PATH", str(VAR_DIR / "aquasentinel.db")))
LOG_DIR = Path(os.getenv("LOG_DIR", str(VAR_DIR / "logs")))
FRONTEND_DIR = Path(os.getenv("FRONTEND_DIR", str(ROOT_DIR / "frontend")))

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
AUTO_LOAD_BASELINE = _env_bool("AUTO_LOAD_BASELINE", True)
RESET_ON_START = _env_bool("RESET_ON_START", False)
BASELINE_DAYS = int(os.getenv("BASELINE_DAYS", "28"))
GENERATOR_SEED = int(os.getenv("GENERATOR_SEED", "2026"))

# Optional shared token for mutating endpoints (scenario replay, ingest upload,
# fault injection, case actions). Unset = open demo mode (documented in README).
ADMIN_TOKEN = os.getenv("ADMIN_TOKEN") or None

# Optional fixed operational clock (ISO-8601 UTC). Default: replay clock that
# follows the latest ingested event.
CLOCK_OVERRIDE = os.getenv("CLOCK_OVERRIDE") or None

APP_NAME = "AquaSentinel Command"
API_VERSION = "1.0.0"
POLICY_VERSION = "fusion-policy-1.0.0"
MODEL_VERSION = "temporal-rf-1.0.0"
GENERATOR_VERSION = "history-gen-1.0.0"
NLP_VERSION = "report-nlp-1.0.0"
