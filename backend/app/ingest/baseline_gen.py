"""Synthetic history generator (labelled) – extends the 1–4 day starter series to a
multi-week baseline per DMA.

Method (also in docs/DATA_NOTE.md):
  * Anchor = the earliest ORIGINAL daily row of the DMA (assumed pre-incident state).
  * For each of the BASELINE_DAYS days *before* the anchor (never overlapping originals):
      consumption = anchor_consumption normalised for weekday x (1 + weekly + N(0, 1.2%))
                    weekly: Friday -1.0 %, Saturday -0.5 % (Bangladesh weekend)
      apparent loss = anchor_loss x (1 + N(0, 6%))        (stays small and steady, README)
      inflow      = consumption + apparent loss
      night flow  = anchor_night_flow x (1 + N(0, 2.2%)), capped < inflow/24 (README invariant)
  * Deterministic: seed = GENERATOR_SEED + crc32(dma_id).
  * Rows are stored with origin='generated' and source='generator:<version> seed=..';
    data_quality_flags=['ok']; ground_truth_tag empty. Original rows are never modified.
"""
from __future__ import annotations

import random
import zlib
from datetime import timedelta

from .. import config
from ..db import db
from .loaders import BatchResult, ingest_rows
from .validators import iso, parse_ts

WEEKLY = {4: -0.010, 5: -0.005}  # Friday, Saturday


def _weekly(dt) -> float:
    return WEEKLY.get(dt.weekday(), 0.0)


def generate_history(days: int | None = None, seed: int | None = None) -> BatchResult:
    days = days or config.BASELINE_DAYS
    seed = config.GENERATOR_SEED if seed is None else seed
    rows: list[dict] = []
    for dma in db.query("SELECT dma_id FROM dma_master ORDER BY dma_id"):
        dma_id = dma["dma_id"]
        originals = db.query(
            "SELECT * FROM dma_metrics WHERE dma_id=? AND origin='original' ORDER BY ts", (dma_id,)
        )
        daily = [r for r in originals if str(r["ts"]).endswith("T00:00:00Z")]
        if not daily:
            continue
        anchor = daily[0]
        anchor_ts = parse_ts(anchor["ts"])
        a_cons = float(anchor["metered_consumption_kl"])
        a_nf = float(anchor["night_flow_kl_h"])
        a_in = float(anchor["inflow_kl"]) if anchor["inflow_kl"] is not None else a_cons * 1.03
        a_loss = max(a_in - a_cons, 0.01 * a_in)
        base_cons = a_cons / (1.0 + _weekly(anchor_ts))
        rng = random.Random(seed + zlib.crc32(dma_id.encode("utf-8")))
        for k in range(days, 0, -1):
            ts = anchor_ts - timedelta(days=k)
            cons = base_cons * (1.0 + _weekly(ts) + rng.gauss(0.0, 0.012))
            loss = max(a_loss * (1.0 + rng.gauss(0.0, 0.06)), 0.2 * a_loss)
            inflow = cons + loss
            night = a_nf * (1.0 + rng.gauss(0.0, 0.022))
            night = min(night, 0.95 * inflow / 24.0)
            rows.append({
                "dma_id": dma_id,
                "ts": iso(ts),
                "metered_consumption_kl": f"{cons:.1f}",
                "night_flow_kl_h": f"{night:.2f}",
                "inflow_kl": f"{inflow:.1f}",
                "data_quality_flags": "ok",
                "ground_truth_tag": "",
            })
    source = f"generator:{config.GENERATOR_VERSION} seed={seed} days={days}"
    return ingest_rows("dma_metrics", rows, source=source, origin="generated")
