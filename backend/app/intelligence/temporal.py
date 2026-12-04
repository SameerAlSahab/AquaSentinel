"""ROLE 1 – Temporal / NRW anomaly intelligence.

Per DMA, against the DMA's OWN trailing 28-day baseline (never absolute levels):
  * robust baseline  : median + MAD-sigma of night flow, consumption, inflow, apparent loss
                       (only rows flagged 'ok'; billing/stale/estimated rows excluded)
  * deviation        : % change and robust z-score per signal
  * CUSUM            : one-sided drift detector on night flow (k=0.5, h=5) -> onset date
  * signature rules  : billing artifact / demand surge / physical loss / combined
  * learned model    : RandomForest pattern classifier (model.py) -> probabilities
  * NRW band         : excess loss (inflow - metered vs baseline) and night-flow excess x NDF
Outputs a physical-loss score, a reliability (data-quality) score, evidence and caveats.
"""
from __future__ import annotations

from datetime import timedelta

import numpy as np

from .common import clamp, evidence, hours_between, iso
from .model import FEATURES, ModelUnavailable, model

ROLE = "temporal"
WINDOW_DAYS = 28
MIN_BASELINE_ROWS = 7
NDF_HOURS = 20.0          # night-day factor: hours/day equivalent of night leak flow
TIMELINE_ROWS = 14
SERIES_ROWS = 40
LEAK_PATTERNS = {"physical_leak", "leak_and_surge"}

PATTERN_LABEL = {
    "physical_leak": "Suspected physical loss (night-flow / loss uplift)",
    "leak_and_surge": "Demand surge + suspected physical loss",
    "billing_artifact": "Billing-cycle artifact (not physical loss)",
    "demand_surge": "Demand surge – loss stable",
    "watch": "Unusual drift – watch",
    "normal": "Within baseline",
    "insufficient": "Insufficient baseline",
}

FLAG_RELIABILITY = {"stale": 0.55, "estimated": 0.75, "interpolated": 0.8}


def _robust(values: list[float], rel_floor: float, abs_floor: float) -> tuple[float, float]:
    arr = np.asarray(values, dtype=float)
    med = float(np.median(arr))
    mad = float(np.median(np.abs(arr - med)))
    sigma = max(1.4826 * mad, rel_floor * abs(med), abs_floor, 1e-6)
    return med, sigma


def baseline_for(rows: list[dict], idx: int) -> dict | None:
    cur = rows[idx]
    start = cur["dt"] - timedelta(days=WINDOW_DAYS)
    window = [
        r for r in rows[:idx]
        if r["daily"] and r["dt"] >= start and r["dt"].date() != cur["dt"].date()
        and set(r["flags"]) <= {"ok"} and r["night_flow_kl_h"] is not None
        and r["metered_consumption_kl"] is not None
    ]
    if len(window) < MIN_BASELINE_ROWS:
        return None
    nf = [float(r["night_flow_kl_h"]) for r in window]
    cons = [float(r["metered_consumption_kl"]) for r in window]
    with_inflow = [r for r in window if r["inflow_kl"] is not None]
    nf_med, nf_sig = _robust(nf, 0.01, 0.05)
    c_med, c_sig = _robust(cons, 0.005, 1.0)
    base = {
        "n_rows": len(window),
        "n_original": sum(1 for r in window if r["origin"] != "generated"),
        "from": iso(window[0]["dt"]), "to": iso(window[-1]["dt"]),
        "nf_med": nf_med, "nf_sig": nf_sig, "c_med": c_med, "c_sig": c_sig,
        "i_med": None, "i_sig": None, "l_med": None, "l_sig": None,
    }
    if len(with_inflow) >= MIN_BASELINE_ROWS:
        inflow = [float(r["inflow_kl"]) for r in with_inflow]
        loss = [float(r["inflow_kl"]) - float(r["metered_consumption_kl"]) for r in with_inflow]
        base["i_med"], base["i_sig"] = _robust(inflow, 0.005, 1.0)
        base["l_med"], base["l_sig"] = _robust(loss, 0.05, 1.0)
    return base


def features_for(row: dict, base: dict, flags: list[str]) -> dict:
    nf = float(row["night_flow_kl_h"])
    cons = float(row["metered_consumption_kl"])
    inflow = row["inflow_kl"]
    f = {
        "nf_pct": (nf - base["nf_med"]) / base["nf_med"] if base["nf_med"] else 0.0,
        "nf_z": (nf - base["nf_med"]) / base["nf_sig"],
        "cons_pct": (cons - base["c_med"]) / base["c_med"] if base["c_med"] else 0.0,
        "cons_z": (cons - base["c_med"]) / base["c_sig"],
        "inflow_pct": 0.0, "inflow_z": 0.0, "loss_share": 0.0, "loss_z": 0.0,
        "billing_flag": 1.0 if "billing_batch" in flags else 0.0,
        "inflow_missing": inflow is None or base["i_med"] is None,
    }
    if not f["inflow_missing"]:
        inflow = float(inflow)
        loss = inflow - cons
        f["inflow_pct"] = (inflow - base["i_med"]) / base["i_med"]
        f["inflow_z"] = (inflow - base["i_med"]) / base["i_sig"]
        f["loss_share"] = (loss - base["l_med"]) / base["i_med"]
        f["loss_z"] = (loss - base["l_med"]) / base["l_sig"]
    return f


def feature_vector(f: dict) -> list[float]:
    return [float(f[name]) for name in FEATURES]


def rule_assess(f: dict) -> dict:
    billing = f["billing_flag"] >= 1 or (
        f["cons_z"] > 4 and abs(f["inflow_z"]) < 2.5 and f["loss_share"] < -0.05 and not f["inflow_missing"]
    )
    surge = (not billing) and f["cons_pct"] > 0.04 and f["cons_z"] > 3 \
        and f["inflow_pct"] > 0.03 and f["inflow_z"] > 3
    leak_nf = f["nf_pct"] >= 0.08 and f["nf_z"] >= 3
    leak_loss = (not billing) and f["loss_share"] >= 0.03 and f["loss_z"] >= 3
    leak = leak_nf or leak_loss
    e_nf = clamp((f["nf_pct"] - 0.03) / 0.15)
    e_loss = 0.0 if billing else clamp((f["loss_share"] - 0.01) / 0.06)
    loss_z_ok = f["loss_z"] if not billing else 0.0
    if f["nf_z"] >= 3 or loss_z_ok >= 3:
        gate = 1.0
    elif f["nf_z"] >= 2 or loss_z_ok >= 2:
        gate = 0.5
    else:
        gate = 0.2
    physical = clamp(0.6 * e_nf + 0.4 * e_loss) * gate

    if billing:
        primary = "billing_artifact"
    elif leak and surge:
        primary = "leak_and_surge"
    elif leak:
        primary = "physical_leak"
    elif surge:
        primary = "demand_surge"
    elif f["nf_z"] >= 2 or (loss_z_ok >= 2 and f["loss_share"] >= 0.01):
        primary = "watch"
    else:
        primary = "normal"
    patterns = [primary]
    if billing and leak_nf:
        patterns.append("physical_leak")
    return {"primary": primary, "patterns": patterns, "rule_physical": round(physical, 4),
            "billing": billing, "surge": surge, "leak_nf": leak_nf, "leak_loss": leak_loss}


def cusum(rows: list[dict], idx: int, base: dict, k: float = 0.5, h: float = 5.0, lookback: int = 14) -> dict:
    seq = [r for r in rows[max(0, idx - lookback + 1): idx + 1] if r["daily"] or r is rows[idx]]
    stat, run_start, path = 0.0, None, []
    for r in seq:
        z = (float(r["night_flow_kl_h"]) - base["nf_med"]) / base["nf_sig"]
        new_stat = max(0.0, stat + z - k)
        if stat == 0.0 and new_stat > 0.0:
            run_start = r["dt"]
        if new_stat == 0.0:
            run_start = None
        stat = new_stat
        path.append({"ts": iso(r["dt"]), "s": round(stat, 2)})
    alarm = stat > h
    return {"stat": round(stat, 2), "alarm": alarm, "onset": iso(run_start) if alarm and run_start else None,
            "k": k, "h": h, "path": path}


def _effective_flags(row: dict, overlays: list[dict], clock) -> tuple[list[str], list[dict]]:
    flags = list(row["flags"])
    applied = []
    for ov in overlays:
        if row["dt"] <= ov["dt"] <= clock:
            applied.append({"applies_at": iso(ov["dt"]), "flags": ov["flags"], "source": ov.get("source")})
            for fl in ov["flags"]:
                if fl not in flags:
                    flags.append(fl)
    if len(flags) > 1 and "ok" in flags:
        flags.remove("ok")
    return flags, applied


def _fmt_pct(x: float) -> str:
    return f"{x * 100:+.1f}%"


def analyze_dma(dma_id: str, rows: list[dict], overlays: list[dict], clock, use_model: bool) -> dict:
    result = {
        "dma_id": dma_id, "role": ROLE, "status": "ok", "pattern": "insufficient",
        "pattern_label": PATTERN_LABEL["insufficient"], "patterns": [], "physical_score": 0.0,
        "rule_physical": 0.0, "model_probs": None, "model_used": False, "model_agrees": None,
        "reliability": 0.3, "degraded": False, "caveats": [], "evidence": [], "current": None,
        "baseline": None, "features": None, "cusum": None, "nrw_band_kl_day": None,
        "nrw_mid_kl_day": 0.0, "series": [], "timeline": [],
    }
    if not rows:
        result["status"] = "no_data"
        result["caveats"].append("No metric observations for this DMA")
        return result

    idx = len(rows) - 1
    cur = rows[idx]
    eff_flags, applied_overlays = _effective_flags(cur, overlays, clock)
    base = baseline_for(rows, idx)
    loss_now = (float(cur["inflow_kl"]) - float(cur["metered_consumption_kl"])) if cur["inflow_kl"] is not None else None
    result["current"] = {
        "ts": iso(cur["dt"]), "origin": cur["origin"], "flags": cur["flags"], "effective_flags": eff_flags,
        "overlays": applied_overlays, "night_flow_kl_h": cur["night_flow_kl_h"],
        "metered_consumption_kl": cur["metered_consumption_kl"], "inflow_kl": cur["inflow_kl"],
        "apparent_loss_kl": round(loss_now, 1) if loss_now is not None else None,
        "age_hours": round(hours_between(clock, cur["dt"]), 1),
    }
    if base is None:
        result["status"] = "insufficient_baseline"
        result["caveats"].append(f"Fewer than {MIN_BASELINE_ROWS} clean baseline days")
        return result

    feats = features_for(cur, base, eff_flags)
    rules = rule_assess(feats)
    physical = rules["rule_physical"]
    reliability = 1.0
    caveats: list[str] = []
    ev: list[dict] = []

    # ---- learned classifier --------------------------------------------------
    probs = None
    if use_model:
        try:
            probs = model.predict_proba([feature_vector(feats)])[0]
        except ModelUnavailable:
            probs = None
    if probs is not None:
        p_leak = probs["physical_leak"] + probs["leak_and_surge"]
        model_primary = max(probs, key=probs.get)
        if rules["billing"]:
            p_leak = min(p_leak, probs["physical_leak"] + probs["leak_and_surge"]) * (1.0 if rules["leak_nf"] else 0.3)
        physical = 0.5 * rules["rule_physical"] + 0.5 * p_leak
        rule_leak = rules["primary"] in LEAK_PATTERNS
        agrees = rule_leak == (p_leak >= 0.5)
        result["model_probs"] = probs
        result["model_used"] = True
        result["model_agrees"] = agrees
        result["model_primary"] = model_primary
        if not agrees:
            reliability *= 0.85
            caveats.append(f"Rule signature and ML classifier disagree (model: {model_primary}, "
                           f"rules: {rules['primary']}) – confidence lowered")
    else:
        reliability *= 0.9
        caveats.append("ML pattern classifier unavailable – rule-based fallback in use")

    # ---- CUSUM drift ---------------------------------------------------------
    cs = cusum(rows, idx, base)
    if cs["alarm"] and feats["nf_z"] >= 1.0:
        physical = clamp(physical + 0.1)
    elif cs["alarm"] and feats["nf_z"] < 1.0:
        cs["recovering"] = True
    result["cusum"] = cs

    # ---- reliability (data quality) -----------------------------------------
    for flag, mult in FLAG_RELIABILITY.items():
        if flag in eff_flags:
            reliability *= mult
    if any(fl in eff_flags for fl in ("stale", "estimated", "interpolated")):
        result["degraded"] = True
        src = "scenario overlay" if applied_overlays else "row flags"
        caveats.append(f"Latest observation flagged {'|'.join(eff_flags)} ({src}); last known values retained "
                       f"from {iso(cur['dt'])}")
    n_orig = base["n_original"]
    reliability *= 0.92 if n_orig >= 3 else 0.88 if n_orig == 2 else 0.82 if n_orig == 1 else 0.75
    if n_orig <= 1:
        caveats.append(f"Baseline is mostly generated history ({base['n_rows'] - n_orig} of {base['n_rows']} "
                       f"days generated, anchored on the observed day) – treat deviations with care")
    age_h = hours_between(clock, cur["dt"])
    if age_h > 48:
        reliability *= 0.8
        caveats.append(f"Latest metric is {age_h:.0f} h old")
    if feats["inflow_missing"]:
        reliability *= 0.85
        caveats.append("Inflow missing – apparent loss not computable")

    # ---- evidence -------------------------------------------------------------
    src = f"dma_metrics {iso(cur['dt'])} ({cur['origin']})"
    ev.append(evidence(ROLE, "night_flow",
                       f"Night flow {float(cur['night_flow_kl_h']):.1f} kL/h vs {base['n_rows']}-day median "
                       f"{base['nf_med']:.1f} ({_fmt_pct(feats['nf_pct'])}, robust z {feats['nf_z']:.1f})",
                       src, round(feats["nf_pct"], 4)))
    if not feats["inflow_missing"]:
        ev.append(evidence(ROLE, "apparent_loss",
                           f"Apparent loss {loss_now:.1f} kL/day (inflow {float(cur['inflow_kl']):.1f} − metered "
                           f"{float(cur['metered_consumption_kl']):.1f}) vs baseline {base['l_med']:.1f} "
                           f"(z {feats['loss_z']:.1f})", src, round(loss_now, 1)))
    ev.append(evidence(ROLE, "consumption",
                       f"Metered consumption {_fmt_pct(feats['cons_pct'])} vs baseline (z {feats['cons_z']:.1f}); "
                       f"inflow {_fmt_pct(feats['inflow_pct'])}", src, round(feats["cons_pct"], 4)))
    if rules["billing"]:
        ev.append(evidence(ROLE, "billing_signature",
                           "Billing signature: metered consumption jumped while inflow stayed flat, so apparent "
                           "loss went negative – data artifact, not physical loss", src))
    if rules["surge"]:
        ev.append(evidence(ROLE, "demand_surge",
                           f"Demand surge: consumption {_fmt_pct(feats['cons_pct'])} and inflow "
                           f"{_fmt_pct(feats['inflow_pct'])} rose together", src))
    if cs["alarm"]:
        ev.append(evidence(ROLE, "cusum", f"CUSUM drift alarm on night flow (S={cs['stat']}, h={cs['h']}) since "
                                          f"{cs['onset'] or 'n/a'}", "CUSUM over last 14 days", cs["stat"]))
    if probs is not None:
        top = sorted(probs.items(), key=lambda kv: -kv[1])[:2]
        ev.append(evidence(ROLE, "ml_classifier", "ML classifier: " + ", ".join(f"{k} {v:.0%}" for k, v in top),
                           f"{model.version}"))

    # ---- NRW band -------------------------------------------------------------
    band = None
    mid = 0.0
    if rules["primary"] in LEAK_PATTERNS or physical >= 0.3 or rules["leak_nf"]:
        est_nf = max(0.0, (float(cur["night_flow_kl_h"]) - base["nf_med"]) * NDF_HOURS)
        ests = [est_nf]
        if not rules["billing"] and not feats["inflow_missing"]:
            ests.append(max(0.0, loss_now - base["l_med"]))
        lo, hi = min(ests), max(ests)
        band = [round(lo), round(hi)]
        mid = (lo + hi) / 2.0
        ev.append(evidence(ROLE, "nrw_band",
                           f"Estimated excess loss {band[0]}–{band[1]} kL/day (loss balance vs night-flow x "
                           f"NDF {NDF_HOURS:.0f} h)", "derived", band))

    # ---- timeline (rule-based, each row against its own trailing baseline) -----
    timeline = []
    for j in range(max(0, idx - TIMELINE_ROWS + 1), idx + 1):
        b_j = baseline_for(rows, j)
        if b_j is None:
            continue
        flags_j = eff_flags if j == idx else rows[j]["flags"]
        r_j = rule_assess(features_for(rows[j], b_j, flags_j))
        timeline.append({"ts": iso(rows[j]["dt"]), "pattern": r_j["primary"], "physical": r_j["rule_physical"]})

    series = []
    for r in rows[-SERIES_ROWS:]:
        loss = (float(r["inflow_kl"]) - float(r["metered_consumption_kl"])) if r["inflow_kl"] is not None else None
        series.append({
            "ts": iso(r["dt"]), "night_flow": r["night_flow_kl_h"], "consumption": r["metered_consumption_kl"],
            "inflow": r["inflow_kl"], "loss": round(loss, 1) if loss is not None else None,
            "origin": r["origin"], "flags": r["flags"],
        })

    result.update({
        "pattern": rules["primary"],
        "pattern_label": PATTERN_LABEL[rules["primary"]],
        "patterns": rules["patterns"],
        "rule_physical": rules["rule_physical"],
        "physical_score": round(clamp(physical), 4),
        "reliability": round(clamp(reliability), 4),
        "caveats": caveats,
        "evidence": ev,
        "baseline": {
            "window_days": WINDOW_DAYS, "n_rows": base["n_rows"], "n_original": n_orig,
            "n_generated": base["n_rows"] - n_orig, "from": base["from"], "to": base["to"],
            "nf_median": round(base["nf_med"], 2), "nf_sigma": round(base["nf_sig"], 3),
            "nf_band": [round(base["nf_med"] - 2 * base["nf_sig"], 2), round(base["nf_med"] + 2 * base["nf_sig"], 2)],
            "consumption_median": round(base["c_med"], 1),
            "inflow_median": round(base["i_med"], 1) if base["i_med"] is not None else None,
            "loss_median": round(base["l_med"], 1) if base["l_med"] is not None else None,
            "loss_sigma": round(base["l_sig"], 2) if base["l_sig"] is not None else None,
        },
        "features": {k: (round(v, 4) if isinstance(v, float) else v) for k, v in feats.items()},
        "nrw_band_kl_day": band,
        "nrw_mid_kl_day": round(mid, 1),
        "timeline": timeline,
        "series": series,
        "rules": {k: rules[k] for k in ("billing", "surge", "leak_nf", "leak_loss")},
    })
    return result


def analyze(snap, use_model: bool = True) -> dict[str, dict]:
    out = {}
    for dma_id in snap.dmas:
        out[dma_id] = analyze_dma(dma_id, snap.metrics.get(dma_id, []), snap.overlays.get(dma_id, []),
                                  snap.clock, use_model)
    return out


def classify_history(rows: list[dict], use_model: bool = True) -> list[dict]:
    """Per-row classification against each row's own trailing baseline (validation only)."""
    out = []
    for idx in range(len(rows)):
        base = baseline_for(rows, idx)
        if base is None:
            continue
        feats = features_for(rows[idx], base, rows[idx]["flags"])
        rules = rule_assess(feats)
        item = {"ts": iso(rows[idx]["dt"]), "rule_pattern": rules["primary"], "model_pattern": None}
        if use_model and model.available:
            probs = model.predict_proba([feature_vector(feats)])[0]
            item["model_pattern"] = max(probs, key=probs.get)
            item["model_probs"] = probs
        out.append(item)
    return out
