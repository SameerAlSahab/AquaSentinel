# API reference (v1)

Interactive OpenAPI docs: `http://localhost:8000/docs`. All timestamps are UTC ISO-8601.
Mutating endpoints (marked ✎) require header `X-Admin-Token` only when the server sets `ADMIN_TOKEN`.

## Health & observability
| Method | Path | Description |
|---|---|---|
| GET | `/health` | Liveness |
| GET | `/ready` | Readiness (DB, snapshot, model, roles) |
| GET | `/metrics` | Prometheus metrics |
| GET | `/api/v1/system/health` | Roles, faults, fusion runs, latency, model card |
| GET | `/api/v1/system/logs?limit=&prefix=` | Recent structured events |
| GET / ✎ POST | `/api/v1/system/faults` | Read / toggle fault switches `{"fault": "hydraulic_down", "enabled": true}` or `{"fault": "all_off"}` |

## Prioritisation & intelligence
| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/meta` | Data clock, mode, ingest status, versions, roles, summary |
| GET | `/api/v1/overview` | Executive dashboard payload |
| GET | `/api/v1/queue?lane=&active_only=&min_priority=` | Ranked queue: factors, role signals, policies, evidence, confidence, review flag, suggested crew, explanation |
| POST | `/api/v1/fusion/run` | Recompute now |
| GET | `/api/v1/fusion/runs` | Recent fusion runs |
| GET | `/api/v1/explain/{dma_id}` | Full explanation bundle for one DMA |
| GET | `/api/v1/dmas`, `/api/v1/dmas/{dma_id}` | DMA list / detail with series |
| GET | `/api/v1/map` | GeoJSON boundaries (+ origin), sites, report points |
| GET | `/api/v1/temporal` | Role 1 outputs + model card |
| GET | `/api/v1/nrw` | NRW analytics |
| GET | `/api/v1/pressure` | Role 2 outputs, sensors, events |
| GET | `/api/v1/reports`, `/api/v1/reports/incidents` | Role 3 outputs, duplicate clusters |
| GET | `/api/v1/crews` | Crew capacity + allocation suggestions |
| GET | `/api/v1/validation` | Offline validation vs ground_truth_tag (evaluation only) |

## Cases & audit
| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/cases?status=open|closed|<status>` | Case list |
| GET | `/api/v1/cases/{case_id}` | Case + audit + linked work orders |
| ✎ POST | `/api/v1/cases/{case_id}/actions` | `{"action": "assign", "crew_id": "CREW-N1", "owner": "...", "reviewed_evidence": true, "override_capacity": false, "note": "...", "actor": "...", "actor_role": "coordinator"}`; other actions: `acknowledge`, `start`, `resolve` (+`resolution_code`), `escalate` (+note), `dismiss` (+note), `reopen`, `note`, `take_ownership` |
| GET | `/api/v1/work-orders` | Work orders |
| GET | `/api/v1/audit?entity_type=&entity_id=&epoch=current|all&limit=` | Audit log |
| GET | `/api/v1/audit/export.csv` | Audit export |

## Ingest & scenarios
| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/ingest/batches`, `/api/v1/ingest/rejections`, `/api/v1/ingest/summary` | Ingest monitoring |
| ✎ POST | `/api/v1/ingest/{entity}?origin=upload` | Multipart CSV upload; entity ∈ dma_master, dma_metrics, citizen_reports, work_orders, pressure_events, critical_sites, crews, landmark_gazetteer |
| GET | `/api/v1/scenarios` | Scenario list |
| ✎ POST | `/api/v1/scenarios/{A|B|C|D|E|holdout|invalid}/apply` | Replay one scenario (returns before/after queue) |
| ✎ POST | `/api/v1/scenarios/reset` | Reload the baseline (new epoch) |
| ✎ POST | `/api/v1/scenarios/replay` | `{"ids": ["B","C"], "reset": true}` |
| ✎ POST | `/api/v1/clock` | `{"clock": "2025-12-01T18:30:00Z"}` or `{"clock": "auto"}` |

Example:

```bash
curl -s localhost:8000/api/v1/queue | python -m json.tool | head -60
curl -s -X POST localhost:8000/api/v1/scenarios/B/apply | python -m json.tool | head -40
curl -s -X POST localhost:8000/api/v1/cases/CASE-1001/actions -H 'Content-Type: application/json' \
     -d '{"action":"assign","crew_id":"CREW-N1","reviewed_evidence":true,"actor":"Coordinator A"}'
```
