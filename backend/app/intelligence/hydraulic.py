"""ROLE 2 – Hydraulic / pressure-stress intelligence.

Signals per DMA
  * pressure events : severity weight x recency (active, ended with 12 h half-life decay)
                      x pressure deficit vs a 150 kPa reference service level
  * work-order stress: open suspected-leak / pressure-survey work orders, weighted by age
  * feed freshness   : sensor status (live / stale / offline / no coverage) + last_live_at
Hybrid rule score; reliability falls with stale or offline feeds and the evidence is marked
"frozen at last live reading" (no false certainty on stale data).
"""
from __future__ import annotations

import math

from .common import clamp, evidence, fmt_local, hours_between, iso, parse_ts

ROLE = "hydraulic"
SEVERITY_WEIGHT = {"low": 0.35, "medium": 0.65, "high": 0.9}
REFERENCE_SERVICE_KPA = 150.0
WO_TYPE_WEIGHT = {"suspected_leak": 1.0, "pressure_survey": 0.5, "meter_audit": 0.0,
                  "illegal_connection_review": 0.0}
OPEN_WO_STATUSES = {"open", "assigned", "in_progress", "escalated"}
STATUS_ORDER = {"live": 0, "stale": 1, "offline": 2}


def feed_state(sensors: list[dict], clock) -> dict:
    if not sensors:
        return {"status": "no_coverage", "reliability": 0.45, "last_live_at": None, "staleness_min": None,
                "sensor_ids": [], "note": "No pressure telemetry for this DMA"}
    worst = max(sensors, key=lambda s: STATUS_ORDER.get(s["feed_status"], 1))
    status = worst["feed_status"]
    last = parse_ts(worst.get("last_live_at"))
    staleness = round(hours_between(clock, last) * 60) if last else None
    note = ""
    if status == "live":
        if staleness is not None and staleness > 30:
            rel = 0.85
            note = f"Reported live but last heartbeat {staleness} min ago"
        else:
            rel = 1.0
            note = "Live" if last else "Live (status as supplied; no heartbeat timestamp in feed)"
    elif status == "stale":
        hours = (staleness or 60) / 60.0
        rel = max(0.3, 0.55 - 0.05 * hours)
        note = f"Stale since {iso(last) if last else 'unknown'} ({staleness} min)"
    else:
        rel = 0.25
        note = f"Offline since {iso(last) if last else 'unknown'}"
    return {"status": status, "reliability": round(rel, 3), "last_live_at": iso(last) if last else None,
            "last_live_local": fmt_local(last) if last else None, "staleness_min": staleness,
            "sensor_ids": [s["sensor_id"] for s in sensors], "note": note,
            "source": worst.get("source")}


def analyze(snap) -> dict[str, dict]:
    clock = snap.clock
    sensors_by_dma: dict[str, list[dict]] = {}
    for s in snap.sensors:
        sensors_by_dma.setdefault(s["dma_id"], []).append(s)
    out = {}
    for dma_id in snap.dmas:
        feed = feed_state(sensors_by_dma.get(dma_id, []), clock)
        degraded = feed["status"] in ("stale", "offline")
        frozen_at = parse_ts(feed["last_live_at"]) if degraded else None
        ev, caveats, events_out = [], [], []
        pressure_strength = 0.0

        for e in snap.pressure_events:
            if e["dma_id"] != dma_id:
                continue
            start, end = parse_ts(e["ts_start"]), parse_ts(e["ts_end"])
            if start is None or start > clock:
                continue
            if end is None or end >= clock:
                open_h = hours_between(clock, start)
                recency = 1.0 if open_h <= 24 else max(0.3, math.exp(-(open_h - 24) / 24))
                state = "active" if open_h <= 24 else "unconfirmed (no end time, >24 h)"
            else:
                since_end = hours_between(clock, end)
                recency = math.exp(-since_end / 12.0)
                state = "ended"
            if degraded and end is None:
                state = f"frozen (last live {iso(frozen_at) if frozen_at else 'unknown'})"
            kpa = e.get("pressure_kpa")
            deficit = clamp((REFERENCE_SERVICE_KPA - float(kpa)) / 50.0) if kpa is not None else 0.0
            strength = SEVERITY_WEIGHT.get(e.get("severity") or "low", 0.35) * recency * (0.8 + 0.2 * deficit)
            pressure_strength = max(pressure_strength, strength)
            events_out.append({
                "event_id": e["event_id"], "severity": e.get("severity"), "pressure_kpa": kpa,
                "ts_start": e["ts_start"], "ts_end": e.get("ts_end"), "sensor_id": e.get("sensor_id"),
                "state": state, "recency": round(recency, 3), "strength": round(strength, 3),
            })
            if strength >= 0.05:
                when = f"since {e['ts_start']}" if end is None else f"{e['ts_start']} → {e['ts_end']}"
                ev.append(evidence(ROLE, "pressure_event",
                                   f"Pressure event {e['event_id']} ({e.get('severity')}, {kpa} kPa) {state} {when}",
                                   f"pressure_events/{e['event_id']}", round(strength, 3)))

        wo_stress, wos = 0.0, []
        for wo in snap.work_orders:
            if wo["dma_id"] != dma_id:
                continue
            opened = parse_ts(wo["opened_at"])
            age_d = hours_between(clock, opened) / 24.0 if opened else 0.0
            is_open = (wo.get("status") or "") in OPEN_WO_STATUSES
            weight = WO_TYPE_WEIGHT.get(wo.get("type") or "", 0.0)
            hint = {"high": 0.2, "medium": 0.1}.get(wo.get("priority_hint") or "", 0.0)
            stress = weight * (0.8 * clamp(age_d / 14.0) + hint) if is_open else 0.0
            wo_stress = max(wo_stress, stress)
            wos.append({
                "wo_id": wo["wo_id"], "type": wo.get("type"), "status": wo.get("status"),
                "age_days": round(age_d, 1), "sla_hours_remaining": wo.get("sla_hours_remaining"),
                "assignee_role": wo.get("assignee_role"), "priority_hint": wo.get("priority_hint"),
                "stress": round(stress, 3), "closed_at": wo.get("closed_at"),
                "resolution_code": wo.get("resolution_code"),
            })
            if is_open and weight > 0:
                ev.append(evidence(ROLE, "work_order",
                                   f"{wo['wo_id']} {wo.get('type')} {wo.get('status')} for {age_d:.1f} d "
                                   f"(SLA {wo.get('sla_hours_remaining')} h remaining)",
                                   f"work_orders/{wo['wo_id']}", round(age_d, 1)))
            if wo.get("type") == "illegal_connection_review":
                caveats.append(f"{wo['wo_id']} is an illegal-connection REVIEW category only – not a finding")

        score = clamp(0.65 * pressure_strength + 0.35 * wo_stress)
        reliability = 0.7 * feed["reliability"] + 0.3
        if degraded:
            caveats.append(
                f"Pressure feed {feed['status']} (sensor {', '.join(feed['sensor_ids'])}, last live "
                f"{feed['last_live_at'] or 'unknown'}, {feed['staleness_min']} min) – hydraulic evidence frozen at "
                f"last live reading; confidence lowered")
        elif feed["status"] == "no_coverage":
            caveats.append("No pressure sensor coverage – hydraulic role relies on work orders only")
        ev.append(evidence(ROLE, "feed_status", f"Pressure feed: {feed['note']}", "sensor_status",
                           feed["status"]))
        out[dma_id] = {
            "dma_id": dma_id, "role": ROLE, "status": "ok",
            "hydraulic_score": round(score, 4), "pressure_strength": round(pressure_strength, 4),
            "wo_stress": round(wo_stress, 4), "reliability": round(reliability, 4),
            "feed": feed, "degraded": degraded,
            "frozen_at": iso(frozen_at) if frozen_at else None,
            "events": events_out, "work_orders": wos, "evidence": ev, "caveats": caveats,
        }
    return out
