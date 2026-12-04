# Observability and resilience evidence

## Endpoints

| Endpoint | Purpose |
|---|---|
| `GET /health` | Liveness (always 200 while the process runs; used by the Docker HEALTHCHECK) |
| `GET /ready` | Readiness: database reachable, snapshot present, model status, role states (503 when not ready) |
| `GET /metrics` | Prometheus exposition |
| `GET /api/v1/system/health` | Roles, faults, fusion run history, in-process latency percentiles, model card, recent warnings/errors |
| `GET /api/v1/system/logs?prefix=fusion` | Recent structured events (PII-redacted) |

## Prometheus metrics

| Metric | Labels | Meaning |
|---|---|---|
| `aqs_http_requests_total` | method, route, status | Request counter |
| `aqs_http_request_duration_seconds` | route | Latency histogram |
| `aqs_ingest_rows_total` | entity, outcome (accepted/rejected/duplicate) | Ingest outcomes |
| `aqs_fusion_runs_total` | mode (normal/fallback), trigger | Fusion runs |
| `aqs_fusion_duration_seconds` | – | Pipeline duration |
| `aqs_role_up` | role | 1 up / 0 down (temporal, hydraulic, reports, impact, model, fusion) |
| `aqs_role_failures_total` | role | Role failures |
| `aqs_case_transitions_total` | action | Case workflow events |
| `aqs_queue_active_items`, `aqs_review_required_items`, `aqs_degraded_dmas` | – | Queue state |
| `aqs_scenarios_applied_total` | scenario | Replays |

Grafana (`docker compose --profile observability up`) provisions the Prometheus data source and the
dashboard **AquaSentinel – Platform Observability** (request rate, p95 latency, 5xx, ingest outcomes,
fusion p95, case transitions, role failures, queue gauges).

## Structured logs

One JSON object per line on stdout and in `var/logs/app.jsonl` (rotating, 5 MB × 3). Key events:

| Event | When |
|---|---|
| `ingest.batch`, `ingest.reject`, `ingest.feed_status` | Every batch / rejected row / Scenario C file |
| `fusion.run` | Every fusion pass (run id, trigger, mode, duration, top 3, degraded DMAs) |
| `fusion.conflict` | Each queue item with a conflict policy (P1, P3, P4) |
| `fusion.fallback`, `role.down`, `role.error`, `fusion.skipped` | Degradation |
| `audit.case.*`, `audit.work_order.*`, `audit.system.*` | Every audited action |
| `fault.toggle`, `db.retry`, `api.db_unavailable` | Resilience |

Logs are redacted (phone numbers, e-mails, long digit runs) and never contain report free text.

## Resilience demonstration (14 System health → Break something on purpose)

| Switch | Expected behaviour | Problem statement §10 |
|---|---|---|
| `hydraulic_down` (or `temporal_down`, `reports_down`) | Remaining roles fused; P8 on every item; confidence ≤ 0.60; review required; warning banner | One role down |
| `model_down` | Temporal role uses rules only; P9; confidence ≤ 0.65; review required | Model service unavailable |
| `fusion_down` | Transparent fallback ranker; all items review_required, confidence 0.30; critical banner | Fallback ranker + manual review flag |
| `db_down` | Engine keeps serving the last snapshot (`snapshot_stale=true`); queue/map/explain still work; case actions and ingest return 503; red read-only banner | DB issue → cached snapshot, read-only UI |
| Invalid ingest (Scenario `invalid` or upload) | Rows rejected with reasons, logged, visible on Data Ingestion | Invalid ingest → reject + log |
| Low confidence | Assignment blocked until the operator confirms review; never auto-dispatched | Low confidence → human review |

Transient SQLite lock errors are retried with exponential back-off (`db.retry` events) before a 503 is returned.
All behaviours are covered by `tests/test_workflow_resilience.py`.
