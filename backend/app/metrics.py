"""Prometheus metrics + a small in-process latency recorder for the System Health page."""
from __future__ import annotations

import threading
from collections import defaultdict, deque

from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest

HTTP_REQUESTS = Counter("aqs_http_requests_total", "HTTP requests", ["method", "route", "status"])
HTTP_LATENCY = Histogram(
    "aqs_http_request_duration_seconds", "HTTP request latency", ["route"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0),
)
INGEST_ROWS = Counter("aqs_ingest_rows_total", "Ingested rows by outcome", ["entity", "outcome"])
FUSION_RUNS = Counter("aqs_fusion_runs_total", "Fusion runs", ["mode", "trigger"])
FUSION_DURATION = Histogram(
    "aqs_fusion_duration_seconds", "Fusion pipeline duration",
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 5.0),
)
ROLE_FAILURES = Counter("aqs_role_failures_total", "Intelligence role failures", ["role"])
ROLE_UP = Gauge("aqs_role_up", "Intelligence role availability (1 up / 0 down)", ["role"])
CASE_TRANSITIONS = Counter("aqs_case_transitions_total", "Case workflow transitions", ["action"])
QUEUE_ACTIVE = Gauge("aqs_queue_active_items", "Queue items in an action lane")
REVIEW_REQUIRED = Gauge("aqs_review_required_items", "Queue items flagged review_required")
DEGRADED_DMAS = Gauge("aqs_degraded_dmas", "DMAs in degraded (stale/offline data) mode")
SCENARIOS_APPLIED = Counter("aqs_scenarios_applied_total", "Scenario replays", ["scenario"])

_lat_lock = threading.Lock()
_latencies: dict[str, deque] = defaultdict(lambda: deque(maxlen=2000))
_errors: dict[str, int] = defaultdict(int)
_counts: dict[str, int] = defaultdict(int)


def observe_request(method: str, route: str, status: int, seconds: float) -> None:
    HTTP_REQUESTS.labels(method, route, str(status)).inc()
    HTTP_LATENCY.labels(route).observe(seconds)
    if route.startswith("/api") or route in ("/health", "/ready"):
        key = f"{method} {route}"
        with _lat_lock:
            _latencies[key].append(seconds * 1000.0)
            _counts[key] += 1
            if status >= 500:
                _errors[key] += 1


def _pct(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round(q * (len(ordered) - 1)))))
    return round(ordered[idx], 2)


def latency_summary() -> list[dict]:
    with _lat_lock:
        snapshot = {k: list(v) for k, v in _latencies.items()}
        counts = dict(_counts)
        errors = dict(_errors)
    rows = []
    for key, vals in snapshot.items():
        rows.append({
            "route": key, "count": counts.get(key, 0), "errors_5xx": errors.get(key, 0),
            "p50_ms": _pct(vals, 0.50), "p95_ms": _pct(vals, 0.95), "p99_ms": _pct(vals, 0.99),
            "max_ms": round(max(vals), 2) if vals else 0.0,
        })
    rows.sort(key=lambda r: -r["count"])
    return rows


def render_prometheus() -> tuple[bytes, str]:
    return generate_latest(), CONTENT_TYPE_LATEST
