"""FUSION + PRIORITY POLICY LAYER (dedicated, versioned).

1. Evidence fusion (log-odds). Each role contributes
       c_role = beta_role x (0.5 + 0.5 x reliability_role) x (score_role - tau_role)
   to a prior of 5 %. Asymmetries that encode domain knowledge:
     * absence of citizen reports is NOT evidence of no leak  -> c_reports >= 0
     * a non-live pressure feed cannot argue against a leak  -> c_hydraulic >= 0 unless live
     * a billing-artifact signature cannot raise loss belief  -> c_temporal <= 0
   -> physical-loss probability p_phys.
2. Conflict / data-quality policies (P1..P13, listed below) choose a decision lane, cap or
   multiply confidence and raise review_required.
3. Confidence = (0.4 + 0.6 x decisiveness) x data quality x role coverage x penalties (capped).
4. Priority (0-100) = weighted multi-criteria score with explicit, inspectable factors.
Language is deliberately cautious: "suspected loss", "needs verification", "unusual pattern".
"""
from __future__ import annotations

from .. import config
from .common import clamp, logit, sigmoid

PRIOR_P = 0.05
BETA = {"temporal": 6.0, "hydraulic": 3.0, "reports": 1.5}
TAU = {"temporal": 0.15, "hydraulic": 0.20, "reports": 0.20}
W_REL = {"temporal": 0.5, "hydraulic": 0.3, "reports": 0.2}
ROLES = ("temporal", "hydraulic", "reports")

FACTOR_WEIGHTS = {
    "physical_loss_likelihood": 0.40,
    "service_disruption": 0.15,
    "impact": 0.25,
    "urgency": 0.10,
    "nrw_volume": 0.10,
}
FACTOR_LABELS = {
    "physical_loss_likelihood": "Physical-loss likelihood (fused)",
    "service_disruption": "Service disruption (reports / pressure)",
    "impact": "Impact (critical sites, population, NRW)",
    "urgency": "Urgency (work-order SLA)",
    "nrw_volume": "Estimated excess NRW volume",
}
LANE_MULTIPLIER = {"artifact": 0.6, "watch": 0.85, "monitor": 0.7}
LANE_LABEL = {
    "investigate": "Investigate – suspected loss",
    "multi_cause": "Multi-cause – investigate loss component",
    "degraded": "Degraded data – verify first",
    "verify_reports": "Verification-first",
    "artifact": "Data artifact – desk review",
    "watch": "Watch",
    "monitor": "Monitor",
}
ACTION_LANES = {"investigate", "multi_cause", "degraded", "verify_reports", "artifact"}
LEAK_PATTERNS = {"physical_leak", "leak_and_surge"}

ACTIONS = {
    "investigate": ("Dispatch acoustic leak survey to verify the suspected loss before any excavation",
                    ["acoustic_survey"]),
    "multi_cause": ("Acoustic survey for the suspected loss component; treat the consumption rise as a demand "
                    "surge (no loss action on demand)", ["acoustic_survey"]),
    "degraded": ("Verify data first: confirm/restore the pressure feed and run an acoustic verification; do not "
                 "excavate on current evidence", ["acoustic_survey", "pressure_survey"]),
    "verify_reports": ("Verification-first: call back reporters and take a field pressure reading at {landmark}; "
                       "check the supply schedule; no repair dispatch yet", ["pressure_survey", "acoustic_survey"]),
    "artifact": ("NRW analyst: review the billing batch / meter data; no field dispatch for physical loss",
                 ["meter_audit"]),
    "watch": ("Watch: re-check at the next data cycle; no dispatch", []),
    "monitor": ("Monitor – no action required", []),
}

HUMAN_DECISIONS = {
    "investigate": ["Confirm crew dispatch (system never auto-dispatches)",
                    "Decide whether to excavate only after the acoustic survey locates a leak"],
    "multi_cause": ["Confirm crew dispatch", "Decide whether demand management (supply schedule) is also needed"],
    "degraded": ["Decide whether to trust last-known readings or wait for the feed",
                 "Approve verification dispatch despite degraded data"],
    "verify_reports": ["Validate reports by call-back / field reading",
                       "Decide whether a supply interruption notice is needed"],
    "artifact": ["Confirm the billing batch with the billing/CIS team", "Close as data artifact or escalate"],
    "watch": ["Decide whether to re-check earlier than the next data cycle"],
    "monitor": [],
}


def _policy(pid: str, name: str, detail: str, effect: str, kind: str = "policy") -> dict:
    return {"id": pid, "name": name, "detail": detail, "effect": effect, "kind": kind}


def _alternatives(lane: str, item: dict, T: dict | None, R: dict | None) -> list[dict]:
    nf_pct = ((T or {}).get("features") or {}).get("nf_pct", 0.0) or 0.0
    alts = {
        "investigate": [
            {"action": "Send excavation/repair crew now",
             "why_not": "Leak position not verified – acoustic survey must locate it first"},
            {"action": "Wait for the next data cycle",
             "why_not": f"Night flow already {nf_pct * 100:+.0f}% vs baseline; delay extends loss"},
        ],
        "multi_cause": [
            {"action": "Treat as demand surge only", "why_not": "Loss balance and night flow also rose"},
            {"action": "Excavate immediately", "why_not": "Loss component not yet located"},
        ],
        "degraded": [
            {"action": "Rank normally on current values", "why_not": "Pressure / metric feed stale – would overstate certainty"},
            {"action": "Drop the item until data returns", "why_not": "Last-known evidence still points to possible loss"},
        ],
        "verify_reports": [
            {"action": "Acoustic leak survey / repair dispatch",
             "why_not": "DMA metrics flat (night flow and loss within baseline) – no physical-loss signature"},
            {"action": "Ignore the reports",
             "why_not": f"{(R or {}).get('raw_24h', 0)} reports indicate real service impact that needs verification"},
        ],
        "artifact": [
            {"action": "Field leak survey", "why_not": "Inflow unchanged; negative apparent loss is the billing signature"},
        ],
        "watch": [{"action": "Dispatch now", "why_not": "Deviation below action thresholds"}],
        "monitor": [],
    }
    return alts.get(lane, [])


def _headline(lane: str, pattern: str, T, R, degraded: bool) -> str:
    parts = []
    if pattern == "leak_and_surge":
        parts.append("Demand surge + suspected loss")
    elif pattern == "physical_leak":
        rules = (T or {}).get("rules") or {}
        parts.append("Night-flow uplift" if rules.get("leak_nf") else "Loss-balance uplift")
    elif pattern == "billing_artifact":
        parts.append("Billing-cycle artifact")
    elif pattern == "demand_surge":
        parts.append("Demand surge (loss stable)")
    elif pattern == "watch":
        parts.append("Unusual drift")
    if R and R.get("incidents_48h"):
        if lane == "verify_reports" and pattern in ("normal", "watch", "unknown", "insufficient"):
            parts = ["Report-driven suspicion – SCADA flat"]
        parts.append("report flood (deduplicated)" if R.get("flood") else "report cluster")
    if degraded:
        parts.append("degraded data feed")
    return " + ".join(parts) if parts else "No significant signal"


def fuse_dma(dma: dict, T: dict | None, H: dict | None, R: dict | None, I: dict | None,
             roles_up: dict[str, bool], model_ok: bool, clock_iso: str, recent_repairs: list[dict]) -> dict:
    avail, s, rel = [], {}, {}
    if roles_up.get("temporal") and T is not None:
        avail.append("temporal")
        s["temporal"] = T["physical_score"] if T.get("status") == "ok" else 0.0
        rel["temporal"] = T["reliability"]
    if roles_up.get("hydraulic") and H is not None:
        avail.append("hydraulic")
        s["hydraulic"] = H["hydraulic_score"]
        rel["hydraulic"] = H["reliability"]
    if roles_up.get("reports") and R is not None:
        avail.append("reports")
        s["reports"] = R["report_score"]
        rel["reports"] = R["reliability"]

    pattern = T.get("pattern", "unknown") if "temporal" in avail else "unknown"
    feed_live = bool(H and H["feed"]["status"] == "live")

    # ---- 1. log-odds evidence fusion -------------------------------------------
    lg = logit(PRIOR_P)
    waterfall = [{"label": f"Prior (base rate {PRIOR_P:.0%})", "role": "prior", "value": round(lg, 3)}]
    contrib = {}
    for role in avail:
        c = BETA[role] * (0.5 + 0.5 * rel[role]) * (s[role] - TAU[role])
        note = ""
        if role == "temporal" and pattern == "billing_artifact":
            c, note = min(c, 0.0), "billing artifact cannot raise loss belief"
        if role == "reports":
            c, note = max(c, 0.0), "absence of reports is not evidence of no leak"
        if role == "hydraulic" and not feed_live and c < 0:
            c, note = 0.0, "non-live feed cannot argue against loss"
        contrib[role] = c
        lg += c
        waterfall.append({"label": f"{role.title()} role (score {s[role]:.2f}, reliability {rel[role]:.2f})",
                          "role": role, "value": round(c, 3), "note": note})
    p_phys = sigmoid(lg)
    waterfall.append({"label": "Fused physical-loss probability", "role": "result", "value": round(p_phys, 4)})

    sd_r = s.get("reports", 0.0) * (0.5 + 0.5 * rel.get("reports", 0.0))
    sd_h = (H["pressure_strength"] * (0.5 + 0.5 * rel["hydraulic"])) if "hydraulic" in avail else 0.0
    service = clamp(max(sd_r, sd_h))

    # ---- 2. policies -------------------------------------------------------------
    policies, review_reasons, lanes = [], [], set()
    conf_mult, cap = 1.0, 1.0
    role_conf = {r: round(rel[r], 3) for r in avail}
    missing = [r for r in ROLES if r not in avail]
    if missing:
        policies.append(_policy("P8", "ROLE_UNAVAILABLE",
                                f"{', '.join(missing)} role(s) unavailable – fused remaining roles "
                                f"({', '.join(avail) or 'none'}); gap surfaced to operator",
                                "confidence capped at 0.60; review required", "degradation"))
        cap = min(cap, 0.6)
        review_reasons.append(f"Role(s) unavailable: {', '.join(missing)}")
    if not model_ok:
        policies.append(_policy("P9", "MODEL_FALLBACK", "ML pattern classifier unavailable – rule-based fallback",
                                "confidence capped at 0.65; review required", "degradation"))
        cap = min(cap, 0.65)
        review_reasons.append("Model fallback in use")
    if pattern == "billing_artifact":
        policies.append(_policy("P4", "BILLING_ARTIFACT",
                                "Metered consumption jumped while inflow stayed flat (apparent loss negative) – "
                                "billing-cycle artifact, not physical loss",
                                "loss contribution clamped ≤ 0; desk-review lane; no field dispatch", "conflict"))
        lanes.add("artifact")

    reports_strong = "reports" in avail and s["reports"] >= 0.45
    scada_flat = s.get("temporal", 0.0) < 0.3 and s.get("hydraulic", 0.0) < 0.35
    scada_reliable = ("temporal" in avail and rel["temporal"] >= 0.6) or ("hydraulic" in avail and feed_live)
    if reports_strong and scada_flat and scada_reliable and pattern != "billing_artifact":
        flood_txt = ""
        if R and R.get("flood"):
            flood_txt = (f" Report flood: {R['raw_6h']} reports in 6 h collapse to {R['unique_incidents_24h']} "
                         f"incident(s) ({R['dup_ratio']:.0%} duplicates).")
        policies.append(_policy("P1", "REPORTS_WITHOUT_SCADA",
                                "Citizen reports spike while DMA metrics and pressure stay flat." + flood_txt,
                                "verification-first lane; hydraulic confidence ×0.7; overall confidence ×0.7; "
                                "review required", "conflict"))
        conf_mult *= 0.7
        if "hydraulic" in role_conf:
            role_conf["hydraulic"] = round(role_conf["hydraulic"] * 0.7, 3)
        lanes.add("verify_reports")
        review_reasons.append("Reports conflict with flat SCADA – verify before acting")

    degraded = bool((T and T.get("degraded")) or (H and H.get("degraded")))
    if degraded:
        bits = []
        if H and H.get("degraded"):
            bits.append(f"pressure feed {H['feed']['status']} (last live {H['feed']['last_live_at'] or 'unknown'}, "
                        f"{H['feed']['staleness_min']} min)")
        if T and T.get("degraded"):
            eff = ((T.get("current") or {}).get("effective_flags")) or []
            bits.append(f"latest metric flagged {'|'.join(eff)} (values retained from {T['current']['ts']})")
        policies.append(_policy("P7", "DEGRADED_DATA", "; ".join(bits),
                                "per-DMA degraded mode; confidence capped at 0.55; evidence frozen at last live "
                                "reading; review required", "degradation"))
        cap = min(cap, 0.55)
        review_reasons.append("Stale / offline / estimated data")
        if p_phys >= 0.5 and pattern != "billing_artifact":
            lanes.add("degraded")
    if pattern == "leak_and_surge":
        policies.append(_policy("P6", "MULTI_CAUSE",
                                "Consumption and inflow rose together (demand surge) AND night flow / loss balance "
                                "rose (suspected physical loss)", "multi-cause narrative; NRW from loss balance only"))
        lanes.add("multi_cause")
    if pattern == "demand_surge":
        policies.append(_policy("P5", "DEMAND_ONLY", "Consumption and inflow rose together with night flow flat",
                                "demand-driven – not treated as loss"))
    if s.get("temporal", 0.0) >= 0.6 and "hydraulic" in avail and feed_live and H["pressure_strength"] < 0.1:
        policies.append(_policy("P3", "TEMPORAL_VS_HYDRAULIC",
                                "Strong night-flow signal but live pressure feed shows no event",
                                "confidence ×0.9; acoustic verification recommended", "conflict"))
        conf_mult *= 0.9
    if s.get("temporal", 0.0) >= 0.6 and (R is None or R.get("raw_24h", 0) == 0):
        policies.append(_policy("P2", "SCADA_WITHOUT_REPORTS",
                                "No citizen reports – night-time losses often go unreported",
                                "no penalty (absence of reports is uninformative)", "info"))
    repair = next((w for w in recent_repairs if w["dma_id"] == dma["dma_id"]), None)
    post_repair = bool(repair and s.get("temporal", 0.0) < 0.3)
    if post_repair:
        policies.append(_policy("P12", "POST_REPAIR",
                                f"{repair['wo_id']} closed {repair.get('closed_at')} ({repair.get('resolution_code')}); "
                                "metrics normalising", "post-repair monitoring lane", "info"))

    if "artifact" in lanes:
        lane = "artifact"
    elif "degraded" in lanes:
        lane = "degraded"
    elif "verify_reports" in lanes:
        lane = "verify_reports"
    elif "multi_cause" in lanes and p_phys >= 0.5:
        lane = "multi_cause"
    elif p_phys >= 0.5:
        lane = "investigate"
    elif post_repair:
        lane = "watch"
    elif service >= 0.45:
        lane = "verify_reports"
        policies.append(_policy("P13", "SERVICE_DISRUPTION",
                                "Service-disruption signal without a physical-loss signature",
                                "verification-first lane; review required"))
        review_reasons.append("Service disruption without loss signature")
    elif p_phys >= 0.25 or pattern == "watch":
        lane = "watch"
    else:
        lane = "monitor"

    # ---- 3. confidence -----------------------------------------------------------
    decisive = min(1.0, abs(lg) / 3.0)
    weight_sum = sum(W_REL[r] for r in avail)
    data_quality = (sum(W_REL[r] * rel[r] for r in avail) / weight_sum) if weight_sum else 0.0
    coverage = {3: 1.0, 2: 0.85, 1: 0.65}.get(len(avail), 0.0)
    confidence = clamp((0.4 + 0.6 * decisive) * data_quality * coverage * conf_mult)
    confidence = min(confidence, cap)
    band = "High" if confidence >= 0.75 else "Medium" if confidence >= 0.5 else "Low"
    impact_score = (I or {}).get("impact_score", 0.0)
    if impact_score >= 0.6 and confidence < 0.75 and lane in ACTION_LANES:
        policies.append(_policy("P10", "HIGH_IMPACT_LOW_CONFIDENCE",
                                f"Impact {impact_score:.2f} with confidence {confidence:.2f}",
                                "human sign-off required before dispatch", "review"))
        review_reasons.append("High impact with less than high confidence")
    if confidence < 0.6 and "Confidence below 0.60" not in review_reasons:
        review_reasons.append("Confidence below 0.60")
    review_required = bool(review_reasons)

    # ---- 4. priority ---------------------------------------------------------------
    nrw_mid = (T or {}).get("nrw_mid_kl_day") or 0.0
    values = {
        "physical_loss_likelihood": p_phys,
        "service_disruption": service,
        "impact": impact_score,
        "urgency": (I or {}).get("urgency", 0.0),
        "nrw_volume": clamp(nrw_mid / 80.0),
    }
    factors, base = [], 0.0
    for key, weight in FACTOR_WEIGHTS.items():
        contribution = 100.0 * weight * values[key]
        base += contribution
        factors.append({"key": key, "label": FACTOR_LABELS[key], "weight": weight,
                        "value": round(values[key], 4), "contribution": round(contribution, 2)})
    multiplier = LANE_MULTIPLIER.get(lane, 1.0)
    priority = round(base * multiplier, 1)

    landmark = (R or {}).get("top_landmark") or dma.get("name") or dma["dma_id"]
    action_text, crew_types = ACTIONS[lane]
    action_text = action_text.format(landmark=landmark)
    if post_repair and lane == "watch":
        action_text = "Post-repair monitoring: confirm night flow returns to baseline over the next cycles"

    ev = []
    for src in (T, H, R, I):
        if src:
            ev.extend(src.get("evidence", [])[:5])
    caveats = []
    for src in (T, H, R):
        if src:
            caveats.extend(src.get("caveats", []))
    for r in missing:
        caveats.append(f"{r.title()} role unavailable – its evidence is missing from this ranking")
    conflicts = [p for p in policies if p["kind"] == "conflict"]
    role_signals = {}
    for r in ROLES:
        role_signals[r] = {
            "available": r in avail, "score": round(s.get(r, 0.0), 4),
            "reliability": round(rel.get(r, 0.0), 4), "confidence": role_conf.get(r),
            "contribution": round(contrib.get(r, 0.0), 3),
        }

    return {
        "dma_id": dma["dma_id"], "dma_name": dma.get("name"), "zone_code": dma.get("zone_code"),
        "rank": None, "priority_score": priority, "priority_base": round(base, 1),
        "lane": lane, "lane_label": LANE_LABEL[lane], "lane_multiplier": multiplier,
        "is_action": lane in ACTION_LANES,
        "headline": _headline(lane, pattern, T, R, degraded),
        "pattern": pattern, "pattern_label": (T or {}).get("pattern_label", "Temporal role unavailable"),
        "risk_score": round(max(p_phys, 0.75 * service), 4),
        "physical_loss_probability": round(p_phys, 4), "service_disruption": round(service, 4),
        "log_odds": round(lg, 3),
        "confidence": round(confidence, 4), "confidence_band": band,
        "review_required": review_required, "review_reasons": review_reasons,
        "role_signals": role_signals, "waterfall": waterfall, "factors": factors,
        "policies": policies, "conflicts": conflicts, "evidence": ev, "caveats": caveats,
        "recommended_action": action_text, "action_crew_types": crew_types,
        "alternatives": _alternatives(lane, {}, T, R), "human_decisions": HUMAN_DECISIONS.get(lane, []),
        "nrw_band_kl_day": (T or {}).get("nrw_band_kl_day"),
        "critical_sites": ((I or {}).get("critical_sites") or [])[:3],
        "impact_score": round(impact_score, 4),
        "feed_status": (H or {}).get("feed", {}).get("status") if H else "unknown",
        "degraded": degraded, "frozen_at": (H or {}).get("frozen_at"),
        "last_observation_ts": ((T or {}).get("current") or {}).get("ts"),
        "report_summary": {k: (R or {}).get(k) for k in ("raw_6h", "raw_24h", "unique_incidents_24h", "dup_ratio",
                                                         "flood", "top_landmark")} if R else None,
        "data_clock": clock_iso, "policy_version": config.POLICY_VERSION,
        "suggested_crew": None, "allocation_note": None, "case_id": None, "case_status": None,
    }


def fuse_all(snap, T: dict | None, H: dict | None, R: dict | None, I: dict | None,
             roles_up: dict[str, bool], model_ok: bool) -> list[dict]:
    from .common import hours_between, iso, parse_ts
    clock_iso = iso(snap.clock)
    recent_repairs = []
    for w in snap.work_orders:
        closed = parse_ts(w.get("closed_at"))
        if (w.get("status") == "closed" and closed and "repair" in (w.get("resolution_code") or "")
                and 0 <= hours_between(snap.clock, closed) <= 72):
            recent_repairs.append(w)
    queue = []
    by_dma_reports = (R or {}).get("by_dma", {}) if R else {}
    for dma_id, dma in snap.dmas.items():
        queue.append(fuse_dma(
            dma,
            (T or {}).get(dma_id) if T is not None else None,
            (H or {}).get(dma_id) if H is not None else None,
            by_dma_reports.get(dma_id) if R is not None else None,
            (I or {}).get(dma_id) if I is not None else None,
            roles_up, model_ok, clock_iso, recent_repairs,
        ))
    queue.sort(key=lambda q: (-q["priority_score"], -q["confidence"], q["dma_id"]))
    for rank, item in enumerate(queue, start=1):
        item["rank"] = rank
    return queue
