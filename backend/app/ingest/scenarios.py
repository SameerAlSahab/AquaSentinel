"""Baseline load + scenario replay (A–E, holdout self-test, invalid-ingest test).

Usable from the API (POST /api/v1/scenarios/{id}/apply), the UI (Scenario Control page) and the CLI
(python scripts/cli.py apply B). Re-applying a scenario is idempotent: identical rows are counted as
duplicates, conflicting rows are rejected and originals are never changed.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .. import config
from ..db import db
from ..logging_setup import log_event
from ..metrics import SCENARIOS_APPLIED
from ..services import cases
from .baseline_gen import generate_history
from .loaders import (derive_sensor_status_from_events, generate_missing_boundaries, ingest_csv_file,
                      ingest_rows, load_boundaries, new_batch_id, read_csv_path, record_rejection)
from .validators import iso, parse_ts, schema_errors

SCENARIOS = {
    "A": {
        "title": "Billing-cycle consumption spike",
        "folder": "scenario_a_billing_spike", "files": ["dma_metrics_overlay.csv"],
        "expected": "DMA-JTR-002: metered consumption jumps, inflow flat, apparent loss negative → classified as a "
                    "billing artifact, desk-review lane, no field dispatch.",
    },
    "B": {
        "title": "Report flood with stable DMA metrics",
        "folder": "scenario_b_report_flood", "files": ["citizen_reports_burst.csv", "dma_metrics_overlay.csv"],
        "expected": "DMA-DHN-003: 10 reports in 18 min collapse to 1 incident (explicit + similarity duplicates); "
                    "metrics flat → REPORTS_WITHOUT_SCADA policy, verification-first, hydraulic confidence lowered, "
                    "review_required, no leak declared.",
    },
    "C": {
        "title": "Stale / delayed pressure ingest",
        "folder": "scenario_c_stale_pressure", "files": ["pressure_feed_status.json"],
        "expected": "GUL-014 stale (last live 14:32Z), MDP-007 offline, DHN-003 live. Flags applied to the last "
                    "known readings (values and original timestamps retained); per-DMA degraded mode, confidence "
                    "capped, review_required, global 'degraded' banner.",
    },
    "D": {
        "title": "Heat demand + real leak in one DMA",
        "folder": "scenario_d_combined_stress", "files": ["dma_metrics_overlay.csv"],
        "expected": "DMA-MDP-007: consumption and inflow up (demand surge) while night flow and loss balance stay "
                    "high → MULTI_CAUSE narrative; NRW estimated from loss balance only.",
    },
    "E": {
        "title": "Work order closed; metrics normalise",
        "folder": "scenario_e_case_closure", "files": ["work_order_update.json", "dma_metrics_normalize.csv"],
        "expected": "WO-8831 merged by wo_id (assignee_role preserved), closure recorded in audit, linked case "
                    "resolved, GUL-014 normalised observation ingested and the ranking refreshed.",
    },
    "holdout": {
        "title": "Holdout injection self-test",
        "folder": None, "files": ["samples/holdout_injection.csv"],
        "expected": "BRD-005 night flow +67% (leak onset, consumption/inflow carried forward and flagged estimated); "
                    "UTT-011 negative control stays normal. See /api/v1/validation.",
    },
    "invalid": {
        "title": "Invalid ingest rejection test",
        "folder": None, "files": ["samples/invalid_ingest.csv"],
        "expected": "All 6 rows rejected and logged: negative value, bad timestamp, unknown DMA, unknown flag, "
                    "non-numeric value, missing dma_id.",
    },
}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clock_iso() -> str:
    from ..intelligence.common import compute_clock
    return iso(compute_clock())


def load_baseline(reset: bool = True) -> dict:
    if reset:
        db.reset_data()
        db.set_state("epoch", int(db.get_state("epoch", 0) or 0) + 1)
    samples = config.DATA_PACK_DIR / "samples"
    batches = []
    order = [
        ("dma_master", "dma_master.csv"), ("landmark_gazetteer", "landmark_gazetteer.csv"),
        ("critical_sites", "critical_sites.csv"), ("crews", "crews.csv"), ("dma_metrics", "dma_metrics.csv"),
        ("citizen_reports", "citizen_reports.csv"), ("work_orders", "work_orders.csv"),
        ("pressure_events", "pressure_events.csv"),
    ]
    for entity, fname in order:
        path = samples / fname
        if path.exists():
            batches.append(ingest_csv_file(entity, path, origin="original").to_dict())
        else:
            log_event("ingest.missing_file", level="WARNING", file=fname)
    boundaries = {}
    geo = samples / "dma_boundaries.geojson"
    if geo.exists():
        boundaries = load_boundaries(geo)
    generated_boundaries = generate_missing_boundaries()
    sensors = derive_sensor_status_from_events()
    history = generate_history().to_dict()
    db.set_state("applied_scenarios", [])
    db.set_state("global_ingest_status", "ok")
    summary = {
        "epoch": db.get_state("epoch", 1),
        "batches": [{k: b[k] for k in ("batch_id", "entity", "source", "rows_total", "accepted", "rejected",
                                       "duplicates", "status")} for b in batches],
        "boundaries": boundaries, "generated_boundaries": generated_boundaries,
        "sensors_derived": sensors,
        "generated_history": {k: history[k] for k in ("batch_id", "source", "accepted", "rejected")},
    }
    cases.audit("system", "baseline", "baseline_loaded", actor="system", actor_role="system",
                note=f"Baseline loaded from Data_Pack/samples (epoch {summary['epoch']}); "
                     f"{history['accepted']} generated history rows labelled origin=generated",
                details=summary, data_clock=_clock_iso())
    log_event("scenario.baseline_loaded", epoch=summary["epoch"], generated_rows=history["accepted"])
    return summary


def _scenario_path(sid: str, fname: str):
    info = SCENARIOS[sid]
    if info["folder"] is None:
        return config.DATA_PACK_DIR / fname
    return config.DATA_PACK_DIR / "scenarios" / info["folder"] / fname


def apply_feed_status(path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    batch_id = new_batch_id()
    errors = schema_errors("pressure_feed_status", data, "pressure_feed_status.schema.json")
    if errors:
        record_rejection(batch_id, "pressure_feed_status", path.name, 1, errors, {"file": path.name})
        db.execute("INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
                   " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                   (batch_id, "pressure_feed_status", path.name, "scenario", _now(), _now(), 1, 0, 1, 0, 0,
                    "rejected"))
        return {"batch_id": batch_id, "status": "rejected", "errors": errors}
    known = {r["dma_id"] for r in db.query("SELECT dma_id FROM dma_master")}
    accepted = rejected = duplicates = 0
    sensors_applied = []
    for i, s in enumerate(data.get("sensors", []), start=1):
        last = parse_ts(s.get("last_live_at"))
        if s.get("dma_id") not in known or last is None:
            rejected += 1
            record_rejection(batch_id, "pressure_feed_status.sensors", path.name, i,
                             ["unknown dma_id or invalid last_live_at"], s)
            continue
        db.execute(
            "INSERT OR REPLACE INTO sensor_status(sensor_id, dma_id, feed_status, last_live_at, source, updated_at)"
            " VALUES(?,?,?,?,?,?)",
            (s["sensor_id"], s["dma_id"], s["feed_status"], iso(last), f"scenario:{path.name}", _now()),
        )
        accepted += 1
        sensors_applied.append({"sensor_id": s["sensor_id"], "dma_id": s["dma_id"], "feed_status": s["feed_status"],
                                "last_live_at": iso(last)})
    overlays_applied = []
    for i, ov in enumerate(data.get("dma_metric_overlay", []), start=1):
        ts = parse_ts(ov.get("ts"))
        if ov.get("dma_id") not in known or ts is None:
            rejected += 1
            record_rejection(batch_id, "pressure_feed_status.dma_metric_overlay", path.name, i,
                             ["unknown dma_id or invalid ts"], ov)
            continue
        exists = db.query_one("SELECT id FROM metric_flag_overlays WHERE dma_id=? AND applies_at=? AND source=?",
                              (ov["dma_id"], iso(ts), path.name))
        if exists:
            duplicates += 1
            continue
        db.execute("INSERT INTO metric_flag_overlays(dma_id, applies_at, flags, source, batch_id, created_at)"
                   " VALUES(?,?,?,?,?,?)",
                   (ov["dma_id"], iso(ts), json.dumps(ov["data_quality_flags"]), path.name, batch_id, _now()))
        accepted += 1
        overlays_applied.append({"dma_id": ov["dma_id"], "applies_at": iso(ts), "flags": ov["data_quality_flags"]})
    db.set_state("global_ingest_status", data.get("global_ingest_status", "ok"))
    status = "ok" if not rejected else ("partial" if accepted else "rejected")
    total = len(data.get("sensors", [])) + len(data.get("dma_metric_overlay", []))
    db.execute("INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
               " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
               (batch_id, "pressure_feed_status", path.name, "scenario", _now(), _now(), total, accepted, rejected,
                duplicates, 0, status))
    log_event("ingest.feed_status", batch_id=batch_id, global_status=data.get("global_ingest_status"),
              sensors=sensors_applied, overlays=overlays_applied)
    return {"batch_id": batch_id, "status": status, "global_ingest_status": data.get("global_ingest_status"),
            "sensors": sensors_applied, "overlays": overlays_applied, "duplicates": duplicates}


def apply_work_order_update(path) -> dict:
    upd = json.loads(path.read_text(encoding="utf-8"))
    batch_id = new_batch_id()
    errors = schema_errors("work_order_update", upd, "work_order_update.schema.json")
    wo = db.query_one("SELECT * FROM work_orders WHERE wo_id=?", (upd.get("wo_id"),)) if not errors else None
    if not errors and wo is None:
        errors = [f"wo_id '{upd.get('wo_id')}' not found – update cannot be merged"]
    if not errors and upd.get("closed_at") and parse_ts(upd["closed_at"]) is None:
        errors = ["closed_at: invalid timestamp"]
    if errors:
        record_rejection(batch_id, "work_order_update", path.name, 1, errors, {"wo_id": upd.get("wo_id")})
        db.execute("INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
                   " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                   (batch_id, "work_order_update", path.name, "scenario", _now(), _now(), 1, 0, 1, 0, 0, "rejected"))
        return {"batch_id": batch_id, "status": "rejected", "errors": errors}
    changes = {}
    for key in ("status", "closed_at", "resolution_code", "notes"):
        if key in upd:
            new_val = iso(parse_ts(upd[key])) if key == "closed_at" and upd[key] else upd[key]
            if new_val != wo.get(key):
                changes[key] = {"from": wo.get(key), "to": new_val}
    duplicate = not changes
    if changes:
        sets = ", ".join(f"{k}=?" for k in changes)
        db.execute(f"UPDATE work_orders SET {sets}, updated_at=? WHERE wo_id=?",
                   [c["to"] for c in changes.values()] + [_now(), wo["wo_id"]])
    merged = db.query_one("SELECT * FROM work_orders WHERE wo_id=?", (wo["wo_id"],))
    clock_iso = _clock_iso()
    resolved_cases = []
    if changes:
        cases.audit("work_order", wo["wo_id"], "wo_update_merged", actor="wo-sync", actor_role=wo.get("assignee_role"),
                    from_status=wo.get("status"), to_status=merged.get("status"), note=merged.get("notes"),
                    details={"changes": changes,
                             "preserved": {"assignee_role": wo.get("assignee_role"), "dma_id": wo.get("dma_id"),
                                           "type": wo.get("type"), "opened_at": wo.get("opened_at"),
                                           "priority_hint": wo.get("priority_hint")},
                             "closed_at": merged.get("closed_at"), "resolution_code": merged.get("resolution_code"),
                             "source": path.name}, data_clock=clock_iso)
        if merged.get("status") == "closed":
            resolved_cases = cases.resolve_via_work_order(merged, clock_iso)
    db.execute("INSERT INTO ingest_batches(batch_id, entity, source, origin, started_at, finished_at, rows_total,"
               " accepted, rejected, duplicates, warnings, status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
               (batch_id, "work_order_update", path.name, "scenario", _now(), _now(), 1,
                0 if duplicate else 1, 0, 1 if duplicate else 0, 0, "ok"))
    return {"batch_id": batch_id, "status": "ok", "wo_id": wo["wo_id"], "changes": changes,
            "preserved_assignee_role": merged.get("assignee_role"), "resolved_cases": resolved_cases,
            "duplicate": duplicate}


def apply_holdout() -> dict:
    path = config.DATA_PACK_DIR / "samples" / "holdout_injection.csv"
    out_rows = []
    for r in read_csv_path(path):
        prev = db.query_one("SELECT * FROM dma_metrics WHERE dma_id=? AND ts < ? ORDER BY ts DESC LIMIT 1",
                            (r.get("dma_id"), r.get("ts")))
        out_rows.append({
            "dma_id": r.get("dma_id"), "ts": r.get("ts"),
            "metered_consumption_kl": prev["metered_consumption_kl"] if prev else "",
            "night_flow_kl_h": r.get("night_flow_kl_h"),
            "inflow_kl": prev["inflow_kl"] if prev else "",
            "data_quality_flags": "estimated",
            "ground_truth_tag": r.get("ground_truth_tag"),
        })
    res = ingest_rows("dma_metrics", out_rows,
                      source="holdout_injection.csv (consumption/inflow carried forward; flagged estimated)",
                      origin="holdout")
    return res.to_dict()


def apply_scenario(sid: str) -> dict:
    sid = sid.strip()
    key = sid.upper() if sid.upper() in ("A", "B", "C", "D", "E") else sid.lower()
    if key not in SCENARIOS:
        raise KeyError(sid)
    origin = f"scenario:{key}"
    results: dict = {"scenario": key, "title": SCENARIOS[key]["title"], "expected": SCENARIOS[key]["expected"],
                     "steps": []}
    if key in ("A", "D"):
        res = ingest_csv_file("dma_metrics", _scenario_path(key, "dma_metrics_overlay.csv"), origin=origin)
        results["steps"].append(res.to_dict())
    elif key == "B":
        results["steps"].append(ingest_csv_file("citizen_reports", _scenario_path("B", "citizen_reports_burst.csv"),
                                                origin=origin).to_dict())
        results["steps"].append(ingest_csv_file("dma_metrics", _scenario_path("B", "dma_metrics_overlay.csv"),
                                                origin=origin).to_dict())
    elif key == "C":
        results["steps"].append(apply_feed_status(_scenario_path("C", "pressure_feed_status.json")))
    elif key == "E":
        results["steps"].append(apply_work_order_update(_scenario_path("E", "work_order_update.json")))
        results["steps"].append(ingest_csv_file("dma_metrics", _scenario_path("E", "dma_metrics_normalize.csv"),
                                                origin=origin).to_dict())
    elif key == "holdout":
        results["steps"].append(apply_holdout())
    elif key == "invalid":
        results["steps"].append(ingest_csv_file("dma_metrics", config.DATA_PACK_DIR / "samples" / "invalid_ingest.csv",
                                                origin="test:invalid").to_dict())
    applied = db.get_state("applied_scenarios", []) or []
    if key not in applied:
        applied.append(key)
    db.set_state("applied_scenarios", applied)
    db.set_state("last_scenario", {"id": key, "at": _now()})
    SCENARIOS_APPLIED.labels(key).inc()
    cases.audit("system", f"scenario-{key}", "scenario_applied", actor="operator:replay", actor_role="system",
                note=f"Scenario {key} replayed – {SCENARIOS[key]['title']}",
                details={"steps": [{k: s.get(k) for k in ("batch_id", "entity", "accepted", "rejected", "duplicates",
                                                         "status") if k in s} for s in results["steps"]]},
                data_clock=_clock_iso())
    log_event("scenario.applied", scenario=key)
    return results


def list_scenarios() -> list[dict]:
    applied = db.get_state("applied_scenarios", []) or []
    return [{"id": sid, **{k: v for k, v in info.items() if k != "folder"}, "applied": sid in applied}
            for sid, info in SCENARIOS.items()]
