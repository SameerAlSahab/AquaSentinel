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

**Charts and map libraries are bundled.** Chart.js 4.4.1 and Leaflet 1.9.4 ship in `frontend/vendor/`, so they
load without any CDN (jsDelivr, unpkg and cdnjs are only backups).

**Map background (no API key needed).** The map tries free tile servers in this order and moves on by itself
if one shows nothing within 6 s: Esri grey canvas → CARTO → Stadia/Stamen toner (only on `localhost`/`127.0.0.1`)
→ Esri streets → Esri topographic → OpenStreetMap → OSM Germany → OSM France → Humanitarian (HOT) → CyclOSM →
OpenTopoMap → ÖPNVKarte. The line above the map says which one is in use. Use the **Map tiles** picker to choose
one by hand (remembered in this browser), or *None* for outlines only. If every server is blocked, the areas are
still drawn on a plain grid; the ranking never depends on the map background.

**Font.** The UI uses a monospace "code" font. It prefers a locally installed Nerd Font, so for the exact look
offline install one (Arch: `sudo pacman -S ttf-jetbrains-mono-nerd`). Otherwise it loads JetBrains Mono from
Google Fonts, and falls back to the system monospace font. Bangla uses Noto Sans Bengali.

## Using the screen

Black-and-white control-room UI with a **Light / Dark** switch in the top bar. The menu is numbered 01–15:

| Today | Investigate | Work | System |
|---|---|---|---|
| 01 Overview · 02 Priority queue · 03 Map | 04 Areas · 05 Leak signals · 06 Water balance · 07 Pressure · 08 Complaints · 09 Why this rank | 10 Cases · 11 Crews · 12 Audit log | 13 Data intake · 14 System health · 15 Test scenarios |

**docs/USER_GUIDE.md** explains every page, button and group label.

## 3. Loading data and replaying scenarios

The Data Pack lives in `data/Data_Pack/` (unchanged copy of the organiser's pack). On first start the
baseline is loaded automatically. Scenarios can be replayed three ways:

| Way | How |
|---|---|
| UI | **15 Test scenarios** → *Play B*, *Play C*, *Play B and C together*, *Start over (reload data)* |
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

1. **15 Test scenarios → Start over.** Expected queue: GUL-014 near the top (night flow about +18 %, complaint
   cluster, WO-8831 open about 13 d, clinic nearby) and MDP-007 (demand surge + suspected loss).
2. **Play B.** DHN-003 goes to *Verify reports first*: 10 complaints in 18 min → **1 problem**
   (4 marked + 5 found repeats), meters normal → rule **P1 (complaints, but the meters look normal)**, pressure
   confidence lowered, review required, not called a leak. Press **Why** → Bangla alert + evidence chart.
3. **Play C** (or *Play B and C together*). Striped **late-data banner**; GUL-014 late since 14:32Z, MDP-007 offline,
   DHN-003 live; last readings and their original times kept; confidence capped ≤ 0.55, review required.
4. **Case:** open GUL-014's case → *Assign a crew* (CREW-N1 suggested) → *Crew accepts* → *Start on site* →
   *Close case*. The case history shows every step. **Play E** closes WO-8831 and the case through the audit log.
5. **14 System health → Break something on purpose:** turn off the pressure check, the model, the main ranking or
   the database and watch the system cope.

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
frontend/               operator UI (vanilla ES modules, Chart.js, Leaflet) – 15 numbered pages, light/dark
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
| Manual test plan (35 checks, fill-in results) | `docs/MANUAL_TEST.md` |
| User guide – what every page and button does | `docs/USER_GUIDE.md` |
| API reference | `docs/API.md` and `/docs` |
