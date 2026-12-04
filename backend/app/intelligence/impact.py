"""Impact ranker – multi-criteria impact & urgency score (not a likelihood).

impact  = 0.40 x critical-site exposure   (hospital 1.0, clinic 0.8, school 0.6; distance-weighted)
        + 0.30 x population exposure      (population_est / max population)
        + 0.30 x NRW volume               (estimated excess loss mid-point / 100 kL/day)
urgency = SLA pressure of open work orders (<=24 h: 1.0, <=48 h: 0.7, <=96 h: 0.4, otherwise 0.2)
"""
from __future__ import annotations

from .common import clamp, evidence, haversine_m

ROLE = "impact"
SITE_WEIGHT = {"hospital": 1.0, "clinic": 0.8, "school": 0.6, "other": 0.4}
OPEN_WO = {"open", "assigned", "in_progress", "escalated"}


def _proximity(dist_m: float) -> float:
    if dist_m <= 400:
        return 1.0
    if dist_m <= 1000:
        return 0.7
    return 0.4


def _sla_urgency(hours) -> float:
    if hours is None:
        return 0.0
    if hours <= 24:
        return 1.0
    if hours <= 48:
        return 0.7
    if hours <= 96:
        return 0.4
    return 0.2


def analyze(snap, temporal: dict, reports: dict | None) -> dict[str, dict]:
    max_pop = max([d.get("population_est") or 0 for d in snap.dmas.values()] + [1])
    out = {}
    for dma_id, dma in snap.dmas.items():
        point = None
        point_src = "DMA centroid"
        if reports and reports.get("by_dma", {}).get(dma_id, {}).get("centroid"):
            point = reports["by_dma"][dma_id]["centroid"]
            point_src = "report cluster centroid"
        elif dma.get("centroid_lat") is not None:
            point = [dma["centroid_lat"], dma["centroid_lon"]]
        sites, prod = [], 1.0
        for s in snap.sites:
            if s["dma_id"] != dma_id:
                continue
            dist = haversine_m(point[0], point[1], s["lat"], s["lon"]) if point else 9999.0
            weight = SITE_WEIGHT.get(s.get("site_type") or "other", 0.4)
            prox = _proximity(dist)
            prod *= 1 - weight * prox
            sites.append({"site_id": s["site_id"], "name": s["name"], "site_type": s["site_type"],
                          "distance_m": round(dist), "weight": weight, "proximity": prox,
                          "lat": s["lat"], "lon": s["lon"]})
        sites.sort(key=lambda x: x["distance_m"])
        site_score = clamp(1 - prod)
        pop_f = clamp((dma.get("population_est") or 0) / max_pop)
        t = temporal.get(dma_id) if temporal else None
        nrw_mid = (t or {}).get("nrw_mid_kl_day") or 0.0
        nrw_f = clamp(nrw_mid / 100.0)
        impact = clamp(0.4 * site_score + 0.3 * pop_f + 0.3 * nrw_f)

        open_wos = [w for w in snap.work_orders if w["dma_id"] == dma_id and (w.get("status") or "") in OPEN_WO]
        sla_vals = [w.get("sla_hours_remaining") for w in open_wos if w.get("sla_hours_remaining") is not None]
        min_sla = min(sla_vals) if sla_vals else None
        urgency = _sla_urgency(min_sla)
        ev = []
        for s in sites[:2]:
            ev.append(evidence(ROLE, "critical_site",
                               f"{s['site_type'].title()} '{s['name']}' within {s['distance_m']} m of the {point_src}",
                               f"critical_sites/{s['site_id']}", s["distance_m"]))
        ev.append(evidence(ROLE, "population", f"Population served ≈ {dma.get('population_est') or 'n/a'}",
                           "dma_master", dma.get("population_est")))
        if min_sla is not None:
            ev.append(evidence(ROLE, "sla", f"Tightest open work-order SLA: {min_sla:.0f} h remaining",
                               "work_orders", min_sla))
        out[dma_id] = {
            "dma_id": dma_id, "role": ROLE, "status": "ok", "impact_score": round(impact, 4),
            "site_score": round(site_score, 4), "population_factor": round(pop_f, 4),
            "nrw_factor": round(nrw_f, 4), "urgency": round(urgency, 4), "min_sla_hours": min_sla,
            "critical_sites": sites, "evidence_point": point, "evidence_point_source": point_src,
            "evidence": ev,
        }
    return out
