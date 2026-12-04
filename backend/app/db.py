"""SQLite persistence layer.

* WAL journal mode, one shared connection guarded by a re-entrant lock
  (single API worker; documented in docs/ARCHITECTURE.md).
* Transient `database is locked` errors are retried with exponential back-off.
* A fault switch (`fault_down`) simulates a DB outage for the resilience demo;
  callers receive DBUnavailable and the API falls back to the cached snapshot.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from . import config
from .logging_setup import log_event


class DBUnavailable(RuntimeError):
    """Raised when the database cannot be reached (real or injected fault)."""


SCHEMA = """
CREATE TABLE IF NOT EXISTS dma_master(
  dma_id TEXT PRIMARY KEY, name TEXT, zone_code TEXT, centroid_lat REAL, centroid_lon REAL,
  population_est INTEGER, pipe_km_est REAL, parent_dma_id TEXT, origin TEXT, source TEXT, batch_id TEXT);
CREATE TABLE IF NOT EXISTS dma_metrics(
  id INTEGER PRIMARY KEY AUTOINCREMENT, dma_id TEXT NOT NULL, ts TEXT NOT NULL,
  metered_consumption_kl REAL, night_flow_kl_h REAL, inflow_kl REAL,
  data_quality_flags TEXT NOT NULL, ground_truth_tag TEXT,
  origin TEXT NOT NULL, source TEXT, batch_id TEXT, created_at TEXT,
  UNIQUE(dma_id, ts));
CREATE TABLE IF NOT EXISTS metric_flag_overlays(
  id INTEGER PRIMARY KEY AUTOINCREMENT, dma_id TEXT NOT NULL, applies_at TEXT NOT NULL,
  flags TEXT NOT NULL, source TEXT, batch_id TEXT, created_at TEXT,
  UNIQUE(dma_id, applies_at, source));
CREATE TABLE IF NOT EXISTS citizen_reports(
  report_id TEXT PRIMARY KEY, ts TEXT NOT NULL, channel TEXT, text TEXT, language TEXT,
  landmark TEXT, dma_id_hint TEXT, lat REAL, lon REAL, duplicate_of TEXT,
  origin TEXT, source TEXT, batch_id TEXT, ingest_warnings TEXT);
CREATE TABLE IF NOT EXISTS work_orders(
  wo_id TEXT PRIMARY KEY, dma_id TEXT NOT NULL, opened_at TEXT NOT NULL, type TEXT, status TEXT,
  priority_hint TEXT, sla_hours_remaining REAL, assignee_role TEXT, closed_at TEXT,
  resolution_code TEXT, notes TEXT, origin TEXT, source TEXT, batch_id TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS pressure_events(
  event_id TEXT PRIMARY KEY, dma_id TEXT NOT NULL, ts_start TEXT NOT NULL, ts_end TEXT,
  severity TEXT, pressure_kpa REAL, sensor_id TEXT, feed_status TEXT,
  origin TEXT, source TEXT, batch_id TEXT);
CREATE TABLE IF NOT EXISTS sensor_status(
  sensor_id TEXT PRIMARY KEY, dma_id TEXT NOT NULL, feed_status TEXT NOT NULL,
  last_live_at TEXT, source TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS critical_sites(
  site_id TEXT PRIMARY KEY, name TEXT, site_type TEXT, dma_id TEXT, lat REAL, lon REAL,
  origin TEXT, source TEXT, batch_id TEXT);
CREATE TABLE IF NOT EXISTS crews(
  crew_id TEXT PRIMARY KEY, crew_name TEXT, crew_type TEXT, assignee_role TEXT, shift TEXT,
  shift_start TEXT, shift_end TEXT, status TEXT, base_zone_code TEXT, max_jobs_per_shift INTEGER,
  origin TEXT, source TEXT, batch_id TEXT);
CREATE TABLE IF NOT EXISTS landmarks(
  landmark_id TEXT PRIMARY KEY, landmark TEXT, aliases TEXT, dma_id TEXT, lat REAL, lon REAL,
  origin TEXT, source TEXT, batch_id TEXT);
CREATE TABLE IF NOT EXISTS dma_boundaries(
  dma_id TEXT PRIMARY KEY, name TEXT, geometry TEXT NOT NULL, origin TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS system_state(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS ingest_batches(
  batch_id TEXT PRIMARY KEY, entity TEXT, source TEXT, origin TEXT, started_at TEXT,
  finished_at TEXT, rows_total INTEGER, accepted INTEGER, rejected INTEGER, duplicates INTEGER,
  warnings INTEGER, status TEXT);
CREATE TABLE IF NOT EXISTS ingest_rejections(
  id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT, entity TEXT, source TEXT,
  row_number INTEGER, reasons TEXT, raw TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS cases(
  case_id TEXT PRIMARY KEY, dma_id TEXT NOT NULL, status TEXT NOT NULL, owner TEXT,
  assigned_crew TEXT, lane TEXT, pattern TEXT, priority_rank INTEGER, priority_score REAL,
  risk_score REAL, confidence REAL, review_required INTEGER, recommended_action TEXT,
  evidence TEXT, linked_work_orders TEXT, resolution TEXT, created_at TEXT, updated_at TEXT,
  data_clock TEXT, last_snapshot TEXT);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT, epoch INTEGER, entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL, at TEXT NOT NULL, data_clock TEXT, actor TEXT, actor_role TEXT,
  action TEXT NOT NULL, from_status TEXT, to_status TEXT, note TEXT, details TEXT);
CREATE TABLE IF NOT EXISTS fusion_runs(
  run_id TEXT PRIMARY KEY, at TEXT, data_clock TEXT, trigger TEXT, mode TEXT, duration_ms REAL,
  policy_version TEXT, model_version TEXT, roles_status TEXT, summary TEXT, payload TEXT);
CREATE INDEX IF NOT EXISTS idx_metrics_dma_ts ON dma_metrics(dma_id, ts);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_reports_ts ON citizen_reports(ts);
"""

# Tables cleared by a baseline reset. audit_log, system_state and fusion_runs are kept
# (audit history is append-only; a reset is itself written to the audit log).
RESETTABLE_TABLES = [
    "dma_master", "dma_metrics", "metric_flag_overlays", "citizen_reports", "work_orders",
    "pressure_events", "sensor_status", "critical_sites", "crews", "landmarks",
    "dma_boundaries", "ingest_batches", "ingest_rejections", "cases",
]


class Database:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.RLock()
        self._conn: sqlite3.Connection | None = None
        self.fault_down = False

    # ------------------------------------------------------------------ setup
    def connect(self, path: Path | None = None) -> None:
        with self._lock:
            if path is not None:
                self.path = Path(path)
            if self._conn is not None:
                try:
                    self._conn.close()
                except sqlite3.Error:
                    pass
            self.path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(self.path), check_same_thread=False, timeout=10)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.executescript(SCHEMA)
            conn.commit()
            self._conn = conn

    def _get(self) -> sqlite3.Connection:
        if self.fault_down:
            raise DBUnavailable("database unavailable (fault injected)")
        if self._conn is None:
            self.connect()
        assert self._conn is not None
        return self._conn

    def _retry(self, fn):
        delay = 0.05
        for attempt in range(4):
            try:
                return fn()
            except sqlite3.OperationalError as exc:  # e.g. database is locked
                if attempt == 3:
                    raise DBUnavailable(str(exc)) from exc
                log_event("db.retry", level="WARNING", attempt=attempt + 1, error=str(exc))
                time.sleep(delay)
                delay *= 2
        return None

    # ---------------------------------------------------------------- helpers
    def query(self, sql: str, params: tuple | list = ()) -> list[dict]:
        def run():
            with self._lock:
                cur = self._get().execute(sql, params)
                return [dict(r) for r in cur.fetchall()]
        return self._retry(run)

    def query_one(self, sql: str, params: tuple | list = ()) -> dict | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def execute(self, sql: str, params: tuple | list = ()) -> int:
        def run():
            with self._lock:
                conn = self._get()
                cur = conn.execute(sql, params)
                conn.commit()
                return cur.lastrowid
        return self._retry(run)

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._get()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise

    def ping(self) -> bool:
        self.query("SELECT 1 AS ok")
        return True

    def is_empty(self) -> bool:
        row = self.query_one("SELECT COUNT(*) AS n FROM dma_master")
        return not row or row["n"] == 0

    def reset_data(self) -> None:
        with self.transaction() as conn:
            for table in RESETTABLE_TABLES:
                conn.execute(f"DELETE FROM {table}")  # noqa: S608 - fixed table list
            for key in ("applied_scenarios", "global_ingest_status", "clock_override", "last_scenario"):
                conn.execute("DELETE FROM system_state WHERE key=?", (key,))

    # ------------------------------------------------------------ key/value
    def get_state(self, key: str, default: Any = None) -> Any:
        row = self.query_one("SELECT value FROM system_state WHERE key=?", (key,))
        if not row or row["value"] is None:
            return default
        try:
            return json.loads(row["value"])
        except (TypeError, ValueError):
            return default

    def set_state(self, key: str, value: Any) -> None:
        self.execute(
            "INSERT INTO system_state(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, json.dumps(value, default=str)),
        )


db = Database(config.DB_PATH)


def loads(value: Any, default: Any = None) -> Any:
    """Decode a JSON column safely."""
    if value is None or value == "":
        return default
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default
