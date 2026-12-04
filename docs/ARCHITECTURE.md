# Architecture

![Architecture](architecture.svg)

## Data flow

```mermaid
flowchart LR
  subgraph Ingest
    DP["Data_Pack samples + scenarios"] --> V["Validate: coerce, JSON schema, semantic rules"]
    UP["CSV upload / CLI / API"] --> V
    V -->|accepted| DB[("SQLite WAL")]
    V -->|rejected + reasons| REJ["ingest_rejections + JSON log"]
    GEN["History generator 28 d, origin=generated"] --> DB
  end
  subgraph Roles
    DB --> T["Role 1 Temporal / NRW: baseline, z, CUSUM, RF classifier"]
    DB --> H["Role 2 Hydraulic: pressure events, WO age, feed freshness"]
    DB --> R["Role 3 Citizen reports NLP: BN/EN/Banglish, landmark to DMA, dedup"]
    T --> I["Role 4 Impact: sites, population, NRW volume, SLA"]
    R --> I
  end
  subgraph Fusion
    T & H & R & I --> F["Fusion policy layer: log-odds + policies P1-P13"]
    F --> Q["Ranked queue + factors + confidence + review_required"]
    Q --> A["Crew allocation: Hungarian over capacity, suggestions only"]
    Q --> X["Explanations EN + Bangla"]
    F -. failure .-> FB["Fallback ranker"]
  end
  subgraph App
    Q --> API["FastAPI /api/v1"]
    API --> UI["Operator UI - 15 pages"]
    UI -->|human actions| C["Case workflow + audit log"]
    C --> DB
  end
  subgraph Monitoring
    API --> M["/metrics Prometheus"]
    API --> L["JSON logs, PII-redacted"]
    M --> G["Grafana dashboard"]
  end
```

## Components

| Layer | Module | Responsibility |
|---|---|---|
| Ingest | `ingest/validators.py` | CSV → typed values (`''`/`null` → NULL, `a|b` → flag array), official JSON-schema validation, semantic checks (DMA exists, time order, coordinate box, night-flow plausibility) |
| | `ingest/loaders.py` | Batch insert with duplicate policy (identical → skip, conflicting → reject, reference data → upsert), rejection log, GeoJSON, generated boundaries, sensor state |
| | `ingest/baseline_gen.py` | Labelled synthetic history (see DATA_NOTE) |
| | `ingest/scenarios.py` | Baseline load and replay of A–E, holdout, invalid; Scenario C flag overlays and sensor states; Scenario E work-order merge |
| Roles | `intelligence/temporal.py` + `model.py` | Role 1 |
| | `intelligence/hydraulic.py` | Role 2 |
| | `intelligence/reports.py` | Role 3 |
| | `intelligence/impact.py` | Role 4 (impact ranker) |
| Fusion | `intelligence/fusion.py` | Evidence fusion, conflict policies, confidence, review flag, priority factors, lanes, alternatives |
| | `intelligence/ranker.py` | Crew-constrained allocation; fallback ranker |
| | `intelligence/explain.py` | Template explanations (EN card, Bangla alert) |
| Orchestration | `engine.py` | Runs the pipeline; isolates role failures; caches and persists the snapshot; DB-outage fallback |
| Workflow | `services/cases.py` | State machine, review gate, capacity override, audit log, WO-driven closure |
| API/UI | `main.py`, `frontend/` | REST API, health, metrics, static operator UI |

## Operational clock

The data is a replay (late 2025), so the platform runs on a **replay clock** = the latest ingested event time
(metric, report, pressure event, sensor heartbeat, overlay or work-order timestamp). Every recency, staleness,
SLA and crew-shift calculation uses this clock, so replays are deterministic. `CLOCK_OVERRIDE` or
`POST /api/v1/clock` can pin it. Wall-clock time is recorded separately in the audit log (`at` vs `data_clock`).

## Deployment shape and its limits

* One container, one Uvicorn worker, SQLite on a named volume (`app-data`). This keeps the demo reproducible
  on any laptop. Horizontal scaling would move the snapshot cache to Redis and the store to PostgreSQL;
  the engine already separates *compute* (`engine.run`) from *serve* (cached snapshot), so that is a storage swap.
* Prometheus and Grafana are an optional compose profile (`--profile observability`).
* No secrets in the repository: the optional `ADMIN_TOKEN` comes from the environment.
