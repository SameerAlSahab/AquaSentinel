# AquaSentinel Command – Water Loss & Leak Prioritization Command Platform

**NSUCEC NeuraHack 2026 · Final** — a decision-support platform for a city water utility's control room.
It ingests imperfect DMA signals, runs **four intelligence roles plus a dedicated fusion policy layer**, ranks
investigation work under crew limits, supports human-owned cases with a full audit trail, and stays
**honest about uncertainty** when feeds are stale, missing or contradictory.

> Decision support only: the platform never dispatches crews, changes billing, controls valves or issues
> theft / illegal-use verdicts. Every dispatch is a human action recorded in the audit log.

---

## 1. Quick start (Docker – recommended)

Prerequisites: Docker Desktop (or Docker Engine) with Compose v2. CPU only; ~1 GB RAM.

```bash
cd neurahack-water-command
docker compose up --build          # app on http://localhost:8000
```

The first start loads `data/Data_Pack/samples/`, generates the labelled 28-day history, trains the pattern
classifier (~1–2 s) and runs the first fusion pass. Then open:

| What | URL |
|---|---|
| Operator UI | http://localhost:8000 |
| Liveness / readiness | http://localhost:8000/health · http://localhost:8000/ready |
| Prometheus metrics | http://localhost:8000/metrics |
| Interactive API docs | http://localhost:8000/docs |

**With Prometheus + Grafana** (optional observability profile):

```bash
docker compose --profile observability up --build
# Prometheus http://localhost:9090 · Grafana http://localhost:3000 (dashboard "AquaSentinel – Platform Observability")
```

**Confirm health:** `curl http://localhost:8000/ready` → `{"ready": true, ...}` with every role `"up"`.

## 2. Run without Docker (Python 3.10–3.12)

```bash
# macOS / Linux
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --workers 1

# Windows (PowerShell / cmd)
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Shortcuts: `scripts/run_local.sh` (macOS/Linux) or `scripts\run_local.bat` (Windows).
Keep `--workers 1`: the fusion snapshot, fault switches and SQLite connection live in one process.

**Offline venue?** Run `bash scripts/vendor_frontend.sh` (or `scripts/vendor_frontend.ps1`) once while online
to copy Chart.js and Leaflet into `frontend/vendor/`. Without them the UI still works (tables + schematic map).

## 3. Loading data and replaying scenarios

The Data Pack lives in `data/Data_Pack/` (unchanged copy of the organiser's pack). On first start the
baseline is loaded automatically. Scenarios can be replayed three ways:

| Way | How |
|---|---|
| UI | **Scenario Control** page → *Apply B*, *Apply C*, *Replay B + C on one baseline*, *Reset to baseline* |
| CLI (server running) | `python scripts/cli.py apply B` · `python scripts/cli.py replay B C` · `python scripts/cli.py reset` |
| CLI (no server) | `python scripts/cli.py --offline replay B C` |
| API | `POST /api/v1/scenarios/{A,B,C,D,E,holdout,invalid}/apply` · `POST /api/v1/scenarios/reset` · `POST /api/v1/scenarios/replay {"ids":["B","C"],"reset":true}` |

Inside Docker: `docker compose exec app python scripts/cli.py replay B C`.

Other CLI commands: `status`, `queue --top 8`, `explain DMA-DHN-003`, `validate`, `ingest <entity> <file.csv>`.

## 4. Tests, validation and load test

```bash
python -m pytest -q                                  # 20+ automated tests (ingest, scenarios A–E, workflow, resilience)
python scripts/cli.py validate                       # offline validation vs ground_truth_tag (evaluation only)
python scripts/loadtest.py --concurrency 5 10 25 --requests 300   # writes docs/LOAD_TEST_RESULTS.md
```

In Docker: `docker compose exec app python -m pytest -q -p no:cacheprovider` and
`docker compose exec app python scripts/loadtest.py`.

## 5. Two-minute demo path (judge picks B or C)

See **docs/DEMO_SCRIPT.md** for the full script. Short version:

1. **Scenario Control → Reset to baseline.** Expected queue: GUL-014 near the top (night flow about +18 %, report
   cluster, WO-8831 open about 13 d, clinic nearby) and MDP-007 (demand surge + suspected loss).
2. **Scenario B → Apply.** DHN-003 becomes *Verification-first*: 10 reports in 18 min → **1 incident**
   (4 explicit + 5 similarity duplicates), metrics flat → policy **P1 REPORTS_WITHOUT_SCADA**, hydraulic confidence
   ×0.7, review required, no leak declared. Open **Explain** → Bangla alert + fusion waterfall.
3. **Scenario C → Apply** (or *Replay B + C*). Purple **degraded banner**; GUL-014 stale since 14:32Z, MDP-007 offline,
   DHN-003 live; last-known values and original timestamps kept; confidence capped ≤ 0.55, review required.
4. **Case flow:** open GUL-014's case → *Assign crew…* (CREW-N1 suggested) → Acknowledge → Start → Resolve. Audit
   timeline shows every step. **Scenario E** closes WO-8831 and resolves the case through the audit log.
5. **System Health → fault switches:** turn off the hydraulic role, the model, the fusion layer or the DB and watch
   the platform degrade safely.

## 6. Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `AUTO_LOAD_BASELINE` | `true` | Load the Data Pack when the database is empty |
| `RESET_ON_START` | `false` | Reload the baseline on every start (audit log is kept) |
| `BASELINE_DAYS` | `28` | Days of generated history per DMA |
| `GENERATOR_SEED` | `2026` | Deterministic generator seed |
| `ADMIN_TOKEN` | *(unset)* | If set, mutating endpoints need header `X-Admin-Token` (enter it in the UI ⚙ settings) |
| `CLOCK_OVERRIDE` | *(unset)* | Fixed operational clock; default follows the latest ingested event |
| `DATA_PACK_DIR`, `DB_PATH`, `LOG_DIR` | project paths | Storage locations |

Copy `.env.example` to `.env` to change them for Docker Compose.

## 7. Repository map

```
backend/app/
  main.py               FastAPI app: /api/v1, /health, /ready, /metrics, static UI
  engine.py             pipeline orchestrator + cached snapshot + resilience
  ingest/               validators (JSON schemas), loaders, history generator, scenario replay
  intelligence/         temporal.py, model.py, hydraulic.py, reports.py, impact.py,
                        fusion.py, ranker.py, explain.py, validation.py
  services/cases.py     case state machine + append-only audit log
frontend/               operator UI (vanilla ES modules, Chart.js, Leaflet) – 18 views
scripts/                cli.py, loadtest.py, run_local.*, vendor_frontend.*
tests/                  pytest suite
deploy/                 Prometheus scrape config, Grafana provisioning + dashboard
docs/                   architecture, data note, responsible design, intelligence, load test, demo script
data/Data_Pack/         organiser data (unchanged)
```

## 8. Documentation index

| Deliverable | File |
|---|---|
| Architecture diagram (ingest → roles → fusion → app → monitoring) | `docs/ARCHITECTURE.md`, `docs/architecture.svg` |
| Intelligence roles, fusion policy, validation approach | `docs/INTELLIGENCE.md` |
| Data note (augmentation, assumptions, limitations) | `docs/DATA_NOTE.md` |
| Responsible-design note (human review boundaries) | `docs/RESPONSIBLE_DESIGN.md` |
| Observability & resilience evidence | `docs/OBSERVABILITY.md` |
| Load-test method (+ generated results) | `docs/LOAD_TEST.md`, `docs/LOAD_TEST_RESULTS.md` (after running) |
| Live demo script (B and C) | `docs/DEMO_SCRIPT.md` |
| API reference | `docs/API.md` and `/docs` |
