"""Batch ingest: CSV/JSON rows -> validated, de-duplicated records in SQLite.

Duplicate policy (documented in docs/DATA_NOTE.md):
  * reference data (dma_master, critical_sites, crews, landmarks): upsert
  * observations (metrics, reports, work orders, pressure events): insert-only.
    An identical re-delivery is counted as a duplicate and skipped; a *conflicting*
    record with the same key is rejected so original records are never changed.
"""
from __future__ import annotations

import csv
import io
import json
import math
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from ..db import db, loads
from ..logging_setup import log_event
from ..metrics import INGEST_ROWS
from .validators import (FIELD_TYPES, coerce_row, iso, redact_raw, schema_errors,
                         semantic_checks)

ENTITY_TABLE = {
    "dma_master": "dma_master", "dma_metrics": "dma_metrics", "citizen_reports": "citizen_reports",
    "work_orders": "work_orders", "pressure_events": "pressure_events",
    "critical_sites": "critical_sites", "crews": "crews", "landmark_gazetteer": "landmarks",
}
PRIMARY_KEY = {
    "dma_master": ["dma_id"], "dma_metrics": ["dma_id", "ts"], "citizen_reports": ["report_id"],
    "work_orders": ["wo_id"], "pressure_events": ["event_id"], "critical_sites": ["site_id"],
    "crews": ["crew_id"], "landmark_gazetteer": ["landmark_id"],
}
UPSERT_ENTITIES = {"dma_master", "critical_sites", "crews", "landmark_gazetteer"}
INGESTIBLE = sorted(ENTITY_TABLE)


@dataclass
class BatchResult:
    batch_id: str
    entity: str
    source: str
    origin: str
    rows_total: int = 0
    accepted: int = 0
    rejected: int = 0
    duplicates: int = 0
    warnings: int = 0
    status: str = "ok"
    rejections: list[dict] = field(default_factory=list)
    warning_details: list[dict] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def _now() -> str:
    return iso(datetime.now(timezone.utc))


def new_batch_id(prefix: str = "B") -> str:
    return f"{prefix}-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:6]}"


def read_csv_path(path: Path) -> list[dict]:
    with open(path, newline="", encoding="utf-8-sig") as handle:
        return list(csv.DictReader(handle))


def read_csv_bytes(data: bytes) -> list[dict]:
    text = data.decode("utf-8-sig", errors="replace")
    return list(csv.DictReader(io.StringIO(text)))


def _same(a: Any, b: Any) -> bool:
    if isinstance(a, float) or isinstance(b, float):
        try:
            return math.isclose(float(a), float(b), rel_tol=1e-9, abs_tol=1e-9)
        except (TypeError, ValueError):
            return False
    if (a in (None, "")) and (b in (None, "")):
        return True
    return a == b


def _identical(entity: str, record: dict, existing: dict) -> bool:
    for fld, ftype in FIELD_TYPES[entity].items():
        new_val = record.get(fld)
        old_val = existing.get(fld)
        if ftype == "flags":
            old_val = loads(old_val, [])
            new_val = new_val or []
            if sorted(old_val) != sorted(new_val):
                return False
            continue
        if not _same(new_val, old_val):
            return False
    return True


def _row_for_db(entity: str, record: dict, origin: str, source: str, batch_id: str,
                warnings: list[str]) -> dict:
    row = {fld: record.get(fld) for fld in FIELD_TYPES[entity]}
    if entity == "dma_metrics":
        row["data_quality_flags"] = json.dumps(record.get("data_quality_flags") or [])
        row["created_at"] = _now()
    if entity == "citizen_reports":
        row["ingest_warnings"] = json.dumps(warnings) if warnings else None
    if entity == "work_orders":
        row["updated_at"] = _now()
    row["origin"] = origin
    row["source"] = source
    row["batch_id"] = batch_id
    return row


def ingest_rows(entity: str, rows: Iterable[dict], source: str, origin: str = "original",
                first_row_number: int = 2) -> BatchResult:
    """Validate and store rows. Returns a BatchResult; never raises for bad rows."""
    if entity not in ENTITY_TABLE:
        raise ValueError(f"unknown entity '{entity}'")
    table = ENTITY_TABLE[entity]
    pk = PRIMARY_KEY[entity]
    result = BatchResult(batch_id=new_batch_id(), entity=entity, source=source, origin=origin)
    started = _now()
    known_dmas = {r["dma_id"] for r in db.query("SELECT dma_id FROM dma_master")}
    seen: set[tuple] = set()

    with db.transaction() as conn:
        for offset, raw in enumerate(rows):
            row_number = first_row_number + offset
            result.rows_total += 1
            record, errors, warnings = coerce_row(entity, raw)
            if not errors:
                errors.extend(schema_errors(entity, record))
            if not errors:
                sem_err, sem_warn = semantic_checks(entity, record, known_dmas)
                errors.extend(sem_err)
                warnings.extend(sem_warn)
            if errors:
                result.rejected += 1
                rejection = {"row_number": row_number, "reasons": errors, "raw": redact_raw(raw)}
                result.rejections.append(rejection)
                conn.execute(
                    "INSERT INTO ingest_rejections(batch_id, entity, source, row_number, reasons, raw, created_at)"
                    " VALUES(?,?,?,?,?,?,?)",
                    (result.batch_id, entity, source, row_number, json.dumps(errors),
                     json.dumps(rejection["raw"], ensure_ascii=False, default=str), _now()),
                )
                log_event("ingest.reject", level="WARNING", batch_id=result.batch_id, entity=entity,
                          source=source, row_number=row_number, reasons=errors)
                INGEST_ROWS.labels(entity, "rejected").inc()
                continue

            key = tuple(record.get(k) for k in pk)
            if key in seen:
                result.duplicates += 1
                INGEST_ROWS.labels(entity, "duplicate").inc()
                continue
            seen.add(key)

            where = " AND ".join(f"{k}=?" for k in pk)
            existing_row = conn.execute(f"SELECT * FROM {table} WHERE {where}", key).fetchone()  # noqa: S608
            existing = dict(existing_row) if existing_row else None

            if existing is not None and entity not in UPSERT_ENTITIES:
                if _identical(entity, record, existing):
                    result.duplicates += 1
                    INGEST_ROWS.labels(entity, "duplicate").inc()
                    continue
                reason = (f"conflicting duplicate: a record with key {dict(zip(pk, key))} already exists "
                          f"with different values; original kept unchanged")
                result.rejected += 1
                rejection = {"row_number": row_number, "reasons": [reason], "raw": redact_raw(raw)}
                result.rejections.append(rejection)
                conn.execute(
                    "INSERT INTO ingest_rejections(batch_id, entity, source, row_number, reasons, raw, created_at)"
                    " VALUES(?,?,?,?,?,?,?)",
                    (result.batch_id, entity, source, row_number, json.dumps([reason]),
                     json.dumps(rejection["raw"], ensure_ascii=False, default=str), _now()),
                )
                log_event("ingest.reject", level="WARNING", batch_id=result.batch_id, entity=entity,
                          source=source, row_number=row_number, reasons=[reason])
                INGEST_ROWS.labels(entity, "rejected").inc()
                continue
            if existing is not None and entity in UPSERT_ENTITIES and _identical(entity, record, existing):
                result.duplicates += 1
                INGEST_ROWS.labels(entity, "duplicate").inc()
                continue

            db_row = _row_for_db(entity, record, origin, source, result.batch_id, warnings)
            cols = list(db_row)
            verb = "INSERT OR REPLACE" if entity in UPSERT_ENTITIES else "INSERT"
            conn.execute(
                f"{verb} INTO {table}({', '.join(cols)}) VALUES({', '.join('?' for _ in cols)})",  # noqa: S608
                [db_row[c] for c in cols],
            )
            if entity == "dma_master":
                known_dmas.add(record["dma_id"])
            result.accepted += 1
            INGEST_ROWS.labels(entity, "accepted").inc()
            if warnings:
                result.warnings += 1
                result.warning_details.append({"row_number": row_number, "key": list(key), "warnings": warnings})

        if result.rejected and result.accepted:
            result.status = "partial"
        elif result.rejected and not result.accepted:
            result.status = "rejected"
        elif result.rows_total == 0:
            result.status = "empty"
        conn.execute(
            "INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
            " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (result.batch_id, entity, source, origin, started, _now(), result.rows_total, result.accepted,
             result.rejected, result.duplicates, result.warnings, result.status),
        )
    log_event("ingest.batch", batch_id=result.batch_id, entity=entity, source=source, origin=origin,
              rows_total=result.rows_total, accepted=result.accepted, rejected=result.rejected,
              duplicates=result.duplicates, warnings=result.warnings, status=result.status)
    return result


def record_special_batch(entity: str, source: str, origin: str, total: int, accepted: int,
                         rejected: int = 0, duplicates: int = 0, status: str = "ok") -> str:
    """Register a non-row batch (GeoJSON, scenario JSON, generator) in the ingest monitor."""
    batch_id = new_batch_id()
    now = _now()
    db.execute(
        "INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
        " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (batch_id, entity, source, origin, now, now, total, accepted, rejected, duplicates, 0, status),
    )
    log_event("ingest.batch", batch_id=batch_id, entity=entity, source=source, origin=origin,
              rows_total=total, accepted=accepted, rejected=rejected, duplicates=duplicates, status=status)
    return batch_id


def record_rejection(batch_id: str, entity: str, source: str, row_number: int, reasons: list[str],
                     raw: dict) -> None:
    db.execute(
        "INSERT INTO ingest_rejections(batch_id, entity, source, row_number, reasons, raw, created_at)"
        " VALUES(?,?,?,?,?,?,?)",
        (batch_id, entity, source, row_number, json.dumps(reasons),
         json.dumps(redact_raw(raw), ensure_ascii=False, default=str), _now()),
    )
    log_event("ingest.reject", level="WARNING", batch_id=batch_id, entity=entity, source=source,
              row_number=row_number, reasons=reasons)


def ingest_csv_file(entity: str, path: Path, origin: str = "original") -> BatchResult:
    rows = read_csv_path(path)
    return ingest_rows(entity, rows, source=str(path.name), origin=origin)


# ------------------------------------------------------------------ geometry
def load_boundaries(path: Path) -> dict:
    """Load DMA polygons from GeoJSON (only features whose dma_id is in dma_master)."""
    known = {r["dma_id"]: r for r in db.query("SELECT dma_id, name FROM dma_master")}
    data = json.loads(path.read_text(encoding="utf-8"))
    total = accepted = rejected = 0
    batch_id = new_batch_id()
    for idx, feature in enumerate(data.get("features", []), start=1):
        total += 1
        props = feature.get("properties") or {}
        geom = feature.get("geometry") or {}
        dma_id = props.get("dma_id")
        if dma_id not in known or geom.get("type") != "Polygon":
            rejected += 1
            record_rejection(batch_id, "dma_boundaries", path.name, idx,
                             ["feature has unknown dma_id or non-Polygon geometry"], {"dma_id": dma_id})
            continue
        db.execute(
            "INSERT OR REPLACE INTO dma_boundaries(dma_id, name, geometry, origin) VALUES(?,?,?,?)",
            (dma_id, props.get("name") or known[dma_id]["name"], json.dumps(geom), "original"),
        )
        accepted += 1
    status = "ok" if not rejected else ("partial" if accepted else "rejected")
    db.execute(
        "INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
        " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (batch_id, "dma_boundaries", path.name, "original", _now(), _now(), total, accepted, rejected, 0, 0, status),
    )
    log_event("ingest.batch", batch_id=batch_id, entity="dma_boundaries", source=path.name,
              rows_total=total, accepted=accepted, rejected=rejected, status=status)
    return {"batch_id": batch_id, "total": total, "accepted": accepted, "rejected": rejected}


def generate_missing_boundaries(half_size_deg: float = 0.0025) -> int:
    """Approximate square boundaries (~550 m) for DMAs without a supplied polygon.

    Labelled origin='generated' and drawn dashed in the UI. Documented in DATA_NOTE.md.
    """
    have = {r["dma_id"] for r in db.query("SELECT dma_id FROM dma_boundaries")}
    created = 0
    for dma in db.query("SELECT dma_id, name, centroid_lat, centroid_lon FROM dma_master"):
        if dma["dma_id"] in have or dma["centroid_lat"] is None:
            continue
        lat, lon, d = dma["centroid_lat"], dma["centroid_lon"], half_size_deg
        ring = [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]
        geom = {"type": "Polygon", "coordinates": [[[round(x, 6), round(y, 6)] for x, y in ring]]}
        db.execute(
            "INSERT OR REPLACE INTO dma_boundaries(dma_id, name, geometry, origin) VALUES(?,?,?,?)",
            (dma["dma_id"], dma["name"], json.dumps(geom), "generated"),
        )
        created += 1
    if created:
        record_special_batch("dma_boundaries", "generator:approx-square-boundaries", "generated", created, created)
    return created


def derive_sensor_status_from_events() -> int:
    """Initial sensor feed state from pressure_events.csv (latest event per sensor).

    No heartbeat timestamp is supplied in the baseline, so last_live_at stays NULL and
    the supplied feed_status is trusted until a feed-status file (Scenario C) arrives.
    """
    events = db.query("SELECT * FROM pressure_events WHERE sensor_id IS NOT NULL ORDER BY ts_start")
    latest: dict[str, dict] = {}
    for ev in events:
        latest[ev["sensor_id"]] = ev
    for sensor_id, ev in latest.items():
        db.execute(
            "INSERT OR REPLACE INTO sensor_status(sensor_id, dma_id, feed_status, last_live_at, source, updated_at)"
            " VALUES(?,?,?,?,?,?)",
            (sensor_id, ev["dma_id"], ev.get("feed_status") or "live", None,
             "derived:pressure_events.csv", _now()),
        )
    return len(latest)
