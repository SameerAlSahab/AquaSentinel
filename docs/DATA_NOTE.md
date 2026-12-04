# Data note – ingestion, augmentation, assumptions, limitations

All data is synthetic (organiser Data Pack). No real customer data or PII is used. Generated records are
always labelled and stored separately from original records, which are never modified.

## 1. Sources ingested

| Source | Entity / handling |
|---|---|
| `samples/dma_master.csv` | DMAs (pattern `DMA-XXX-000` enforced by schema) |
| `samples/dma_metrics.csv` | Daily metrics, `origin=original` (17 rows) |
| `samples/citizen_reports.csv` | Reports (BN / EN / Banglish) |
| `samples/work_orders.csv` | Work orders (`null` literal → NULL) |
| `samples/pressure_events.csv` | Pressure events; initial sensor states derived from them |
| `samples/critical_sites.csv`, `crews.csv`, `landmark_gazetteer.csv` | Reference data (upsert) |
| `samples/dma_boundaries.geojson` | Polygons for 2 of 8 DMAs |
| `samples/invalid_ingest.csv` | Run separately (Scenario `invalid`): all 6 rows rejected and logged |
| `samples/holdout_injection.csv` | Optional self-test (Scenario `holdout`) |
| `scenarios/*` | Replays A–E |

## 2. Ingest pipeline and quirk handling

1. **Coercion** – blank, `null`, `none`, `nan` → NULL; numbers, integers and timestamps parsed strictly
   (ISO-8601 with explicit zone, normalised to `YYYY-MM-DDTHH:MM:SSZ`).
2. **`data_quality_flags`** – string in CSV, array in the schema: split on `|` and validated against the enum
   (`ok, estimated, stale, interpolated, billing_batch`). Unknown flags reject the row.
3. **Schema validation** – each row is validated against the organiser's JSON schema (Draft 2020-12).
4. **Semantic rules** (schema extensions, documented):
   * DMA references must exist in `dma_master` (reject).
   * `ts_end ≥ ts_start`, `shift_end > shift_start` (reject).
   * Report `dma_id_hint` not in master → ignored with a warning (the report is kept and its DMA inferred).
   * Report lat/lon outside a Dhaka bounding box, or only one of the two present → location dropped (warning).
   * Night flow × 24 ≥ inflow → warning (README invariant).
   * Closed work order without `closed_at` → warning.
5. **Duplicates** – observations are insert-only: an identical re-delivery is counted as a duplicate; a
   conflicting record with the same key (`dma_id`+`ts`, `report_id`, `wo_id`, `event_id`) is **rejected** so
   originals are never overwritten. Reference tables are upserted. Re-applying a scenario is therefore idempotent.
6. **Rejections** – stored in `ingest_rejections` with reasons and a redacted copy of the raw row (free text
   removed), and logged as `ingest.reject` JSON events. Batches are listed on the *Data Ingestion* page.

Expected result of `invalid_ingest.csv`: 6 / 6 rejected — negative consumption (`minimum 0`), unparsable
timestamp, unknown DMA `DMA-XXX-999`, unknown flag `unknown_flag`, non-numeric `abc`, missing `dma_id`.

## 3. History extension (required by section 12)

Starter metrics cover 4 days for three DMAs and 1 day for five. Temporal baselines need weeks, so
`ingest/baseline_gen.py` (version `history-gen-1.0.0`) generates **28 days per DMA before its first original
row** (224 rows in total):

* **Anchor** = earliest original daily row of each DMA, assumed to be the pre-incident state
  (for GUL-014, DHN-003 and MDP-007 that is 2025-11-28; for the others 2025-12-01).
* Consumption = anchor consumption normalised for weekday × (1 + weekly effect + N(0, 1.2 %)),
  weekly effect Friday −1.0 %, Saturday −0.5 % (Bangladesh weekend).
* Apparent loss = anchor loss × (1 + N(0, 6 %)), floored at 20 % of the anchor loss — "small and steady".
* Inflow = consumption + apparent loss.
* Night flow = anchor night flow × (1 + N(0, 2.2 %)), capped at 95 % of inflow / 24.
* Deterministic: `random.Random(GENERATOR_SEED + crc32(dma_id))`, default seed 2026.
* Labelling: `origin='generated'`, `source='generator:history-gen-1.0.0 seed=2026 days=28'`, flags `ok`,
  empty `ground_truth_tag`. UI charts draw generated points hollow; the *Data Ingestion* page shows
  original / generated / scenario row counts per DMA.

**Effect on confidence:** the temporal role multiplies its reliability by 0.75–0.92 depending on how many of
the baseline days are real. DMAs whose baseline rests on a single observed day carry an explicit caveat.

## 4. Other derived / generated data

* **Boundaries** – only GUL-014 and MDP-007 have polygons. The other six get a ~550 m square around the
  centroid, `origin='generated'`, drawn dashed on the map. They are used only for display and as a
  low-confidence (0.6) geo fallback when mapping reports.
* **Sensor state** – the baseline has no heartbeat timestamps, so initial `sensor_status` copies each sensor's
  latest `feed_status` with `last_live_at = NULL` ("status as supplied"). Scenario C replaces it with the
  supplied `status` and `last_live_at` per sensor.
* **Holdout rows** – `holdout_injection.csv` lacks consumption and inflow; they are carried forward from the
  DMA's previous row and the row is flagged `estimated` (so only night flow is informative).

## 5. Scenario-specific handling

* **C** – `pressure_feed_status.json` is schema-validated. Sensor states are applied per DMA. Overlay rows carry
  flags only: they are stored in `metric_flag_overlays` with `applies_at` (= overlay `ts`); the last known metric
  values **and their original observation timestamps are kept**. The temporal role adds the overlay flags to the
  latest observation (`effective_flags`). `global_ingest_status` drives the UI banner.
* **E** – `work_order_update.json` is merged by `wo_id`: only supplied fields change; `assignee_role`, `type`,
  `opened_at` and `dma_id` are preserved. The change, closure time, resolution code and notes are written to
  the audit log, the linked case is resolved (owner kept), then `dma_metrics_normalize.csv` is ingested as a
  new observation and the ranking refreshes.

## 6. Assumptions

* Replay clock = latest ingested event; all times UTC (UI also shows BST = UTC+6).
* Reference minimum service pressure 150 kPa (used only to scale the pressure-deficit term).
* Night-day factor 20 h for converting excess night flow to daily volume.
* Background citizen-report rate 0.5/day per 45,000 population (for the Poisson burst test).
* `sla_hours_remaining` is treated as a snapshot value from the source system.
* Crew availability follows the roster `status`; a crew outside its shift window is flagged for confirmation.

## 7. Limitations (honest)

* Baselines are mostly generated; the detection thresholds are tuned on the pack's patterns, not on real network data.
* Very few `ground_truth_tag` rows (5 in the starter data) – validation figures are indicative only.
* The ML classifier is trained on simulated signatures; it supports, but does not replace, the transparent rules.
* Landmark matching depends on gazetteer coverage; anything ambiguous goes to human review.
* Report deduplication cannot know whether two different wordings came from different people; channel
  weighting is a heuristic.
* Generated boundaries are rough squares, not real DMA geometry.
* Known false-positive sources, documented for analysts: billing batches (handled as artifact), heat demand
  surges (handled as multi-cause), report floods (verification-first), stale sensors (degraded mode).
