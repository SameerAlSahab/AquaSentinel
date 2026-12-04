#!/usr/bin/env python3
"""AquaSentinel command-line tool – scenario replay, queue inspection, validation.

By default it talks to a running API (http://localhost:8000). Use --offline to run the pipeline
in-process against the same SQLite database (no server needed).

Examples
  python scripts/cli.py status
  python scripts/cli.py reset
  python scripts/cli.py apply B
  python scripts/cli.py replay B C          # reset, then B and C on the same baseline
  python scripts/cli.py queue --top 8
  python scripts/cli.py explain DMA-DHN-003
  python scripts/cli.py validate
  python scripts/cli.py ingest dma_metrics path/to/file.csv
  python scripts/cli.py --offline replay B C
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


# ------------------------------------------------------------------ HTTP mode
class Api:
    def __init__(self, base: str, token: str | None):
        self.base = base.rstrip("/")
        self.token = token

    def call(self, method: str, path: str, body: dict | None = None) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if self.token:
            req.add_header("X-Admin-Token", self.token)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode() or "{}")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")
            raise SystemExit(f"HTTP {exc.code} {path}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise SystemExit(f"Cannot reach {self.base} ({exc.reason}). Is the server running? "
                             f"Use --offline to run in-process.") from exc


# ------------------------------------------------------------------ offline mode
class Offline:
    def __init__(self):
        from backend.app.db import db
        from backend.app.engine import engine
        from backend.app.ingest import scenarios
        from backend.app.intelligence.model import model
        from backend.app.logging_setup import setup_logging

        setup_logging()
        db.connect()
        model.train()
        if db.is_empty():
            scenarios.load_baseline(reset=True)
        self.engine, self.scenarios = engine, scenarios
        self.engine.run("cli")

    def call(self, method: str, path: str, body: dict | None = None) -> dict:
        from backend.app.intelligence.validation import run_validation
        s = self.engine.snapshot
        if path == "/api/v1/scenarios/reset":
            self.scenarios.load_baseline(reset=True)
            s = self.engine.run("cli:reset")
            return {"data_clock": s["data_clock"], "after": _digest(s)}
        if path.startswith("/api/v1/scenarios/") and path.endswith("/apply"):
            sid = path.split("/")[-2]
            res = self.scenarios.apply_scenario(sid)
            s = self.engine.run(f"cli:scenario:{sid}")
            return {**res, "data_clock": s["data_clock"], "after": _digest(s)}
        if path == "/api/v1/queue":
            return {"items": s["queue"], "data_clock": s["data_clock"], "mode": s["mode"]}
        if path.startswith("/api/v1/explain/"):
            dma = path.rsplit("/", 1)[-1]
            item = next((q for q in s["queue"] if q["dma_id"] == dma), None)
            return {"item": item, "explanation": (item or {}).get("explanation")}
        if path == "/api/v1/validation":
            return run_validation()
        if path == "/api/v1/meta":
            return {"data_clock": s["data_clock"], "mode": s["mode"], "applied_scenarios": s["applied_scenarios"],
                    "global_ingest_status": s["global_ingest_status"], "roles": s["roles"]}
        raise SystemExit(f"{path} not supported offline")


def _digest(s: dict) -> list[dict]:
    return [{"rank": q["rank"], "dma_id": q["dma_id"], "priority_score": q["priority_score"], "lane": q["lane"],
             "confidence": q["confidence"], "review_required": q["review_required"], "headline": q["headline"]}
            for q in s["queue"]]


def print_queue(items: list[dict], top: int) -> None:
    print(f"{'#':>2}  {'DMA':<12} {'prio':>5}  {'lane':<15} {'conf':>5}  {'review':<6}  headline")
    for q in items[:top]:
        print(f"{q['rank']:>2}  {q['dma_id']:<12} {q['priority_score']:>5.1f}  {q['lane']:<15} "
              f"{q['confidence']:>5.2f}  {'YES' if q['review_required'] else 'no':<6}  {q['headline']}")


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):  # Bangla output on Windows consoles
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):
            pass
    parser = argparse.ArgumentParser(description="AquaSentinel CLI")
    parser.add_argument("--api", default=os.getenv("AQS_API", "http://localhost:8000"))
    parser.add_argument("--token", default=os.getenv("ADMIN_TOKEN"))
    parser.add_argument("--offline", action="store_true", help="run in-process without the API server")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    sub.add_parser("reset")
    p_apply = sub.add_parser("apply")
    p_apply.add_argument("scenario", help="A|B|C|D|E|holdout|invalid")
    p_replay = sub.add_parser("replay")
    p_replay.add_argument("scenarios", nargs="+")
    p_replay.add_argument("--no-reset", action="store_true")
    p_queue = sub.add_parser("queue")
    p_queue.add_argument("--top", type=int, default=8)
    p_explain = sub.add_parser("explain")
    p_explain.add_argument("dma_id")
    sub.add_parser("validate")
    p_ingest = sub.add_parser("ingest")
    p_ingest.add_argument("entity")
    p_ingest.add_argument("path")
    args = parser.parse_args()

    client = Offline() if args.offline else Api(args.api, args.token)

    if args.cmd == "status":
        print(json.dumps(client.call("GET", "/api/v1/meta"), indent=2, ensure_ascii=False))
    elif args.cmd == "reset":
        res = client.call("POST", "/api/v1/scenarios/reset")
        print(f"Baseline reloaded. Data clock {res['data_clock']}")
        print_queue(res["after"], 8)
    elif args.cmd == "apply":
        res = client.call("POST", f"/api/v1/scenarios/{args.scenario}/apply")
        print(f"Scenario {res['scenario']} – {res['title']}\nExpected: {res['expected']}\nData clock {res['data_clock']}")
        print_queue(res["after"], 8)
    elif args.cmd == "replay":
        if not args.no_reset:
            client.call("POST", "/api/v1/scenarios/reset")
        res = None
        for sid in args.scenarios:
            res = client.call("POST", f"/api/v1/scenarios/{sid}/apply")
            print(f"applied {res['scenario']}: {res['title']}")
        if res:
            print(f"Data clock {res['data_clock']}")
            print_queue(res["after"], 8)
    elif args.cmd == "queue":
        res = client.call("GET", "/api/v1/queue")
        print(f"Data clock {res['data_clock']} | mode {res.get('mode')}")
        print_queue(res["items"], args.top)
    elif args.cmd == "explain":
        res = client.call("GET", f"/api/v1/explain/{args.dma_id}")
        exp = res.get("explanation") or {}
        print(exp.get("card_en", "n/a"))
        print()
        print(exp.get("alert_bn", ""))
    elif args.cmd == "validate":
        res = client.call("GET", "/api/v1/validation")
        print(f"tagged rows: {res['tagged_rows_in_scope']} | rule accuracy {res['rule_accuracy']} | "
              f"model accuracy {res['model_accuracy']}")
        for r in res["rows"]:
            print(f"  {r['dma_id']} {r['ts']} tag={r['ground_truth_tag']:<24} rule={r['rule_pattern']:<17} "
                  f"model={r['model_pattern']}")
    elif args.cmd == "ingest":
        if args.offline:
            from backend.app.ingest.loaders import ingest_csv_file
            print(json.dumps(ingest_csv_file(args.entity, Path(args.path), origin="cli").to_dict(), indent=2))
        else:
            boundary = "----aqs-cli-boundary"
            content = Path(args.path).read_bytes()
            body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{Path(args.path).name}\"\r\n"
                    f"Content-Type: text/csv\r\n\r\n").encode() + content + f"\r\n--{boundary}--\r\n".encode()
            req = urllib.request.Request(f"{args.api.rstrip('/')}/api/v1/ingest/{args.entity}?origin=cli", data=body,
                                         method="POST")
            req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
            if args.token:
                req.add_header("X-Admin-Token", args.token)
            with urllib.request.urlopen(req, timeout=60) as resp:
                print(json.dumps(json.loads(resp.read().decode()), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
