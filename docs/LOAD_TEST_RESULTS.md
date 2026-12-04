# Load-test results (generated)

* Generated: 2026-12-04T11:46:08+00:00
* Target: `http://localhost:8000`  |  Python 3.14.10  |  Linux-7.3.6-arch1-2-x86_64-with-glibc2.44

| Method | Path | Concurrency | Requests | Throughput (req/s) | p50 ms | p95 ms | p99 ms | max ms | Errors |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| GET | `/api/v1/queue` | 5 | 300 | 485.1 | 8.12 | 18.78 | 47.83 | 83.42 | 0 (0.0%) |
| GET | `/api/v1/queue` | 10 | 300 | 367.7 | 14.69 | 101.55 | 163.32 | 226.85 | 0 (0.0%) |
| GET | `/api/v1/queue` | 25 | 300 | 345.4 | 46.56 | 202.17 | 331.38 | 359.79 | 0 (0.0%) |
| GET | `/api/v1/explain/DMA-GUL-014` | 5 | 300 | 358.2 | 7.93 | 10.96 | 11.43 | 835.85 | 0 (0.0%) |
| GET | `/api/v1/explain/DMA-GUL-014` | 10 | 300 | 329.7 | 17.08 | 63.77 | 78.94 | 125.59 | 0 (0.0%) |
| GET | `/api/v1/explain/DMA-GUL-014` | 25 | 300 | 318.6 | 55.88 | 190.17 | 325.07 | 809.39 | 0 (0.0%) |
| POST | `/api/v1/fusion/run` | 5 | 60 | 8.5 | 587.0 | 616.12 | 622.37 | 622.96 | 0 (0.0%) |
| POST | `/api/v1/fusion/run` | 10 | 60 | 8.4 | 1196.0 | 1215.7 | 1217.31 | 1220.62 | 0 (0.0%) |
| POST | `/api/v1/fusion/run` | 25 | 60 | 8.3 | 2953.64 | 3052.16 | 3076.89 | 3126.75 | 0 (0.0%) |

Method: see docs/LOAD_TEST.md.

**Reading the results:** the operator read paths (`/queue`, `/explain`) stay under about 200 ms at p95 with 0 errors at 25 concurrent users. `POST /fusion/run` is a full recompute serialized by an engine lock on purpose, so its latency grows with concurrency. In production, recompute would be triggered by ingest, not by users.
