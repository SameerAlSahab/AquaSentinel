#!/usr/bin/env python3
"""Load test for the prioritisation API.

Paths tested (problem statement section 11 – "one meaningful path"):
  1. GET  /api/v1/queue            ranked investigation queue (cached fusion snapshot) – operator hot path
  2. GET  /api/v1/explain/{dma}    evidence + explanation for the top item
  3. POST /api/v1/fusion/run       full recompute: 4 roles + fusion + allocation + case sync

For each path and each concurrency level it reports throughput, p50/p90/p95/p99/max latency and error rate,
and writes docs/load_test_results.json + docs/LOAD_TEST_RESULTS.md.

Usage
  python scripts/loadtest.py                                   # default: http://localhost:8000
  python scripts/loadtest.py --base http://localhost:8000 --concurrency 5 10 25 --requests 300
"""
from __future__ import annotations

import argparse
import asyncio
import json
import platform
import statistics
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]


def pct(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round(q * (len(ordered) - 1)))))
    return round(ordered[idx], 2)


async def run_level(client: httpx.AsyncClient, method: str, path: str, concurrency: int, total: int) -> dict:
    latencies: list[float] = []
    errors: dict[str, int] = {}
    counter = {"next": 0}

    async def worker():
        while True:
            if counter["next"] >= total:
                return
            counter["next"] += 1
            start = time.perf_counter()
            try:
                resp = await client.request(method, path)
                elapsed = (time.perf_counter() - start) * 1000
                if resp.status_code >= 400:
                    errors[str(resp.status_code)] = errors.get(str(resp.status_code), 0) + 1
                else:
                    latencies.append(elapsed)
            except Exception as exc:  # network error / timeout
                errors[type(exc).__name__] = errors.get(type(exc).__name__, 0) + 1

    wall = time.perf_counter()
    await asyncio.gather(*(worker() for _ in range(concurrency)))
    wall = time.perf_counter() - wall
    n_err = sum(errors.values())
    return {
        "method": method, "path": path, "concurrency": concurrency, "requests": total,
        "ok": len(latencies), "errors": n_err, "error_rate": round(n_err / total, 4) if total else 0.0,
        "error_breakdown": errors, "duration_s": round(wall, 3),
        "throughput_rps": round(total / wall, 1) if wall else 0.0,
        "p50_ms": pct(latencies, 0.50), "p90_ms": pct(latencies, 0.90), "p95_ms": pct(latencies, 0.95),
        "p99_ms": pct(latencies, 0.99), "max_ms": round(max(latencies), 2) if latencies else 0.0,
        "mean_ms": round(statistics.mean(latencies), 2) if latencies else 0.0,
    }


async def main_async(args) -> dict:
    results = []
    async with httpx.AsyncClient(base_url=args.base, timeout=args.timeout) as client:
        health = await client.get("/health")
        health.raise_for_status()
        queue = (await client.get("/api/v1/queue")).json()
        top = queue["items"][0]["dma_id"] if queue.get("items") else "DMA-GUL-014"
        paths = [("GET", "/api/v1/queue"), ("GET", f"/api/v1/explain/{top}"), ("POST", "/api/v1/fusion/run")]
        for method, path in paths:
            await client.request(method, path)  # warm-up
            for conc in args.concurrency:
                total = args.requests if method == "GET" else max(20, args.requests // 5)
                res = await run_level(client, method, path, conc, total)
                results.append(res)
                print(f"{method:<4} {path:<32} c={conc:<3} n={total:<4} rps={res['throughput_rps']:<7} "
                      f"p50={res['p50_ms']:<7} p95={res['p95_ms']:<7} p99={res['p99_ms']:<7} "
                      f"errors={res['errors']} ({res['error_rate']:.1%})")
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "target": args.base, "python": platform.python_version(), "machine": platform.platform(),
        "processor": platform.processor() or platform.machine(), "results": results,
    }


def write_reports(report: dict) -> None:
    docs = ROOT / "docs"
    docs.mkdir(exist_ok=True)
    (docs / "load_test_results.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    lines = [
        "# Load-test results (generated)", "",
        f"* Generated: {report['generated_at']}",
        f"* Target: `{report['target']}`  |  Python {report['python']}  |  {report['machine']}", "",
        "| Method | Path | Concurrency | Requests | Throughput (req/s) | p50 ms | p95 ms | p99 ms | max ms | Errors |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in report["results"]:
        lines.append(f"| {r['method']} | `{r['path']}` | {r['concurrency']} | {r['requests']} | {r['throughput_rps']} | "
                     f"{r['p50_ms']} | {r['p95_ms']} | {r['p99_ms']} | {r['max_ms']} | "
                     f"{r['errors']} ({r['error_rate']:.1%}) |")
    lines += ["", "Method: see docs/LOAD_TEST.md."]
    (docs / "LOAD_TEST_RESULTS.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {docs / 'LOAD_TEST_RESULTS.md'} and {docs / 'load_test_results.json'}")


def main() -> None:
    parser = argparse.ArgumentParser(description="AquaSentinel load test")
    parser.add_argument("--base", default="http://localhost:8000")
    parser.add_argument("--concurrency", type=int, nargs="+", default=[5, 10, 25])
    parser.add_argument("--requests", type=int, default=300)
    parser.add_argument("--timeout", type=float, default=30.0)
    args = parser.parse_args()
    report = asyncio.run(main_async(args))
    write_reports(report)


if __name__ == "__main__":
    main()
