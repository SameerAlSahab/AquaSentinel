# Load-test method

## Path under test

The **prioritisation API** – the path the control room depends on:

1. `GET /api/v1/queue` – ranked investigation queue with factors and evidence (served from the cached fusion
   snapshot; this is what every operator screen polls).
2. `GET /api/v1/explain/{top DMA}` – evidence and explanation for the rank-1 item.
3. `POST /api/v1/fusion/run` – full recompute: snapshot load, four roles (including RandomForest inference and
   TF-IDF dedup), fusion, allocation, explanations, case sync and persistence.

## Method

* Tool: `scripts/loadtest.py` (Python `asyncio` + `httpx`), closed-loop workers.
* Concurrency levels: 5, 10 and 25 workers (modest concurrency, as required).
* Requests: 300 per level for GET paths; 60 per level for the recompute path (it does real work and is serialised by design).
* Warm-up request per path before measuring.
* Reported per path and level: throughput (req/s), p50 / p90 / p95 / p99 / max latency, mean, error count and rate
  (any HTTP ≥ 400 or network error counts as an error).
* Output: `docs/LOAD_TEST_RESULTS.md` and `docs/load_test_results.json` (with Python version and machine info).

## How to run

```bash
# server running (Docker or local)
python scripts/loadtest.py --base http://localhost:8000 --concurrency 5 10 25 --requests 300
# inside the container
docker compose exec app python scripts/loadtest.py
```

Run it after `Reset to baseline` (or after replaying B + C to test with a bigger report set). While it runs,
the Grafana dashboard and the 14 System health page show request rate and p95 latency live.

## Interpreting the result

* `GET /api/v1/queue` should stay fast and error-free at all levels because it reads the cached snapshot.
* `POST /api/v1/fusion/run` latency grows roughly linearly with concurrency: runs are serialised by an engine
  lock so that two recomputes never interleave writes to cases. This is deliberate (consistency over
  throughput); in production, recompute is event-driven (on ingest), not user-driven.
* A non-zero error rate is a finding to report, not to hide.

Results from the final run are in `docs/LOAD_TEST_RESULTS.md` (0 errors at 5, 10 and 25 concurrent users).
