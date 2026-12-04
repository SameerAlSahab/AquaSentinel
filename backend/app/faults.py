"""Fault-injection switches used for the resilience demonstration.

Each switch simulates a real failure mode named in the problem statement (section 10):
  temporal_down / hydraulic_down / reports_down  -> one intelligence role down
  model_down                                     -> ML model service unavailable
  fusion_down                                    -> fusion layer fails -> fallback ranker
  db_down                                        -> DB unavailable -> cached read-only snapshot
"""
from __future__ import annotations

import threading

from .db import db
from .logging_setup import log_event

FAULT_DESCRIPTIONS = {
    "temporal_down": "Temporal / NRW anomaly role unavailable",
    "hydraulic_down": "Hydraulic / pressure role unavailable",
    "reports_down": "Citizen-report NLP role unavailable",
    "model_down": "ML pattern classifier unavailable (rule fallback)",
    "fusion_down": "Fusion layer failure (fallback ranker)",
    "db_down": "Database unavailable (cached read-only snapshot)",
}

_lock = threading.Lock()
_faults = {name: False for name in FAULT_DESCRIPTIONS}


def get_faults() -> dict[str, bool]:
    with _lock:
        return dict(_faults)


def is_on(name: str) -> bool:
    with _lock:
        return bool(_faults.get(name, False))


def set_fault(name: str, enabled: bool) -> dict[str, bool]:
    if name not in FAULT_DESCRIPTIONS:
        raise KeyError(name)
    with _lock:
        _faults[name] = bool(enabled)
        if name == "db_down":
            db.fault_down = bool(enabled)
    log_event("fault.toggle", level="WARNING" if enabled else "INFO", fault=name, enabled=bool(enabled))
    return get_faults()


def clear_all() -> dict[str, bool]:
    with _lock:
        for name in _faults:
            _faults[name] = False
        db.fault_down = False
    log_event("fault.clear_all")
    return get_faults()
