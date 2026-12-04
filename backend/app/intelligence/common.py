"""Shared helpers and the in-memory data snapshot every intelligence role reads."""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from .. import config
from ..db import db, loads
from ..ingest.validators import iso, parse_ts

BN_DIGITS = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")
LOCAL_OFFSET = timedelta(hours=6)  # Bangladesh Standard Time (UTC+6)


def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return lo
    return max(lo, min(hi, x))


def sigmoid(x: float) -> float:
    if x >= 0:
        z = math.exp(-x)
        return 1.0 / (1.0 + z)
    z = math.exp(x)
    return z / (1.0 + z)


def logit(p: float) -> float:
    p = clamp(p, 1e-6, 1 - 1e-6)
    return math.log(p / (1 - p))


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def point_in_polygon(lat: float, lon: float, geometry: dict) -> bool:
    try:
        ring = geometry["coordinates"][0]
    except (KeyError, IndexError, TypeError):
        return False
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat):
            x_cross = (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi
            if lon < x_cross:
                inside = not inside
        j = i
    return inside


def bn_num(value) -> str:
    return str(value).translate(BN_DIGITS)


def fmt_local(dt: datetime | None) -> str:
    if dt is None:
        return "n/a"
    return (dt + LOCAL_OFFSET).strftime("%Y-%m-%d %H:%M") + " BST"


def hours_between(later: datetime, earlier: datetime) -> float:
    return (later - earlier).total_seconds() / 3600.0


# --------------------------------------------------------------------------- clock
def compute_clock() -> datetime:
    """Operational replay clock = latest ingested event time (or an explicit override)."""
    if config.CLOCK_OVERRIDE:
        dt = parse_ts(config.CLOCK_OVERRIDE)
        if dt:
            return dt
    override = db.get_state("clock_override")
    if override:
        dt = parse_ts(override)
        if dt:
            return dt
    queries = [
        "SELECT MAX(ts) AS m FROM dma_metrics WHERE origin != 'generated'",
        "SELECT MAX(ts) AS m FROM citizen_reports",
        "SELECT MAX(ts_start) AS m FROM pressure_events",
        "SELECT MAX(ts_end) AS m FROM pressure_events",
        "SELECT MAX(last_live_at) AS m FROM sensor_status",
        "SELECT MAX(applies_at) AS m FROM metric_flag_overlays",
        "SELECT MAX(closed_at) AS m FROM work_orders",
        "SELECT MAX(opened_at) AS m FROM work_orders",
    ]
    candidates = []
    for sql in queries:
        row = db.query_one(sql)
        if row and row.get("m"):
            dt = parse_ts(row["m"])
            if dt:
                candidates.append(dt)
    return max(candidates) if candidates else datetime.now(timezone.utc).replace(microsecond=0)


# ------------------------------------------------------------------------ snapshot
@dataclass
class DataSnapshot:
    clock: datetime
    dmas: dict[str, dict]
    metrics: dict[str, list[dict]]
    overlays: dict[str, list[dict]]
    reports: list[dict]
    work_orders: list[dict]
    pressure_events: list[dict]
    sensors: list[dict]
    sites: list[dict]
    crews: list[dict]
    landmarks: list[dict]
    boundaries: dict[str, dict]
    cases: list[dict]
    global_ingest_status: str = "ok"
    applied_scenarios: list[str] = field(default_factory=list)


def load_snapshot() -> DataSnapshot:
    clock = compute_clock()
    dmas = {r["dma_id"]: r for r in db.query("SELECT * FROM dma_master ORDER BY dma_id")}

    metrics: dict[str, list[dict]] = {d: [] for d in dmas}
    for row in db.query(
        "SELECT dma_id, ts, metered_consumption_kl, night_flow_kl_h, inflow_kl, data_quality_flags,"
        " origin, source FROM dma_metrics ORDER BY dma_id, ts"
    ):
        dt = parse_ts(row["ts"])
        if dt is None or dt > clock:
            continue
        row["dt"] = dt
        row["flags"] = loads(row["data_quality_flags"], ["ok"]) or ["ok"]
        row["daily"] = dt.hour == 0 and dt.minute == 0 and dt.second == 0
        metrics.setdefault(row["dma_id"], []).append(row)

    overlays: dict[str, list[dict]] = {}
    for row in db.query("SELECT * FROM metric_flag_overlays ORDER BY applies_at"):
        dt = parse_ts(row["applies_at"])
        if dt is None or dt > clock:
            continue
        row["dt"] = dt
        row["flags"] = loads(row["flags"], [])
        overlays.setdefault(row["dma_id"], []).append(row)

    reports = []
    for row in db.query("SELECT * FROM citizen_reports ORDER BY ts, report_id"):
        dt = parse_ts(row["ts"])
        if dt is None or dt > clock:
            continue
        row["dt"] = dt
        row["ingest_warnings"] = loads(row.get("ingest_warnings"), [])
        reports.append(row)

    boundaries = {}
    for row in db.query("SELECT * FROM dma_boundaries"):
        row["geometry"] = loads(row["geometry"], {})
        boundaries[row["dma_id"]] = row

    cases = db.query("SELECT case_id, dma_id, status, assigned_crew, owner FROM cases")
    state_status = db.get_state("global_ingest_status", "ok") or "ok"
    applied = db.get_state("applied_scenarios", []) or []

    return DataSnapshot(
        clock=clock,
        dmas=dmas,
        metrics=metrics,
        overlays=overlays,
        reports=reports,
        work_orders=db.query("SELECT * FROM work_orders ORDER BY opened_at"),
        pressure_events=db.query("SELECT * FROM pressure_events ORDER BY ts_start"),
        sensors=db.query("SELECT * FROM sensor_status ORDER BY sensor_id"),
        sites=db.query("SELECT * FROM critical_sites ORDER BY site_id"),
        crews=db.query("SELECT * FROM crews ORDER BY crew_id"),
        landmarks=db.query("SELECT * FROM landmarks ORDER BY landmark_id"),
        boundaries=boundaries,
        cases=cases,
        global_ingest_status=state_status,
        applied_scenarios=applied,
    )


def evidence(role: str, signal: str, text: str, source: str | None = None, value=None) -> dict:
    return {"role": role, "signal": signal, "text": text, "source": source, "value": value}


__all__ = [
    "DataSnapshot", "load_snapshot", "compute_clock", "clamp", "sigmoid", "logit", "haversine_m",
    "point_in_polygon", "bn_num", "fmt_local", "hours_between", "evidence", "iso", "parse_ts",
]
