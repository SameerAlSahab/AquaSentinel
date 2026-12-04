"""Pipeline orchestrator: snapshot → roles → fusion → allocation → explanations → cases → cache.

Resilience behaviour (problem statement section 10):
  * one role fails / is switched off  → fuse remaining roles, surface the gap (policy P8)
  * ML model unavailable              → rule fallback inside the temporal role (policy P9)
  * fusion layer fails                → transparent fallback ranker, every item review_required
  * DB unavailable                    → keep serving the last cached snapshot (read-only UI banner)
"""
from __future__ import annotations

import json
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone

from . import config, faults
from .db import DBUnavailable, db, loads
from .intelligence import explain, fusion, hydraulic, impact, ranker, reports, temporal
from .intelligence.common import fmt_local, iso, load_snapshot
from .intelligence.model import model
from .logging_setup import log_event
from .metrics import (DEGRADED_DMAS, FUSION_DURATION, FUSION_RUNS, QUEUE_ACTIVE, REVIEW_REQUIRED, ROLE_FAILURES,
                      ROLE_UP)
from .services import cases

ROLE_NAMES = ["temporal", "hydraulic", "reports", "impact"]


class Engine:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.snapshot: dict | None = None
        self.snapshot_stale = False
        self.last_error: str | None = None
        self.history: deque = deque(maxlen=50)

    # ----------------------------------------------------------------- helpers
    @staticmethod
    def _now() -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def _role(self, name: str, fault: str | None, fn, roles: dict):
        if fault and faults.is_on(fault):
            roles[name] = {"status": "down", "error": f"{name} role unavailable (fault injected)"}
            ROLE_UP.labels(name).set(0)
            ROLE_FAILURES.labels(name).inc()
            log_event("role.down", level="WARNING", role=name, reason="fault injected")
            return None
        t0 = time.perf_counter()
        try:
            out = fn()
        except Exception as exc:  # role crash must not take the platform down
            roles[name] = {"status": "down", "error": f"{type(exc).__name__}: {exc}"}
            ROLE_UP.labels(name).set(0)
            ROLE_FAILURES.labels(name).inc()
            log_event("role.error", level="ERROR", role=name, error=str(exc))
            return None
        roles[name] = {"status": "up", "duration_ms": round((time.perf_counter() - t0) * 1000, 1)}
        ROLE_UP.labels(name).set(1)
        return out

    # --------------------------------------------------------------------- run
    def run(self, trigger: str = "manual") -> dict:
        with self._lock:
            started = time.perf_counter()
            run_id = f"RUN-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:4]}"
            try:
                snap = load_snapshot()
            except DBUnavailable as exc:
                self.last_error = str(exc)
                self.snapshot_stale = True
                log_event("fusion.skipped", level="WARNING", trigger=trigger, reason=str(exc))
                if self.snapshot is not None:
                    return self.snapshot
                cached = self._load_cached()
                if cached is not None:
                    return cached
                raise

            roles: dict[str, dict] = {}
            model_ok = model.available and not faults.is_on("model_down")
            roles["model"] = {"status": "up" if model_ok else "down",
                              "error": None if model_ok else "ML classifier unavailable – rule fallback"}
            ROLE_UP.labels("model").set(1 if model_ok else 0)
            T = self._role("temporal", "temporal_down", lambda: temporal.analyze(snap, use_model=model_ok), roles)
            H = self._role("hydraulic", "hydraulic_down", lambda: hydraulic.analyze(snap), roles)
            R = self._role("reports", "reports_down", lambda: reports.analyze(snap), roles)
            I = self._role("impact", None, lambda: impact.analyze(snap, T or {}, R), roles)
            roles_up = {r: roles.get(r, {}).get("status") == "up" for r in ("temporal", "hydraulic", "reports")}

            mode = "normal"
            try:
                if faults.is_on("fusion_down"):
                    raise RuntimeError("fusion layer unavailable (fault injected)")
                queue = fusion.fuse_all(snap, T, H, R, I, roles_up, model_ok)
                roles["fusion"] = {"status": "up"}
                ROLE_UP.labels("fusion").set(1)
            except Exception as exc:
                mode = "fallback"
                roles["fusion"] = {"status": "down", "error": str(exc)}
                ROLE_UP.labels("fusion").set(0)
                ROLE_FAILURES.labels("fusion").inc()
                log_event("fusion.fallback", level="ERROR", error=str(exc))
                queue = ranker.fallback_rank(snap, T, R, I, reason=str(exc))

            crews = ranker.crew_capacity(snap.crews, snap.cases, snap.clock)
            allocation = ranker.allocate(queue, crews, snap.cases)
            r_by_dma = (R or {}).get("by_dma", {})
            for item in queue:
                item["explanation"] = explain.build(item, (T or {}).get(item["dma_id"]), (H or {}).get(item["dma_id"]),
                                                    r_by_dma.get(item["dma_id"]), snap.landmarks)

            clock_iso = iso(snap.clock)
            try:
                case_map = cases.sync_from_queue(queue, clock_iso, run_id, snap.work_orders)
            except DBUnavailable as exc:
                case_map = {}
                log_event("cases.sync_skipped", level="WARNING", error=str(exc))
            for item in queue:
                c = case_map.get(item["dma_id"]) or {}
                item["case_id"] = c.get("case_id")
                item["case_status"] = c.get("status")
                item["case_owner"] = c.get("owner")
                item["case_crew"] = c.get("assigned_crew")
                item["last_closed_case"] = c.get("last_closed_case")

            duration = time.perf_counter() - started
            degraded = [q["dma_id"] for q in queue if q.get("degraded")]
            active = [q for q in queue if q.get("is_action")]
            review = [q for q in queue if q.get("review_required")]
            result = {
                "run_id": run_id, "trigger": trigger, "generated_at": self._now(), "mode": mode,
                "data_clock": clock_iso, "data_clock_local": fmt_local(snap.clock),
                "duration_ms": round(duration * 1000, 1),
                "versions": {"api": config.API_VERSION, "policy": config.POLICY_VERSION,
                             "model": config.MODEL_VERSION, "generator": config.GENERATOR_VERSION,
                             "nlp": config.NLP_VERSION},
                "roles": roles, "faults": faults.get_faults(),
                "global_ingest_status": snap.global_ingest_status,
                "applied_scenarios": snap.applied_scenarios,
                "degraded_dmas": degraded,
                "summary": {"dmas": len(queue), "active_items": len(active), "review_required": len(review),
                            "degraded_dmas": len(degraded), "allocation": allocation,
                            "conflicts": sum(1 for q in queue if q.get("conflicts"))},
                "queue": queue, "crews": crews,
                "temporal": T or {}, "hydraulic": H or {}, "reports": R or {}, "impact": I or {},
                "dmas": snap.dmas, "boundaries": snap.boundaries, "sites": snap.sites,
                "work_orders": snap.work_orders, "sensors": snap.sensors, "pressure_events": snap.pressure_events,
                "landmarks": snap.landmarks, "model_card": model.card(),
            }
            QUEUE_ACTIVE.set(len(active))
            REVIEW_REQUIRED.set(len(review))
            DEGRADED_DMAS.set(len(degraded))
            FUSION_RUNS.labels(mode, trigger.split(":")[0]).inc()
            FUSION_DURATION.observe(duration)
            self._persist(result)
            self.snapshot = result
            self.snapshot_stale = False
            self.last_error = None
            self.history.appendleft({"run_id": run_id, "at": result["generated_at"], "trigger": trigger, "mode": mode,
                                     "duration_ms": result["duration_ms"], "data_clock": clock_iso,
                                     "active_items": len(active), "review_required": len(review),
                                     "degraded_dmas": len(degraded)})
            log_event("fusion.run", run_id=run_id, trigger=trigger, mode=mode, duration_ms=result["duration_ms"],
                      data_clock=clock_iso, active_items=len(active), review_required=len(review),
                      degraded_dmas=degraded,
                      top=[{"rank": q["rank"], "dma_id": q["dma_id"], "lane": q["lane"],
                            "priority": q["priority_score"], "confidence": q["confidence"]} for q in queue[:3]])
            for q in queue:
                if q.get("conflicts"):
                    log_event("fusion.conflict", run_id=run_id, dma_id=q["dma_id"],
                              policies=[p["id"] + ":" + p["name"] for p in q["conflicts"]], lane=q["lane"])
            return result

    # ------------------------------------------------------------ persistence
    def _persist(self, result: dict) -> None:
        try:
            db.execute(
                "INSERT INTO fusion_runs(run_id, at, data_clock, trigger, mode, duration_ms, policy_version,"
                " model_version, roles_status, summary, payload) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (result["run_id"], result["generated_at"], result["data_clock"], result["trigger"], result["mode"],
                 result["duration_ms"], config.POLICY_VERSION, config.MODEL_VERSION,
                 json.dumps(result["roles"]), json.dumps(result["summary"], default=str),
                 json.dumps(result, ensure_ascii=False, default=str)),
            )
            db.execute("DELETE FROM fusion_runs WHERE run_id NOT IN "
                       "(SELECT run_id FROM fusion_runs ORDER BY at DESC LIMIT 20)")
        except DBUnavailable as exc:
            log_event("fusion.persist_skipped", level="WARNING", error=str(exc))

    def _load_cached(self) -> dict | None:
        try:
            row = db.query_one("SELECT payload FROM fusion_runs ORDER BY at DESC LIMIT 1")
        except DBUnavailable:
            return None
        if not row:
            return None
        payload = loads(row["payload"], None)
        if payload:
            self.snapshot = payload
            self.snapshot_stale = True
        return payload

    def get(self) -> dict:
        if self.snapshot is None:
            cached = self._load_cached()
            if cached is not None:
                return cached
            return self.run("lazy")
        return self.snapshot

    def status(self) -> dict:
        snap = self.snapshot or {}
        return {"snapshot_stale": self.snapshot_stale, "last_error": self.last_error,
                "last_run": self.history[0] if self.history else None, "runs": list(self.history)[:20],
                "roles": snap.get("roles", {}), "mode": snap.get("mode")}


engine = Engine()
