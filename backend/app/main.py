"""FastAPI application: REST API (/api/v1), health/metrics endpoints and the operator UI (static)."""
from __future__ import annotations

import mimetypes
import secrets
import time
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Body, Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles

from . import config, faults
from .db import DBUnavailable, db, loads
from .engine import engine
from .ingest import scenarios
from .ingest.loaders import INGESTIBLE, ingest_rows, read_csv_bytes
from .intelligence.common import parse_ts
from .intelligence.model import model
from .intelligence.validation import run_validation
from .logging_setup import log_event, recent_events, setup_logging
from .metrics import latency_summary, observe_request, render_prometheus
from .services import cases

# Some Windows registries map .js to text/plain, which browsers refuse for ES modules.
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")


# --------------------------------------------------------------------------- lifecycle
@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    db.connect()
    log_event("app.starting", version=config.API_VERSION, db=str(config.DB_PATH))
    try:
        model.train()
    except Exception as exc:  # the platform keeps running on rule fallback
        log_event("model.train_failed", level="ERROR", error=str(exc))
    if config.RESET_ON_START or (config.AUTO_LOAD_BASELINE and db.is_empty()):
        scenarios.load_baseline(reset=True)
    engine.run("startup")
    log_event("app.ready")
    yield
    log_event("app.stopping")


app = FastAPI(title=f"{config.APP_NAME} API", version=config.API_VERSION, lifespan=lifespan,
              description="Water Loss & Leak Prioritization Command Platform – NeuraHack 2026")


@app.middleware("http")
async def observe(request: Request, call_next):
    start = time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        route = request.scope.get("route")
        path = getattr(route, "path", None) or ""
        label = path if path.startswith(("/api", "/health", "/ready", "/metrics")) else "ui"
        observe_request(request.method, label, status, time.perf_counter() - start)


@app.exception_handler(DBUnavailable)
async def db_unavailable_handler(request: Request, exc: DBUnavailable):
    log_event("api.db_unavailable", level="WARNING", path=request.url.path)
    return JSONResponse(status_code=503, content={
        "error": "database unavailable", "detail": str(exc), "degraded": True,
        "hint": "Read endpoints serve the cached snapshot; writes are disabled until the database recovers."})


def require_admin(x_admin_token: str | None = Header(default=None)) -> None:
    if config.ADMIN_TOKEN and not (x_admin_token and secrets.compare_digest(x_admin_token, config.ADMIN_TOKEN)):
        raise HTTPException(status_code=401, detail="X-Admin-Token header required for this action")


def snap() -> dict:
    return engine.get()


def _strip_queue_item(item: dict) -> dict:
    return item


# --------------------------------------------------------------------------- health
@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": config.APP_NAME, "version": config.API_VERSION}


@app.get("/ready")
def ready() -> JSONResponse:
    checks: dict[str, Any] = {}
    ok = True
    try:
        db.ping()
        checks["database"] = "ok"
    except DBUnavailable as exc:
        checks["database"] = f"unavailable: {exc}"
        ok = False
    s = engine.snapshot
    checks["snapshot"] = "ok" if s else "missing"
    checks["snapshot_stale"] = engine.snapshot_stale
    checks["model"] = "ok" if model.available and not faults.is_on("model_down") else "fallback"
    roles = (s or {}).get("roles", {})
    checks["roles"] = {k: v.get("status") for k, v in roles.items()}
    if not s:
        ok = False
    return JSONResponse(status_code=200 if ok else 503, content={"ready": ok, "checks": checks})


@app.get("/metrics")
def prometheus_metrics() -> Response:
    body, ctype = render_prometheus()
    return Response(content=body, media_type=ctype)


# --------------------------------------------------------------------------- meta / overview
@app.get("/api/v1/meta")
def meta() -> dict:
    s = snap()
    return {
        "app": config.APP_NAME, "versions": s.get("versions"), "data_clock": s.get("data_clock"),
        "data_clock_local": s.get("data_clock_local"), "mode": s.get("mode"),
        "global_ingest_status": s.get("global_ingest_status"), "applied_scenarios": s.get("applied_scenarios"),
        "faults": faults.get_faults(), "snapshot_stale": engine.snapshot_stale, "last_error": engine.last_error,
        "generated_at": s.get("generated_at"), "run_id": s.get("run_id"), "degraded_dmas": s.get("degraded_dmas"),
        "admin_token_required": bool(config.ADMIN_TOKEN), "roles": s.get("roles"),
        "summary": s.get("summary"),
    }


@app.get("/api/v1/overview")
def overview() -> dict:
    s = snap()
    queue = s.get("queue", [])
    reports = s.get("reports") or {}
    stats = reports.get("stats") or {}
    try:
        case_rows = cases.list_cases()
        case_counts: dict[str, int] = {}
        for c in case_rows:
            case_counts[c["status"]] = case_counts.get(c["status"], 0) + 1
        rejections = (db.query_one("SELECT COUNT(*) AS n FROM ingest_rejections") or {}).get("n", 0)
        db_ok = True
    except DBUnavailable:
        case_counts, rejections, db_ok = {}, None, False
    excess = sum(((s.get("temporal") or {}).get(q["dma_id"], {}) or {}).get("nrw_mid_kl_day") or 0
                 for q in queue if q["lane"] in ("investigate", "multi_cause", "degraded"))
    by_dma = (reports.get("by_dma") or {})
    alerts = []
    for q in queue:
        for p in q.get("policies", []):
            if p["kind"] in ("conflict", "degradation", "review"):
                alerts.append({"dma_id": q["dma_id"], "rank": q["rank"], "policy": p["id"], "name": p["name"],
                               "detail": p["detail"], "kind": p["kind"]})
    top = queue[0] if queue else None
    return {
        "data_clock": s.get("data_clock"), "data_clock_local": s.get("data_clock_local"), "mode": s.get("mode"),
        "global_ingest_status": s.get("global_ingest_status"), "snapshot_stale": engine.snapshot_stale,
        "db_ok": db_ok,
        "kpis": {
            "active_items": s.get("summary", {}).get("active_items"),
            "review_required": s.get("summary", {}).get("review_required"),
            "degraded_dmas": len(s.get("degraded_dmas", [])),
            "open_cases": sum(v for k, v in case_counts.items() if k in cases.ACTIVE),
            "crews_dispatchable": sum(1 for c in s.get("crews", []) if c.get("dispatchable")),
            "crew_slots_free": sum(c.get("remaining_capacity", 0) for c in s.get("crews", [])),
            "est_excess_nrw_kl_day": round(excess, 1),
            "reports_24h_raw": sum(v.get("raw_24h", 0) for v in by_dma.values()),
            "reports_24h_unique": sum(v.get("unique_incidents_24h", 0) for v in by_dma.values()),
            "ingest_rejections": rejections,
            "language_label_mismatches": stats.get("language_label_mismatches"),
        },
        "case_counts": case_counts,
        "top_queue": queue[:5],
        "risk_by_dma": [{"dma_id": q["dma_id"], "dma_name": q["dma_name"], "rank": q["rank"],
                         "priority_score": q["priority_score"], "physical_loss_probability": q.get("physical_loss_probability"),
                         "service_disruption": q.get("service_disruption"), "impact_score": q.get("impact_score"),
                         "confidence": q["confidence"], "lane": q["lane"], "degraded": q.get("degraded"),
                         "review_required": q["review_required"]} for q in queue],
        "alerts": alerts[:20],
        "top_alert": {"dma_id": top["dma_id"], "card_en": top["explanation"]["card_en"],
                      "alert_bn": top["explanation"]["alert_bn"]} if top and top.get("explanation") else None,
        "roles": s.get("roles"), "summary": s.get("summary"),
    }


# --------------------------------------------------------------------------- queue / fusion
@app.get("/api/v1/queue")
def get_queue(lane: str | None = None, active_only: bool = False, min_priority: float = 0.0) -> dict:
    s = snap()
    items = s.get("queue", [])
    if lane:
        items = [q for q in items if q["lane"] == lane]
    if active_only:
        items = [q for q in items if q.get("is_action")]
    items = [q for q in items if q["priority_score"] >= min_priority]
    return {"run_id": s.get("run_id"), "data_clock": s.get("data_clock"), "mode": s.get("mode"),
            "policy_version": (s.get("versions") or {}).get("policy"),
            "model_version": (s.get("versions") or {}).get("model"),
            "snapshot_stale": engine.snapshot_stale, "count": len(items), "items": items}


@app.post("/api/v1/fusion/run")
def run_fusion() -> dict:
    s = engine.run("api")
    return {"run_id": s["run_id"], "mode": s["mode"], "duration_ms": s["duration_ms"], "data_clock": s["data_clock"],
            "summary": s["summary"], "snapshot_stale": engine.snapshot_stale,
            "top": [{"rank": q["rank"], "dma_id": q["dma_id"], "priority_score": q["priority_score"],
                     "lane": q["lane"], "confidence": q["confidence"], "review_required": q["review_required"]}
                    for q in s["queue"][:5]]}


@app.get("/api/v1/fusion/runs")
def fusion_runs() -> dict:
    return engine.status()


@app.get("/api/v1/explain/{dma_id}")
def explain(dma_id: str) -> dict:
    s = snap()
    item = next((q for q in s.get("queue", []) if q["dma_id"] == dma_id), None)
    if not item:
        raise HTTPException(404, f"{dma_id} not in queue")
    return {
        "dma_id": dma_id, "rank": item["rank"], "item": item, "explanation": item.get("explanation"),
        "temporal": _without_series((s.get("temporal") or {}).get(dma_id)),
        "hydraulic": (s.get("hydraulic") or {}).get(dma_id),
        "reports": ((s.get("reports") or {}).get("by_dma") or {}).get(dma_id),
        "impact": (s.get("impact") or {}).get(dma_id),
        "policy_version": (s.get("versions") or {}).get("policy"), "data_clock": s.get("data_clock"),
    }


def _without_series(t: dict | None) -> dict | None:
    if not t:
        return t
    return {k: v for k, v in t.items() if k != "series"}


# --------------------------------------------------------------------------- DMAs / map
@app.get("/api/v1/dmas")
def list_dmas() -> dict:
    s = snap()
    qmap = {q["dma_id"]: q for q in s.get("queue", [])}
    out = []
    for dma_id, d in (s.get("dmas") or {}).items():
        q = qmap.get(dma_id, {})
        t = (s.get("temporal") or {}).get(dma_id) or {}
        h = (s.get("hydraulic") or {}).get(dma_id) or {}
        r = ((s.get("reports") or {}).get("by_dma") or {}).get(dma_id) or {}
        out.append({
            **d, "rank": q.get("rank"), "priority_score": q.get("priority_score"), "lane": q.get("lane"),
            "lane_label": q.get("lane_label"), "headline": q.get("headline"), "confidence": q.get("confidence"),
            "confidence_band": q.get("confidence_band"), "review_required": q.get("review_required"),
            "degraded": q.get("degraded"), "pattern": t.get("pattern"), "pattern_label": t.get("pattern_label"),
            "physical_score": t.get("physical_score"), "temporal_reliability": t.get("reliability"),
            "current": t.get("current"), "baseline": t.get("baseline"), "features": t.get("features"),
            "hydraulic_score": h.get("hydraulic_score"), "feed": h.get("feed"),
            "report_score": r.get("report_score"), "reports_24h": r.get("raw_24h"),
            "case_id": q.get("case_id"), "case_status": q.get("case_status"),
        })
    out.sort(key=lambda x: x.get("rank") or 99)
    return {"data_clock": s.get("data_clock"), "items": out}


@app.get("/api/v1/dmas/{dma_id}")
def dma_detail(dma_id: str) -> dict:
    s = snap()
    dmas = s.get("dmas") or {}
    if dma_id not in dmas:
        raise HTTPException(404, f"unknown DMA {dma_id}")
    reports = s.get("reports") or {}
    return {
        "dma": dmas[dma_id],
        "boundary": (s.get("boundaries") or {}).get(dma_id),
        "queue_item": next((q for q in s.get("queue", []) if q["dma_id"] == dma_id), None),
        "temporal": (s.get("temporal") or {}).get(dma_id),
        "hydraulic": (s.get("hydraulic") or {}).get(dma_id),
        "reports": (reports.get("by_dma") or {}).get(dma_id),
        "report_list": [r for r in reports.get("reports", []) if r.get("dma_id") == dma_id],
        "incidents": [i for i in reports.get("incidents", []) if i.get("dma_id") == dma_id],
        "impact": (s.get("impact") or {}).get(dma_id),
        "work_orders": [w for w in s.get("work_orders", []) if w["dma_id"] == dma_id],
        "sites": [x for x in s.get("sites", []) if x["dma_id"] == dma_id],
        "data_clock": s.get("data_clock"),
    }


@app.get("/api/v1/map")
def map_data() -> dict:
    s = snap()
    qmap = {q["dma_id"]: q for q in s.get("queue", [])}
    features = []
    for dma_id, b in (s.get("boundaries") or {}).items():
        q = qmap.get(dma_id, {})
        d = (s.get("dmas") or {}).get(dma_id, {})
        features.append({
            "type": "Feature", "geometry": b.get("geometry"),
            "properties": {"dma_id": dma_id, "name": b.get("name") or d.get("name"), "origin": b.get("origin"),
                           "rank": q.get("rank"), "priority_score": q.get("priority_score"), "lane": q.get("lane"),
                           "lane_label": q.get("lane_label"), "headline": q.get("headline"),
                           "confidence": q.get("confidence"), "confidence_band": q.get("confidence_band"),
                           "review_required": q.get("review_required"), "degraded": q.get("degraded"),
                           "feed_status": q.get("feed_status"), "case_id": q.get("case_id")},
        })
    reports = [r for r in (s.get("reports") or {}).get("reports", [])]
    return {
        "data_clock": s.get("data_clock"),
        "boundaries": {"type": "FeatureCollection", "features": features},
        "dmas": [{"dma_id": k, "name": v.get("name"), "lat": v.get("centroid_lat"), "lon": v.get("centroid_lon"),
                  "population_est": v.get("population_est")} for k, v in (s.get("dmas") or {}).items()],
        "sites": s.get("sites", []),
        "reports": [{"report_id": r["report_id"], "lat": r.get("lat"), "lon": r.get("lon"), "dma_id": r.get("dma_id"),
                     "category": r.get("category"), "dup_status": r.get("dup_status"),
                     "incident_id": r.get("incident_id"), "channel": r.get("channel"), "ts": r.get("ts")}
                    for r in reports],
        "sensors": [{**x, "feed": ((s.get("hydraulic") or {}).get(x["dma_id"]) or {}).get("feed")}
                    for x in s.get("sensors", [])],
    }


# --------------------------------------------------------------------------- intelligence views
@app.get("/api/v1/temporal")
def temporal_view() -> dict:
    s = snap()
    return {"data_clock": s.get("data_clock"), "model_card": s.get("model_card"),
            "items": list((s.get("temporal") or {}).values()), "role": (s.get("roles") or {}).get("temporal")}


@app.get("/api/v1/nrw")
def nrw_view() -> dict:
    s = snap()
    items = []
    for dma_id, t in (s.get("temporal") or {}).items():
        cur = t.get("current") or {}
        base = t.get("baseline") or {}
        classification = "physical_loss_suspected" if t.get("pattern") in ("physical_leak", "leak_and_surge") else \
            "billing_artifact" if t.get("pattern") == "billing_artifact" else \
            "demand_surge" if t.get("pattern") == "demand_surge" else "normal_or_watch"
        items.append({
            "dma_id": dma_id, "name": ((s.get("dmas") or {}).get(dma_id) or {}).get("name"),
            "pattern": t.get("pattern"), "pattern_label": t.get("pattern_label"), "classification": classification,
            "apparent_loss_kl": cur.get("apparent_loss_kl"), "loss_median_kl": base.get("loss_median"),
            "inflow_kl": cur.get("inflow_kl"), "consumption_kl": cur.get("metered_consumption_kl"),
            "nrw_pct_of_inflow": round(100 * cur["apparent_loss_kl"] / cur["inflow_kl"], 2)
            if cur.get("apparent_loss_kl") is not None and cur.get("inflow_kl") else None,
            "nrw_band_kl_day": t.get("nrw_band_kl_day"), "nrw_mid_kl_day": t.get("nrw_mid_kl_day"),
            "reliability": t.get("reliability"), "series": t.get("series"), "baseline": base,
            "last_ts": cur.get("ts"),
        })
    total = sum(i["nrw_mid_kl_day"] or 0 for i in items if i["classification"] == "physical_loss_suspected")
    return {"data_clock": s.get("data_clock"), "total_excess_kl_day": round(total, 1), "items": items}


@app.get("/api/v1/pressure")
def pressure_view() -> dict:
    s = snap()
    h = s.get("hydraulic") or {}
    return {"data_clock": s.get("data_clock"), "global_ingest_status": s.get("global_ingest_status"),
            "items": list(h.values()), "sensors": s.get("sensors", []), "events": s.get("pressure_events", []),
            "role": (s.get("roles") or {}).get("hydraulic")}


@app.get("/api/v1/reports")
def reports_view() -> dict:
    s = snap()
    r = s.get("reports") or {}
    return {"data_clock": s.get("data_clock"), "stats": r.get("stats"), "reports": r.get("reports", []),
            "by_dma": r.get("by_dma", {}), "review_queue": r.get("review_queue", []),
            "role": (s.get("roles") or {}).get("reports")}


@app.get("/api/v1/reports/incidents")
def incidents_view() -> dict:
    s = snap()
    r = s.get("reports") or {}
    rmap = {x["report_id"]: x for x in r.get("reports", [])}
    incidents = []
    for inc in r.get("incidents", []):
        incidents.append({**inc, "members": [rmap[rid] for rid in inc["report_ids"] if rid in rmap]})
    incidents.sort(key=lambda i: -i["n_reports"])
    return {"data_clock": s.get("data_clock"), "stats": r.get("stats"), "incidents": incidents}


# --------------------------------------------------------------------------- crews / cases
@app.get("/api/v1/crews")
def crews_view() -> dict:
    s = snap()
    suggestions = [{"dma_id": q["dma_id"], "rank": q["rank"], "lane": q["lane"], "priority_score": q["priority_score"],
                    "suggested_crew": q.get("suggested_crew"), "allocation_note": q.get("allocation_note"),
                    "case_id": q.get("case_id"), "case_status": q.get("case_status"),
                    "review_required": q["review_required"], "action_crew_types": q.get("action_crew_types")}
                   for q in s.get("queue", []) if q.get("is_action")]
    return {"data_clock": s.get("data_clock"), "crews": s.get("crews", []), "suggestions": suggestions,
            "allocation": (s.get("summary") or {}).get("allocation")}


@app.get("/api/v1/cases")
def get_cases(status: str | None = None) -> dict:
    s = snap()
    qmap = {q["dma_id"]: q for q in s.get("queue", [])}
    items = cases.list_cases(status)
    for c in items:
        q = qmap.get(c["dma_id"]) or {}
        c["suggested_crew"] = q.get("suggested_crew")
        c["current_rank"] = q.get("rank")
        c["headline"] = q.get("headline")
    return {"data_clock": s.get("data_clock"), "items": items, "resolution_codes": cases.RESOLUTION_CODES}


@app.get("/api/v1/cases/{case_id}")
def get_case(case_id: str) -> dict:
    try:
        case = cases.get_case(case_id)
    except cases.CaseError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    s = snap()
    case["queue_item"] = next((q for q in s.get("queue", []) if q["dma_id"] == case["dma_id"]), None)
    case["resolution_codes"] = cases.RESOLUTION_CODES
    return case


@app.post("/api/v1/cases/{case_id}/actions", dependencies=[Depends(require_admin)])
def case_action(case_id: str, payload: dict = Body(...)) -> dict:
    s = snap()
    try:
        case = cases.apply_action(case_id, payload, s.get("data_clock"))
    except cases.CaseError as exc:
        log_event("case.action_rejected", level="WARNING", case_id=case_id, action=payload.get("action"),
                  reason=str(exc))
        raise HTTPException(exc.status_code, str(exc)) from exc
    engine.run(f"case:{payload.get('action')}")
    s = snap()
    case["queue_item"] = next((q for q in s.get("queue", []) if q["dma_id"] == case["dma_id"]), None)
    return case


@app.get("/api/v1/work-orders")
def work_orders() -> dict:
    try:
        rows = db.query("SELECT * FROM work_orders ORDER BY opened_at")
    except DBUnavailable:
        rows = snap().get("work_orders", [])
    return {"items": rows}


@app.get("/api/v1/audit")
def audit(entity_type: str | None = None, entity_id: str | None = None, epoch: str = "current",
          limit: int = Query(500, ge=1, le=5000)) -> dict:
    return {"items": cases.list_audit(entity_type, entity_id, epoch, limit), "epoch": cases.current_epoch()}


@app.get("/api/v1/audit/export.csv")
def audit_export(epoch: str = "all") -> PlainTextResponse:
    return PlainTextResponse(cases.audit_csv(epoch), media_type="text/csv",
                             headers={"Content-Disposition": "attachment; filename=audit_log.csv"})


# --------------------------------------------------------------------------- ingest
@app.get("/api/v1/ingest/batches")
def ingest_batches(limit: int = Query(200, ge=1, le=2000)) -> dict:
    rows = db.query("SELECT * FROM ingest_batches ORDER BY started_at DESC, batch_id DESC LIMIT ?", (limit,))
    return {"items": rows}


@app.get("/api/v1/ingest/rejections")
def ingest_rejections(limit: int = Query(200, ge=1, le=2000)) -> dict:
    rows = db.query("SELECT * FROM ingest_rejections ORDER BY id DESC LIMIT ?", (limit,))
    for r in rows:
        r["reasons"] = loads(r["reasons"], [])
        r["raw"] = loads(r["raw"], {})
    return {"items": rows}


@app.get("/api/v1/ingest/summary")
def ingest_summary() -> dict:
    by_origin = db.query("SELECT origin, COUNT(*) AS n FROM dma_metrics GROUP BY origin ORDER BY origin")
    by_dma = db.query("SELECT dma_id, origin, COUNT(*) AS n, MIN(ts) AS first_ts, MAX(ts) AS last_ts FROM dma_metrics "
                      "GROUP BY dma_id, origin ORDER BY dma_id, origin")
    counts = {t: (db.query_one(f"SELECT COUNT(*) AS n FROM {t}") or {}).get("n", 0)  # noqa: S608
              for t in ("dma_master", "dma_metrics", "citizen_reports", "work_orders", "pressure_events",
                        "critical_sites", "crews", "landmarks", "dma_boundaries", "sensor_status",
                        "metric_flag_overlays")}
    return {"metrics_by_origin": by_origin, "metrics_by_dma": by_dma, "table_counts": counts,
            "entities": INGESTIBLE, "global_ingest_status": db.get_state("global_ingest_status", "ok")}


@app.post("/api/v1/ingest/{entity}", dependencies=[Depends(require_admin)])
async def ingest_upload(entity: str, file: UploadFile = File(...), origin: str = "upload") -> dict:
    if entity not in INGESTIBLE:
        raise HTTPException(400, f"entity must be one of {INGESTIBLE}")
    data = await file.read()
    if len(data) > 5_000_000:
        raise HTTPException(413, "file too large (max 5 MB)")
    rows = read_csv_bytes(data)
    safe_origin = "".join(ch for ch in origin if ch.isalnum() or ch in ":_-")[:40] or "upload"
    result = ingest_rows(entity, rows, source=f"upload:{(file.filename or 'file.csv')[:80]}", origin=safe_origin)
    engine.run(f"ingest:{entity}")
    return result.to_dict()


# --------------------------------------------------------------------------- scenarios
@app.get("/api/v1/scenarios")
def get_scenarios() -> dict:
    s = snap()
    return {"items": scenarios.list_scenarios(), "data_clock": s.get("data_clock"),
            "global_ingest_status": s.get("global_ingest_status")}


def _queue_digest(s: dict) -> list[dict]:
    return [{"rank": q["rank"], "dma_id": q["dma_id"], "priority_score": q["priority_score"], "lane": q["lane"],
             "confidence": q["confidence"], "review_required": q["review_required"], "headline": q["headline"]}
            for q in s.get("queue", [])]


@app.post("/api/v1/scenarios/reset", dependencies=[Depends(require_admin)])
def reset_baseline() -> dict:
    before = _queue_digest(snap())
    summary = scenarios.load_baseline(reset=True)
    s = engine.run("scenario:reset")
    return {"reset": summary, "before": before, "after": _queue_digest(s), "data_clock": s["data_clock"]}


@app.post("/api/v1/scenarios/{sid}/apply", dependencies=[Depends(require_admin)])
def apply_scenario(sid: str) -> dict:
    before = _queue_digest(snap())
    try:
        result = scenarios.apply_scenario(sid)
    except KeyError as exc:
        raise HTTPException(404, f"unknown scenario {sid}") from exc
    s = engine.run(f"scenario:{result['scenario']}")
    return {**result, "before": before, "after": _queue_digest(s), "data_clock": s["data_clock"],
            "global_ingest_status": s["global_ingest_status"]}


@app.post("/api/v1/scenarios/replay", dependencies=[Depends(require_admin)])
def replay(payload: dict = Body(default={"ids": ["B", "C"], "reset": True})) -> dict:
    ids = payload.get("ids") or []
    before = _queue_digest(snap())
    if payload.get("reset", True):
        scenarios.load_baseline(reset=True)
    results = []
    for sid in ids:
        try:
            results.append(scenarios.apply_scenario(str(sid)))
        except KeyError as exc:
            raise HTTPException(404, f"unknown scenario {sid}") from exc
    s = engine.run("scenario:replay:" + "+".join(str(i) for i in ids))
    return {"applied": [r["scenario"] for r in results], "results": results, "before": before,
            "after": _queue_digest(s), "data_clock": s["data_clock"]}


# --------------------------------------------------------------------------- system
@app.get("/api/v1/system/health")
def system_health() -> dict:
    s = engine.snapshot or {}
    try:
        db.ping()
        db_status = "ok"
    except DBUnavailable as exc:
        db_status = f"unavailable: {exc}"
    return {
        "database": db_status, "snapshot_stale": engine.snapshot_stale, "last_error": engine.last_error,
        "mode": s.get("mode"), "roles": s.get("roles"), "faults": faults.get_faults(),
        "fault_descriptions": faults.FAULT_DESCRIPTIONS, "fusion": engine.status(),
        "latency": latency_summary(), "model_card": model.card(), "versions": s.get("versions"),
        "data_clock": s.get("data_clock"), "global_ingest_status": s.get("global_ingest_status"),
        "recent_errors": recent_events(30, level="ERROR") + recent_events(30, level="WARNING"),
    }


@app.get("/api/v1/system/logs")
def system_logs(limit: int = Query(200, ge=1, le=1500), prefix: str | None = None) -> dict:
    return {"items": recent_events(limit, prefix=prefix)}


@app.get("/api/v1/system/faults")
def get_faults() -> dict:
    return {"faults": faults.get_faults(), "descriptions": faults.FAULT_DESCRIPTIONS}


@app.post("/api/v1/system/faults", dependencies=[Depends(require_admin)])
def toggle_fault(payload: dict = Body(...)) -> dict:
    name = payload.get("fault")
    if name == "all_off":
        state = faults.clear_all()
    else:
        try:
            state = faults.set_fault(str(name), bool(payload.get("enabled")))
        except KeyError as exc:
            raise HTTPException(400, f"unknown fault {name}") from exc
    s = engine.run(f"fault:{name}")
    return {"faults": state, "mode": s.get("mode"), "roles": s.get("roles"), "snapshot_stale": engine.snapshot_stale}


@app.get("/api/v1/validation")
def validation() -> dict:
    return run_validation()


@app.post("/api/v1/clock", dependencies=[Depends(require_admin)])
def set_clock(payload: dict = Body(...)) -> dict:
    value = payload.get("clock")
    if value in (None, "", "auto"):
        db.execute("DELETE FROM system_state WHERE key='clock_override'")
    else:
        if parse_ts(value) is None:
            raise HTTPException(400, "clock must be ISO-8601 UTC, e.g. 2025-12-01T18:30:00Z")
        db.set_state("clock_override", value)
    s = engine.run("clock")
    return {"data_clock": s["data_clock"]}


# --------------------------------------------------------------------------- UI (static, last)
if config.FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(config.FRONTEND_DIR), html=True), name="ui")
