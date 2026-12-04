"""Structured JSON logging with PII redaction and an in-memory event ring buffer.

* Every log line is one JSON object (stdout + rotating file var/logs/app.jsonl).
* Phone numbers, e-mail addresses and long digit runs are redacted from every string.
* Free-text fields (citizen report text) are never logged; only IDs are.
"""
from __future__ import annotations

import json
import logging
import re
import sys
import threading
from collections import deque
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from typing import Any

from . import config

_PHONE = re.compile(r"(?:\+?88)?01[3-9]\d{8}")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_LONG_DIGITS = re.compile(r"\b\d{9,}\b")
SENSITIVE_KEYS = {"text", "reporter_name", "phone", "email", "raw_text"}

_events: deque = deque(maxlen=1500)
_events_lock = threading.Lock()
_configured = False
logger = logging.getLogger("aquasentinel")


def redact(value: Any) -> Any:
    """Recursively redact PII patterns from strings / containers."""
    if isinstance(value, str):
        value = _EMAIL.sub("[redacted-email]", value)
        value = _PHONE.sub("[redacted-phone]", value)
        value = _LONG_DIGITS.sub("[redacted-number]", value)
        return value
    if isinstance(value, dict):
        out = {}
        for key, val in value.items():
            if key in SENSITIVE_KEYS and isinstance(val, str):
                out[key] = f"[redacted-text:{len(val)} chars]"
            else:
                out[key] = redact(val)
        return out
    if isinstance(value, (list, tuple)):
        return [redact(v) for v in value]
    return value


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": _now_iso(),
            "level": record.levelname,
            "logger": record.name,
            "msg": redact(record.getMessage()),
        }
        extra = getattr(record, "event_fields", None)
        if isinstance(extra, dict):
            payload.update(extra)
        if record.exc_info:
            payload["exc"] = redact(self.formatException(record.exc_info))
        # ASCII-escaped so Bangla text can never break a Windows console code page.
        return json.dumps(payload, ensure_ascii=True, default=str)


def setup_logging() -> None:
    global _configured
    if _configured:
        return
    logger.setLevel(getattr(logging, config.LOG_LEVEL, logging.INFO))
    logger.propagate = False
    formatter = JsonFormatter()
    stream = logging.StreamHandler(sys.stdout)
    stream.setFormatter(formatter)
    logger.addHandler(stream)
    try:
        config.LOG_DIR.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            config.LOG_DIR / "app.jsonl", maxBytes=5_000_000, backupCount=3, encoding="utf-8"
        )
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)
    except OSError:  # read-only filesystem: stdout logging still works
        logger.warning("file logging disabled (log dir not writable)")
    _configured = True


def log_event(event: str, level: str = "INFO", **fields: Any) -> None:
    """Log a structured event and keep it in the ring buffer for the UI."""
    clean = redact(fields)
    record = {"ts": _now_iso(), "event": event, "level": level.upper(), **clean}
    with _events_lock:
        _events.append(record)
    logger.log(getattr(logging, level.upper(), logging.INFO), event,
               extra={"event_fields": {"event": event, **clean}})


def recent_events(limit: int = 200, prefix: str | None = None, level: str | None = None) -> list[dict]:
    with _events_lock:
        items = list(_events)
    if prefix:
        items = [e for e in items if str(e.get("event", "")).startswith(prefix)]
    if level:
        items = [e for e in items if e.get("level") == level.upper()]
    return list(reversed(items))[:limit]
