# Intelligence roles, fusion policy and validation

Four distinct roles feed **one** fusion + ranking outcome. Each role reports a *score* (strength of its
own evidence) and a *reliability* (data quality of that evidence), plus evidence lines with their source
record and caveats. Every role can be switched off from **14 System health** to show that ranking still works
and the gap is surfaced.

## Role 1 – Temporal / NRW anomaly (`intelligence/temporal.py`, `model.py`)

| Step | Technique |
|---|---|
| Baseline | Trailing 28 days, only rows flagged `ok` (billing/stale/estimated rows excluded), same calendar day excluded. Median + MAD-sigma (with relative floors) for night flow, metered consumption, inflow and apparent loss. Measured against the DMA's **own** baseline, never absolute levels. |
| Deviation | % change and robust z-score for each signal; excess loss as a share of baseline inflow. |
| Drift | One-sided **CUSUM** on night flow (k = 0.5, h = 5) over 14 days → alarm and onset date; "recovering" once the latest z falls below 1. |
| Signatures | *Billing artifact*: metered ↑ with inflow flat and apparent loss negative (or `billing_batch` flag). *Demand surge*: metered and inflow ↑ together. *Physical loss*: night flow ≥ +8 % with z ≥ 3, or loss share ≥ 3 % with z ≥ 3. Combined → *leak_and_surge*. |
| Learned model | `RandomForestClassifier` (100 trees, depth 8) trained at start-up on 4,000 **synthetic, physics-shaped episodes** (normal / leak / billing / surge / leak + surge). It is never trained on `ground_truth_tag`. Its leak probability is averaged with the rule score; rule/model disagreement lowers reliability. |
| NRW band | min/max of (a) apparent-loss excess vs baseline and (b) night-flow excess × night-day factor 20 h. Not estimated from a billing artifact. |
| Reliability | ×0.55 stale, ×0.75 estimated, ×0.8 interpolated; ×0.75–0.92 depending on how many baseline days are real vs generated; ×0.8 if the latest metric is > 48 h old; ×0.85 on model disagreement; ×0.9 when the model is down. |

## Role 2 – Hydraulic / pressure stress (`intelligence/hydraulic.py`)

* Pressure events: severity weight (low 0.35, medium 0.65, high 0.9) × recency (active = 1; ended events
  decay with a 12 h constant; open events > 24 h old are "unconfirmed") × deficit vs a 150 kPa reference.
* Work-order stress: open `suspected_leak` (weight 1.0) and `pressure_survey` (0.5) work orders, weighted
  by age (saturates at 14 days) and priority hint. `illegal_connection_review` is a review category only and
  never adds stress.
* Score = 0.65 × pressure + 0.35 × work-order stress.
* Feed freshness from `sensor_status`: live 1.0 (0.85 if the heartbeat is > 30 min old), stale
  `max(0.3, 0.55 − 0.05 × hours)`, offline 0.25, no sensor 0.45. Reliability = 0.7 × feed + 0.3.
  On a stale/offline feed the evidence is shown as **frozen at the last live reading** (`frozen_at`).

## Role 3 – Citizen report intelligence (`intelligence/reports.py`)

1. **Normalisation** – Unicode NFC, Bangla digits → ASCII, chandrabindu removed (বেড়িবাঁধ = বেড়িবাধ),
   zero-width characters removed, hyphens and punctuation (incl. ।) → space.
2. **Language** – script analysis plus a Banglish lexicon. Labels that disagree are flagged
   (e.g. *"Mirpur 10 e shower e pani kom"* is labelled `en` in the pack but is Banglish).
3. **Concepts & category** – cross-lingual concept tags (water, none, low, pressure, leak, dirty, flood, …)
   with prefix matching for Bangla inflections; categories *no water / low pressure / visible leak /
   water quality / waterlogging / unclear*. A negated waterlogging mention ("জলাবদ্ধতা না পানি নেই") is classified as no water.
4. **Landmark → DMA** – longest-first gazetteer alias matching (Latin on word boundaries, Bangla allowing
   suffixes). Resolution order: valid `dma_id_hint` → landmark field → text → polygon → nearest centroid
   (≤ 1.5 km). Conflicts and ambiguous areas such as bare "Mirpur" (MDP-007 or MDP-019) go to a **review
   queue** and are never guessed.
5. **Dedup** – union-find over: explicit `duplicate_of`; TF-IDF character n-gram (2–4) cosine ≥ 0.5;
   concept + landmark Jaccard ≥ 0.5; or same landmark + compatible supply complaint, all within the same DMA
   and a 3 h window. Inside an incident, near-identical texts (cosine ≥ 0.85) collapse into one *wording group*.
6. **Strength** – each wording group counts once, weighted by channel (social 0.5, app 0.9, call centre /
   ward booth 1.0), plus channel diversity; saturating `1 − exp(−n/3)` × category weight × recency.
   **A viral repost flood therefore cannot look like many independent witnesses.**
7. **Volume** – raw vs unique counts in 6 h / 24 h; Poisson tail test vs an assumed background rate
   (0.5 reports/day per 45k population) → `flood` flag.

## Role 4 – Impact ranker (`intelligence/impact.py`)

`impact = 0.4 × critical-site exposure + 0.3 × population share + 0.3 × NRW volume`; critical sites weighted
hospital 1.0 / clinic 0.8 / school 0.6 and by distance (≤ 400 m, ≤ 1 km, in DMA) from the report-cluster
centroid or the DMA centroid. `urgency` comes from the tightest open work-order SLA.

## Fusion policy layer (`intelligence/fusion.py`)

**Evidence fusion (log-odds).** Prior 5 %. Each available role adds
`β × (0.5 + 0.5 × reliability) × (score − τ)` with β = 6 / 3 / 1.5 and τ = 0.15 / 0.20 / 0.20 for
temporal / hydraulic / reports. Domain asymmetries: no reports ≠ no leak (reports term ≥ 0); a non-live feed
cannot argue against loss (hydraulic term ≥ 0 unless live); a billing artifact cannot raise loss belief
(temporal term ≤ 0). The UI shows this as a **waterfall** of contributions.

**Policies** (each is listed on the queue item with its effect):

| ID | Name | Trigger | Effect |
|---|---|---|---|
| P1 | REPORTS_WITHOUT_SCADA | reports ≥ 0.45 while temporal < 0.3 and hydraulic < 0.35 on reliable data | verification-first lane; hydraulic confidence × 0.7; confidence × 0.7; review |
| P2 | SCADA_WITHOUT_REPORTS | strong temporal signal, no reports | info only (night leaks go unreported) |
| P3 | TEMPORAL_VS_HYDRAULIC | strong night flow, live feed with no event | confidence × 0.9; acoustic verification |
| P4 | BILLING_ARTIFACT | billing signature | desk-review lane; no field dispatch |
| P5 | DEMAND_ONLY | demand surge with flat night flow | not treated as loss |
| P6 | MULTI_CAUSE | surge + loss together | multi-cause narrative; NRW from loss balance only |
| P7 | DEGRADED_DATA | stale/offline feed or stale/estimated metric | per-DMA degraded mode; confidence ≤ 0.55; review |
| P8 | ROLE_UNAVAILABLE | a role is down | fuse remaining roles; confidence ≤ 0.60; review |
| P9 | MODEL_FALLBACK | ML model down | rules only; confidence ≤ 0.65; review |
| P10 | HIGH_IMPACT_LOW_CONFIDENCE | impact ≥ 0.6, confidence < 0.75 | human sign-off before dispatch |
| P11 | FALLBACK_RANKER | fusion layer failed | transparent rules; everything reviewed |
| P12 | POST_REPAIR | leak-repair WO closed ≤ 72 h ago, signal normalising | watch lane |
| P13 | SERVICE_DISRUPTION | service impact without loss signature | verification-first |

**Confidence** = (0.4 + 0.6 × decisiveness) × data quality × role coverage × penalties, then capped.
Decisiveness = |log-odds| / 3; data quality = reliability weighted 0.5 / 0.3 / 0.2. Bands: High ≥ 0.75,
Medium ≥ 0.5, Low below. `review_required` is raised by any review reason or confidence < 0.6.

**Priority (0–100)** = 40 % fused loss likelihood + 15 % service disruption + 25 % impact + 10 % SLA
urgency + 10 % NRW volume, × lane multiplier (artifact 0.6, watch 0.85, monitor 0.7). Confidence does not
scale priority: an uncertain high-impact item stays visible but goes to the verification lane. Every factor
(value, weight, contribution) is returned by `GET /api/v1/queue` and shown in the UI.

**Lanes** → recommended action: *investigate* (acoustic survey, verify before excavation), *multi_cause*,
*degraded* (verify data first), *verify_reports* (call-back + field pressure reading), *artifact* (desk
review), *watch*, *monitor*. Each item also lists alternatives considered and the decisions humans keep.

## Allocation (`intelligence/ranker.py`)

Maximise Σ priority × crew-type compatibility × zone bonus over crew capacity slots
(`max_jobs_per_shift − active assignments`, status `available`), solved with the Hungarian algorithm
(`scipy.optimize.linear_sum_assignment`; greedy fallback). Excavation/repair crews are never suggested before
verification. With the pack's roster only **CREW-N1** (2 jobs) is dispatchable, so lower-ranked items show
"holds in queue for the next shift".

## Validation approach

| Evidence | Where |
|---|---|
| Automated scenario tests A–E, B + C together, invalid ingest, workflow, review gate, role/model/fusion/DB faults | `tests/` (`python -m pytest -q`) |
| `ground_truth_tag` independence: scrambling every tag leaves the queue identical | `tests/test_workflow_resilience.py::test_ground_truth_tag_is_not_a_ranking_feature` |
| Offline tag agreement (rules and model, each row vs its own trailing baseline) | `GET /api/v1/validation`, `python scripts/cli.py validate`, Leak Detection page |
| Holdout injection self-test (BRD-005 leak onset, UTT-011 negative control) | Scenario `holdout`, then `validate` |
| Synthetic hold-out accuracy of the classifier | model card (`/api/v1/system/health`) |

Limitations: 5 tagged rows exist in the starter data, so agreement figures are indicative, not statistically meaningful.
Scenario D tags mark only the *primary* cause; a heat-tagged row that also carries the leak is accepted
as `leak_and_surge`.
