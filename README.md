<p align="center">
  <img src="docs/banner.svg" alt="AquaSentinel" width="100%">
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white">
  <img alt="scikit-learn" src="https://img.shields.io/badge/scikit--learn-ML-F7931E?logo=scikitlearn&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-storage-003B57?logo=sqlite&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-compose-2496ED?logo=docker&logoColor=white">
  <img alt="Prometheus" src="https://img.shields.io/badge/Prometheus-metrics-E6522C?logo=prometheus&logoColor=white">
  <img alt="Grafana" src="https://img.shields.io/badge/Grafana-dashboard-F46800?logo=grafana&logoColor=white">
  <img alt="Tests" src="https://img.shields.io/badge/tests-21%20passing-brightgreen">
  <img alt="Load test" src="https://img.shields.io/badge/load%20test-0%20errors-brightgreen">
  <img alt="Hackathon" src="https://img.shields.io/badge/NeuraHack-2026%20Final-0e3a5a">
</p>

<p align="center">
  <b>A control-room tool that tells a water utility which leak to investigate first, how sure it is, and why.</b>
</p>

---

## What problem does this solve?

City utilities lose a large share of their water before it is billed. Crews are few, and the signals are messy:
night flow drifts up, pressure sensors go quiet, billing batches distort meter readings, and citizens file
duplicate or vague complaints in Bangla, English and Banglish.

AquaSentinel pulls those signals together, ranks every district metering area (DMA), and shows the evidence
behind each rank. When data is late or contradictory, it **lowers its own confidence instead of guessing**.

> **Decision support only.** It never dispatches crews, changes billing, controls valves, or accuses anyone of
> theft. Every action is taken by a person and written to the audit log.

## What it does

| | |
|---|---|
| **Ingests** | DMA metrics, citizen reports, work orders, pressure events, crews, critical sites, landmarks. Bad rows are rejected and logged. |
| **Detects** | Several loss patterns: real leak, billing artifact, demand surge, leak plus surge, report-driven suspicion, stale data. |
| **Fuses** | Four intelligence roles feed one fusion policy that handles conflicts and emits a confidence and a `review_required` flag. |
| **Ranks** | Priority score with visible factors, SLA, nearby clinics and schools, and a crew-capacity limit. |
| **Tracks** | Cases with an owner and a status: assign, accept, on site, close or escalate, all audited. |
| **Survives failures** | Per-DMA degraded mode, fallback ranker, read-only cached snapshot when the database is down. |

## Architecture

```mermaid
flowchart LR
    A[CSV / JSON feeds<br/>scenario replays] --> B[Ingest<br/>schema validation<br/>reject + log]
    B --> C[(SQLite)]
    C --> D1[Temporal<br/>night-flow, CUSUM, baseline]
    C --> D2[Hydraulic<br/>pressure, work-order age]
    C --> D3[Citizen reports<br/>NLP, dedup, landmark to DMA]
    C --> D4[Impact ranker<br/>SLA, critical sites, crews]
    D1 --> F{Fusion policy<br/>conflict handling<br/>confidence + review flag}
    D2 --> F
    D3 --> F
    D4 --> F
    F --> G[Ranked queue<br/>+ explanations]
    G --> H[Operator UI<br/>cases and audit log]
    F -. metrics and logs .-> M[Prometheus / Grafana]
```

Full diagram: [`docs/architecture.svg`](docs/architecture.svg) · details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

### The four roles

| Role | What it looks at | Module |
|---|---|---|
| Temporal / NRW anomaly | Night flow and water balance against each DMA's own baseline, CUSUM drift, a learned pattern classifier | `intelligence/temporal.py`, `model.py` |
| Hydraulic / stress | Pressure feed status, pressure drops, how long work orders have been open | `intelligence/hydraulic.py` |
| Citizen reports | Language detection, duplicate merging, clustering, landmark to DMA mapping | `intelligence/reports.py` |
| Impact ranker | Priority score under SLA, critical-site and crew-capacity constraints | `intelligence/impact.py`, `ranker.py` |

The fusion layer lives in `intelligence/fusion.py`. Example: complaints spike while the meters stay flat, so it
goes **verify-first** and lowers hydraulic confidence instead of calling a leak.

## Quick start

### Option 1: Docker

```bash
git clone https://github.com/SameerAlSahab/AquaSentinel.git
cd AquaSentinel
docker compose up --build
```

Open **http://localhost:8000**. With Prometheus and Grafana as well:

```bash
docker compose --profile observability up --build
```

| Service | URL |
|---|---|
| Operator UI | http://localhost:8000 |
| Health / readiness | http://localhost:8000/health · http://localhost:8000/ready |
| Metrics | http://localhost:8000/metrics |
| API docs | http://localhost:8000/docs |
| Prometheus / Grafana | http://localhost:9090 · http://localhost:3000 |

### Option 2: plain Python, no Docker

```bash
git clone https://github.com/SameerAlSahab/AquaSentinel.git
cd AquaSentinel
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Windows: `python -m venv .venv`, then `.venv\Scripts\activate`, then the same `pip` and `uvicorn` lines.
Shortcut: `bash scripts/run_local.sh`.

Tested on Python 3.14 (Arch Linux) and 3.10 to 3.12. Keep `--workers 1`: the fusion snapshot, fault switches
and SQLite connection live in a single process.

**Check it is healthy:**

```bash
curl http://localhost:8000/ready
# {"ready": true, "checks": {... every role "up"}}
```

The first start loads the Data Pack, generates the labelled 28-day history, trains the classifier (about 2 s)
and runs the first fusion pass. No API keys are needed. Map tiles come from free public servers and the map
falls back to a plain grid if they are blocked.

## Demo scenarios

The organisers' scenarios A to E are replayable from the UI, the CLI or the API. Both **B and C** are ready, and
they can also run **together on the same baseline**.

| ID | Situation | What the platform does |
|---|---|---|
| A | Billing-cycle spike | Billed water jumps, inflow does not, so unaccounted water goes negative. Labelled **likely data error**, not a leak. |
| **B** | Report flood, flat meters | 10 complaints in 18 minutes merge into **1 problem**. Rule P1 applies: **verify reports first**, pressure confidence lowered, review required. Not called a leak. |
| **C** | Stale pressure feed | Per-DMA degraded mode. GUL-014 stale, MDP-007 offline, DHN-003 live. Last readings keep their original timestamps. Confidence capped at 0.55, review required. |
| D | Heat demand plus a real leak | **Several causes** narrative: check the leak part, the demand part needs no repair. |
| E | Work order closed, metrics normal | Case closed through the audit log, owner preserved, ranking refreshed. |

```bash
python scripts/cli.py apply B             # scenario B on the loaded baseline
python scripts/cli.py apply C             # scenario C
python scripts/cli.py replay B C          # reset, then B and C on the same baseline
python scripts/cli.py reset               # back to the original data
```

In the UI: **15 Test scenarios** has *Play B*, *Play C*, *Play B and C together* and *Start over*.
The step-by-step demo is in [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md).

## Using the operator UI

A numbered menu with a light and a dark theme.

| Today | Investigate | Work | System |
|---|---|---|---|
| 01 Overview | 04 Areas (DMAs) | 10 Cases | 13 Data intake |
| 02 Priority queue | 05 Leak signals | 11 Crews | 14 System health |
| 03 Map | 06 Water balance | 12 Audit log | 15 Test scenarios |
| | 07 Pressure | | |
| | 08 Complaints | | |
| | 09 Why this rank | | |

Each page and button is explained in [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md).


<p align="center">
  <img src="docs/screenshots/3.png" width="48%">
  <img src="docs/screenshots/2.png" width="48%">
</p>


## Resilience

On **14 System health**, the *Break something on purpose* switches turn parts of the system off while it keeps
running.

| Failure | Behaviour |
|---|---|
| One role down (temporal, hydraulic, reports) | Remaining roles are fused, and the gap is shown in the UI |
| ML classifier down | Rule-based fallback |
| Fusion down | Fallback ranker plus a manual-review flag |
| Database down | Cached snapshot, read-only UI |
| Stale or offline sensor | Only that DMA loses confidence, last readings are kept with their timestamps |
| Invalid input | Rejected and logged with the reason |

Low-confidence items require a person to confirm before a crew can be assigned. A busy crew needs an audited override.

## Tests, validation and load test

```bash
python -m pytest -q                                              # 21 tests
python scripts/cli.py validate                                   # offline check against ground_truth_tag
python scripts/loadtest.py --concurrency 5 10 25 --requests 300  # writes docs/LOAD_TEST_RESULTS.md
```

Measured on a laptop with a single worker (full report: [`docs/LOAD_TEST_RESULTS.md`](docs/LOAD_TEST_RESULTS.md)):

| Path | Concurrency | p50 | p95 | Errors |
|---|---|---|---|---|
| `GET /api/v1/queue` | 5 | 8 ms | 19 ms | 0 |
| `GET /api/v1/queue` | 25 | 47 ms | 202 ms | 0 |
| `GET /api/v1/explain/{dma}` | 5 | 8 ms | 11 ms | 0 |
| `POST /api/v1/fusion/run` (full recompute) | 5 | 587 ms | 616 ms | 0 |

The full recompute is serialized in one process by design, so its latency grows with concurrency. The operator
read paths stay fast.

**Validation caveat:** the pattern classifier matches all 5 tagged rows in the starter data. That is a small
sample, so it shows the pipeline behaves as intended and does not prove accuracy in general.
`ground_truth_tag` is used only for this offline check and never feeds the ranking.

Evidence files are in [`docs/evidence/`](docs/evidence/): test run, validation, metrics sample, system health,
rejected rows and an audit export.

## Data

All data is synthetic. The organisers' Data Pack is in [`data/Data_Pack/`](data/Data_Pack/), unchanged.
The starter metrics cover only a few days, so a deterministic **28-day history per DMA** is generated before each
DMA's first real row. Generated rows carry `origin='generated'` and are drawn hollow in the charts. Originals are
never modified. Method, assumptions and limits: [`docs/DATA_NOTE.md`](docs/DATA_NOTE.md).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `AUTO_LOAD_BASELINE` | `true` | Load the Data Pack when the database is empty |
| `RESET_ON_START` | `false` | Reload the baseline on every start (audit log is kept) |
| `BASELINE_DAYS` | `28` | Days of generated history per DMA |
| `GENERATOR_SEED` | `2026` | Seed for the history generator |
| `ADMIN_TOKEN` | unset | If set, write endpoints need the `X-Admin-Token` header |
| `CLOCK_OVERRIDE` | unset | Fixed operational clock, default follows the latest ingested event |
| `DATA_PACK_DIR`, `DB_PATH`, `LOG_DIR` | project paths | Storage locations |

Copy `.env.example` to `.env` for Docker Compose. No secrets are committed.

## Project layout

```
backend/app/
  main.py            FastAPI app: /api/v1, /health, /ready, /metrics, serves the UI
  engine.py          pipeline orchestration, cached snapshot, resilience
  ingest/            schema validation, loaders, history generator, scenario replay
  intelligence/      temporal, model, hydraulic, reports, impact, fusion, ranker, explain, validation
  services/cases.py  case state machine and append-only audit log
frontend/            operator UI (vanilla JS modules, Chart.js, Leaflet), no CDN needed
scripts/             cli.py, loadtest.py, run_local.sh / .bat
tests/               pytest suite
deploy/              Prometheus config, Grafana dashboard
docs/                architecture, intelligence, data note, responsible design, load test, demo script
data/Data_Pack/      organiser data
```

## Documentation

| Topic | File |
|---|---|
| Architecture and data flow | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Intelligence roles, fusion policy, validation | [`docs/INTELLIGENCE.md`](docs/INTELLIGENCE.md) |
| Data note | [`docs/DATA_NOTE.md`](docs/DATA_NOTE.md) |
| Responsible design and human-review boundaries | [`docs/RESPONSIBLE_DESIGN.md`](docs/RESPONSIBLE_DESIGN.md) |
| Observability and resilience | [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md) |
| Load test | [`docs/LOAD_TEST.md`](docs/LOAD_TEST.md) · [`docs/LOAD_TEST_RESULTS.md`](docs/LOAD_TEST_RESULTS.md) |
| Live demo script | [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) |
| Manual test plan | [`docs/MANUAL_TEST.md`](docs/MANUAL_TEST.md) |
| User guide | [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) |
| API reference | [`docs/API.md`](docs/API.md) · `/docs` when running |

## Limitations

- Synthetic data only. History before each DMA's first real row is generated, not observed.
- Map polygons exist for 2 of 8 DMAs. The others are drawn as approximate outlines and marked as such.
- No hydraulic simulation. Pressure is used as a stress and confidence signal, not a network model.
- The validation set is tiny, see the caveat above.
- Single process by design (SQLite and an in-memory snapshot), so it is not horizontally scaled.
- Docker Compose and plain Python are supported launch methods. There are no Kubernetes manifests.

## Team

Built by **Team <your team name>** for NSUCEC NeuraHack 2026.

- <member 1> · <member 2> · <member 3>

Repository: https://github.com/SameerAlSahab/AquaSentinel
