"""Crew-constrained allocation + fallback ranker.

Allocation (decision support only – never dispatches):
  maximise  sum(priority x crew-type compatibility x zone bonus)
  subject to each crew's remaining capacity (max_jobs_per_shift - active jobs) and status=available,
  solved exactly with the Hungarian algorithm over capacity "slots" (scipy), greedy fallback.
Excavation/repair crews are never suggested before verification.

Fallback ranker: used when the fusion layer fails. Transparent rules on raw signals; every item
is marked review_required and confidence is fixed low.
"""
from __future__ import annotations

from .common import hours_between, iso, parse_ts

LANE_CREW_COMPAT = {
    "investigate": {"acoustic_survey": 1.0, "pressure_survey": 0.5},
    "multi_cause": {"acoustic_survey": 1.0, "pressure_survey": 0.5},
    "degraded": {"acoustic_survey": 1.0, "pressure_survey": 0.8},
    "verify_reports": {"pressure_survey": 1.0, "acoustic_survey": 0.7},
    "artifact": {"meter_audit": 1.0},
}
ACTIVE_CASE_STATUSES = {"assigned", "acknowledged", "investigating"}


def crew_capacity(crews: list[dict], cases: list[dict], clock) -> list[dict]:
    out = []
    for c in crews:
        active = [k["case_id"] for k in cases
                  if k.get("assigned_crew") == c["crew_id"] and k.get("status") in ACTIVE_CASE_STATUSES]
        max_jobs = int(c.get("max_jobs_per_shift") or 1)
        start, end = parse_ts(c.get("shift_start")), parse_ts(c.get("shift_end"))
        in_shift = bool(start and end and start <= clock <= end)
        available = c.get("status") == "available"
        remaining = max(0, max_jobs - len(active)) if available else 0
        notes = []
        if available and not in_shift:
            notes.append("Roster says 'available' but the data clock is outside the shift window – confirm with supervisor")
        if not available:
            notes.append(f"Status '{c.get('status')}' – not dispatchable")
        if available and remaining == 0:
            notes.append("At capacity for this shift")
        out.append({
            "crew_id": c["crew_id"], "crew_name": c.get("crew_name"), "crew_type": c.get("crew_type"),
            "assignee_role": c.get("assignee_role"), "shift": c.get("shift"),
            "shift_start": c.get("shift_start"), "shift_end": c.get("shift_end"), "status": c.get("status"),
            "base_zone_code": c.get("base_zone_code"), "max_jobs_per_shift": max_jobs,
            "active_jobs": active, "remaining_capacity": remaining, "in_shift": in_shift,
            "dispatchable": available and remaining > 0, "notes": notes, "suggested_jobs": [],
        })
    return out


def allocate(queue: list[dict], crews: list[dict], cases: list[dict]) -> dict:
    active_case_dmas = {k["dma_id"]: k for k in cases if k.get("status") in ACTIVE_CASE_STATUSES}
    jobs = []
    for q in queue:
        if q["lane"] not in LANE_CREW_COMPAT:
            continue
        assigned = active_case_dmas.get(q["dma_id"])
        if assigned:
            q["allocation_note"] = f"Already assigned to {assigned.get('assigned_crew')} ({assigned.get('status')})"
            continue
        jobs.append(q)
    slots = []
    for crew in crews:
        slots.extend([crew] * crew["remaining_capacity"])
    pairs: list[tuple[int, int]] = []
    if jobs and slots:
        values = []
        for q in jobs:
            row = []
            for crew in slots:
                compat = LANE_CREW_COMPAT[q["lane"]].get(crew["crew_type"], 0.0)
                zone_bonus = 1.1 if crew.get("base_zone_code") and crew["base_zone_code"] == q.get("zone_code") else 1.0
                row.append(q["priority_score"] * compat * zone_bonus)
            values.append(row)
        try:
            import numpy as np
            from scipy.optimize import linear_sum_assignment
            rows_idx, cols_idx = linear_sum_assignment(np.asarray(values), maximize=True)
            pairs = [(int(r), int(c)) for r, c in zip(rows_idx, cols_idx) if values[r][c] > 0]
            method = "hungarian"
        except Exception:  # pragma: no cover - scipy missing
            used = set()
            method = "greedy"
            for r in sorted(range(len(jobs)), key=lambda i: -jobs[i]["priority_score"]):
                best = max((c for c in range(len(slots)) if c not in used), key=lambda c: values[r][c], default=None)
                if best is not None and values[r][best] > 0:
                    used.add(best)
                    pairs.append((r, best))
    else:
        method = "none"
    matched = set()
    for r, c in pairs:
        q, crew = jobs[r], slots[c]
        compat = LANE_CREW_COMPAT[q["lane"]].get(crew["crew_type"], 0.0)
        q["suggested_crew"] = {
            "crew_id": crew["crew_id"], "crew_name": crew["crew_name"], "crew_type": crew["crew_type"],
            "compatibility": compat, "zone_match": crew.get("base_zone_code") == q.get("zone_code"),
            "in_shift": crew["in_shift"],
        }
        note = "Suggestion only – operator confirms dispatch"
        if q["review_required"]:
            note = "Suggestion only – human review required before dispatch (no auto-dispatch)"
        q["allocation_note"] = note
        crew["suggested_jobs"].append(q["dma_id"])
        matched.add(r)
    for idx, q in enumerate(jobs):
        if idx in matched:
            continue
        wanted = ", ".join(sorted(LANE_CREW_COMPAT[q["lane"]]))
        q["allocation_note"] = (f"No compatible crew capacity at the data clock (needs {wanted}); "
                                "holds in queue for the next shift or a manual reassignment")
    return {"method": method, "jobs": len(jobs), "slots": len(slots), "matched": len(pairs)}


def fallback_rank(snap, T: dict | None, R: dict | None, I: dict | None, reason: str) -> list[dict]:
    """Transparent rule ranker used when fusion is unavailable."""
    clock_iso = iso(snap.clock)
    queue = []
    for dma_id, dma in snap.dmas.items():
        rows = snap.metrics.get(dma_id, [])
        nf_uplift = 0.0
        if len(rows) >= 8:
            base = sorted(float(r["night_flow_kl_h"]) for r in rows[:-1][-28:])
            med = base[len(base) // 2]
            if med:
                nf_uplift = (float(rows[-1]["night_flow_kl_h"]) - med) / med
        reports_24h = sum(1 for rp in snap.reports
                          if (rp.get("dma_id_hint") == dma_id) and 0 <= hours_between(snap.clock, rp["dt"]) <= 24)
        has_site = any(s["dma_id"] == dma_id for s in snap.sites)
        score = 100 * (0.5 * min(1.0, max(0.0, nf_uplift) / 0.2) + 0.3 * min(1.0, reports_24h / 5) + 0.2 * has_site)
        lane = "investigate" if nf_uplift >= 0.1 else ("verify_reports" if reports_24h >= 3 else "monitor")
        queue.append({
            "dma_id": dma_id, "dma_name": dma.get("name"), "zone_code": dma.get("zone_code"), "rank": None,
            "priority_score": round(score, 1), "priority_base": round(score, 1), "lane": lane,
            "lane_label": f"Backup ranking – {lane.replace('_', ' ')}", "lane_multiplier": 1.0, "is_action": lane != "monitor",
            "headline": f"Backup ranking (main ranking is off): night flow {nf_uplift * 100:+.0f}%, "
                        f"{reports_24h} complaint(s) with an area hint in 24 h",
            "pattern": "unknown", "pattern_label": "Fallback rules", "risk_score": None,
            "physical_loss_probability": None, "service_disruption": None, "log_odds": None,
            "confidence": 0.3, "confidence_band": "Low", "review_required": True,
            "review_reasons": [f"Fusion unavailable: {reason}", "Fallback ranker – manual review"],
            "role_signals": {}, "waterfall": [],
            "factors": [
                {"key": "night_flow_uplift", "label": "Night-flow uplift vs median", "weight": 0.5,
                 "value": round(nf_uplift, 4), "contribution": round(50 * min(1.0, max(0.0, nf_uplift) / 0.2), 2)},
                {"key": "reports_24h", "label": "Reports with DMA hint (24 h)", "weight": 0.3,
                 "value": reports_24h, "contribution": round(30 * min(1.0, reports_24h / 5), 2)},
                {"key": "critical_site", "label": "Critical site in DMA", "weight": 0.2,
                 "value": int(has_site), "contribution": 20.0 * has_site},
            ],
            "policies": [{"id": "P11", "name": "FALLBACK_RANKER", "detail": reason,
                          "effect": "all items review_required; confidence fixed at 0.30", "kind": "degradation"}],
            "conflicts": [], "evidence": [], "caveats": ["Fusion layer unavailable – simplified fallback ranking"],
            "recommended_action": "Manual review by coordinator (fallback mode)", "action_crew_types": [],
            "alternatives": [], "human_decisions": ["All decisions manual while fusion is unavailable"],
            "nrw_band_kl_day": None, "critical_sites": [], "impact_score": None, "feed_status": "unknown",
            "degraded": True, "frozen_at": None, "last_observation_ts": iso(rows[-1]["dt"]) if rows else None,
            "report_summary": None, "data_clock": clock_iso, "policy_version": "fallback-rules-1.0.0",
            "suggested_crew": None, "allocation_note": None, "case_id": None, "case_status": None,
        })
    queue.sort(key=lambda q: (-q["priority_score"], q["dma_id"]))
    for rank, item in enumerate(queue, start=1):
        item["rank"] = rank
    return queue
