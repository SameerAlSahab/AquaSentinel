"""Offline validation – the ONLY place ground_truth_tag is read.

Each tagged metric row is classified against its own trailing baseline by the rule engine and the
ML classifier, and compared with the tag. Production ranking (load_snapshot / fusion) never selects
the ground_truth_tag column.
"""
from __future__ import annotations

from collections import Counter

from ..db import db
from . import temporal
from .common import load_snapshot
from .model import model

TAG_EXPECT = {
    "physical_leak_onset": {"physical_leak", "leak_and_surge"},
    "billing_batch_artifact": {"billing_artifact"},
    "heat_demand_surge": {"demand_surge", "leak_and_surge"},
    "ok": {"normal", "watch"},
}


def run_validation() -> dict:
    snap = load_snapshot()
    tagged = db.query("SELECT dma_id, ts, ground_truth_tag, origin FROM dma_metrics "
                      "WHERE ground_truth_tag IS NOT NULL AND ground_truth_tag != ''")
    tag_map = {(r["dma_id"], r["ts"]): r for r in tagged}
    rows = []
    for dma_id, mrows in snap.metrics.items():
        for h in temporal.classify_history(mrows, use_model=model.available):
            tag_row = tag_map.get((dma_id, h["ts"]))
            if not tag_row:
                continue
            tag = tag_row["ground_truth_tag"]
            expected = TAG_EXPECT.get(tag)
            rows.append({
                "dma_id": dma_id, "ts": h["ts"], "origin": tag_row["origin"], "ground_truth_tag": tag,
                "expected_patterns": sorted(expected) if expected else None,
                "rule_pattern": h["rule_pattern"], "model_pattern": h["model_pattern"],
                "rule_correct": (h["rule_pattern"] in expected) if expected else None,
                "model_correct": (h["model_pattern"] in expected) if expected and h["model_pattern"] else None,
            })
    scored_rule = [r for r in rows if r["rule_correct"] is not None]
    scored_model = [r for r in rows if r["model_correct"] is not None]
    return {
        "note": "ground_truth_tag is used here for offline validation only; it is never a ranking feature.",
        "tagged_rows_in_scope": len(rows),
        "rule_accuracy": round(sum(r["rule_correct"] for r in scored_rule) / len(scored_rule), 3) if scored_rule else None,
        "model_accuracy": round(sum(r["model_correct"] for r in scored_model) / len(scored_model), 3) if scored_model else None,
        "by_tag": dict(Counter(r["ground_truth_tag"] for r in rows)),
        "rows": sorted(rows, key=lambda r: (r["dma_id"], r["ts"])),
        "model_card": model.card(),
        "limitations": [
            "Very few tagged rows (≈10 with all scenarios applied) – accuracy figures are indicative only.",
            "Scenario D tags mark the PRIMARY cause; a 'heat_demand_surge' row that also carries a leak is "
            "accepted when classified as leak_and_surge.",
            "Holdout rows carry consumption/inflow forward (flagged estimated), so only night flow is informative.",
        ],
    }
