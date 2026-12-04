# Manual test plan – AquaSentinel

Tick each test as you go and write down anything that looks different. Keep the filled copy as testing evidence.

* Tester: ____________________  Date: ____________  Machine/OS: ____________________
* Launch: ☐ Docker Compose  ☐ Native Python   Browser: ____________________

Numbers marked *(traced)* were worked out by hand from the code and the data pack, not measured. If yours
differ a little but the behaviour is the same (same group, same flag, same banner), mark **pass with note**
and write the real number down.

**If something fails:** note the step, take a screenshot, and copy the error from `docker compose logs app`
(Docker) or the terminal running `uvicorn` (native). Logs are also in `var/logs/app.jsonl` and on
**14 System health → Event log**.

Page names below use the menu numbers (01–15). See `docs/USER_GUIDE.md` for what each page does.

---

## 0. Clean start (do this first)

| Step | Docker | Native (venv active) |
|---|---|---|
| Wipe old data | `docker compose down -v` | delete the `var/` folder |
| Start | `docker compose up --build` | `uvicorn backend.app.main:app --port 8000 --workers 1` |

Wait for `app.ready` in the log, then open **http://localhost:8000**.

Before **each section from 3 onward**: **15 Test scenarios → Start over (reload data)**, and on
**14 System health** press **Switch everything back on** (unless the test says otherwise).

---

## 1. Startup, look and feel

**MT-01 · Health addresses** ☐ Pass ☐ Fail
1. http://localhost:8000/health → `{"status": "ok", ...}`
2. http://localhost:8000/ready → `"ready": true`; database `ok`; every check `up`.
3. http://localhost:8000/metrics → text containing `aqs_http_requests_total`.
4. http://localhost:8000/docs → list of `/api/v1/...` addresses.

**MT-02 · Look and top bar** ☐ Pass ☐ Fail
1. Black background, white monospace text, square corners everywhere, only red as an accent.
2. Left menu shows TODAY / INVESTIGATE / WORK / SYSTEM with items numbered 01–15; the current page is shown inverted.
3. Top bar: `■ data: ok`, `■ ranking: normal`, **Data time (UTC)** `2025-12-01 16:14:00Z` *(traced)*, **Dhaka time** 6 hours later, buttons **Recalculate**, **Light**, **Me**.
4. Press **Light** → white theme, charts redraw in black; button now says **Dark**. Reload the page → the theme is remembered. Switch back.
5. Press **Me** → set name "Test Coordinator", role Coordinator → Save → toast "Working as Test Coordinator (coordinator)".
6. Bangla text (e.g. on 01 Overview) shows Bangla letters, not empty boxes.

**MT-03 · Prometheus / Grafana (optional, Docker)** ☐ Pass ☐ Fail ☐ Skipped
1. `docker compose --profile observability up --build`
2. http://localhost:9090 → Status → Targets → `aquasentinel` is UP.
3. http://localhost:3000 → *AquaSentinel – Platform Observability* shows data after you click around.

---

## 2. Data intake

**MT-04 · Data loaded and history labelled** ☐ Pass ☐ Fail
1. **13 Data intake**: **Original readings = 17**, **Generated history = 224** (8 areas × 28 days).
2. *Files received*: one line per sample file with result `ok`, plus a generated-history line with source `generated`.
3. *Readings per area*: each area has a `generated` line (28 rows) and a `from the pack` line; generated dates end before the first real date.

**MT-05 · Bad data is refused** ☐ Pass ☐ Fail
1. **13 Data intake → Test with bad data**.
2. Toast: `Bad-data file: 6 of 6 rows refused, 0 kept`.
3. *Rows refused and why* lists 6 rows from `invalid_ingest.csv`, one reason each:
   `below minimum 0` · `invalid timestamp` · `unknown DMA 'DMA-XXX-999'` · `value 'unknown_flag' not allowed` · `not a number` · `'dma_id' is a required property`.
4. Press it again → still 6 refused, nothing kept.

**MT-06 · Upload a file (one good row, one bad row)** ☐ Pass ☐ Fail
1. Save this as `test_upload.csv`:
   ```
   dma_id,ts,metered_consumption_kl,night_flow_kl_h,inflow_kl,data_quality_flags,ground_truth_tag
   DMA-UTT-011,2025-12-02T00:00:00Z,399.0,11.3,406.0,ok,
   DMA-UTT-011,2025-12-03T00:00:00Z,-5,11.3,406.0,ok,
   ```
2. **Upload a file**: *What is in the file* = Daily meter readings, choose the file, **Check and store**.
3. Result: `some refused` · **1 kept · 1 refused · 0 repeats**; the refused row shows `below minimum 0`.
4. Upload the same file again → **0 kept · 1 refused · 1 repeats**.
5. **Start over** afterwards (this upload moves the data time forward).

---

## 3. Ranking and reasons

**MT-07 · 02 Priority queue** ☐ Pass ☐ Fail
1. *(traced)* **DMA-GUL-014** rank 1 or 2, group **▲ Investigate**, confidence High, "Night-flow uplift + complaint cluster".
2. *(traced)* **DMA-MDP-007** in the top 2, group **■ Several causes**, "Demand surge + suspected loss …".
3. Quiet areas (e.g. UTT-011, MOT-012) are **· Routine** in the lower half.
4. Click the GUL-014 row → it opens: *How the score is built* (5 parts with numbers), *Main evidence*, *Next step*.
5. Filters **Needs action / Needs review / Stale data** change the list; the numbers in brackets match.
6. Crew column: CREW-N1 (the only free crew, 2 jobs) is suggested for the two action areas with "Suggestion only – operator confirms dispatch".
7. Menu item **02 Priority queue** shows `[2]`.

**MT-08 · Why this rank** ☐ Pass ☐ Fail
1. Press **Why** on GUL-014 → a panel slides in from the right.
2. It shows: *In plain words* card, *বাংলায়* alert, *How the score is built*, *What each check says* (Flow trend / Pressure / Complaints),
   *How the evidence adds up* (bar chart + table), *Special rules that applied*, *Evidence* with "from …" sources,
   *Next step*, *Other options we considered*, *Left to people*, *Cautions*.
3. Next step says to confirm with a listening/acoustic survey **before any digging**. Nothing says "confirmed leak".
4. **Open as a page** → **09 Why this rank** shows the same; the area drop-down switches areas.

**MT-09 · 04 Areas (DMAs)** ☐ Pass ☐ Fail
1. List of 8 areas. Click **DMA-GUL-014**.
2. Title `DMA-GUL-014: Mohammadpur Beribadh`; tiles: Night flow `21.5 kL/h` (about +18% *(traced)*), Unaccounted water `72.0 kL/d`, Water in `778`, Water billed `706`, Extra loss estimate, Trust in flow data.
3. Three charts: night flow against normal (grey band, hollow squares = generated), water in vs water billed, unaccounted water bars.
4. Panels *Flow trend* (with a 14-square pattern strip), *Pressure* (PE-4401, WO-8831), *Complaints* (3 / 3, 1 distinct problem).
5. **Light** theme: charts redraw cleanly in black on white.

**MT-10 · 05 Leak signals and 06 Water balance** ☐ Pass ☐ Fail
1. **05 Leak signals**: GUL-014 and MDP-007 at the top with **alarm** in *Drift (CUSUM)*; clicking a row redraws *Slow drift* and *Night flow* charts.
2. **Check against known cases** → "rules match x%", "model matches y%", and a table of labelled days with ✓/✗; a note says labels are never used for ranking.
3. **06 Water balance**: GUL-014 and MDP-007 read **Likely a leak** with an extra-loss estimate; click DHN-003 → its 2025-11-30 bar is an **outlined (negative)** bar.

**MT-11 · 08 Complaints** ☐ Pass ☐ Fail
1. *All complaints* shows 5 complaints.
2. RPT-1010 ("Mirpur 10 e shower e pani kom") shows `English → Banglish` and **label fixed**; RPT-1020 likewise.
3. RPT-1003 (Bangla only, labelled mixed) shows `mixed → Bangla` and **label fixed**.
4. Each row has a problem (Low pressure, No water…), a place → area with method and score.
5. RPT-1003 says **marked repeat of RPT-1001**; RPT-1002 says **found repeat of RPT-1001**.

**MT-12 · 03 Map** ☐ Pass ☐ Fail
1. 8 areas on a grey map: 2 solid outlines (GUL-014, MDP-007), 6 **dashed** (drawn by us).
2. Labels show group symbol, rank and code; squares = hospitals/clinics/schools; small circles = complaints with a location.
3. Click an area → popup with rank, group, confidence, sensor, **Why** and **Area page** buttons; **Why** opens the panel.
4. Click an area in *Areas by rank* → the map zooms to it.
5. The line above the map says `Map tiles: <name>` (normally *Esri grey canvas*). Change **Map tiles** to *OpenStreetMap*, then *None – outlines only* (plain grid, outlines stay), then back to *Automatic*. Reload: the choice is remembered.
6. Failover: in browser DevTools → Network, block the request domain `server.arcgisonline.com`, choose *Automatic*, reload → the line says *Esri grey canvas did not load – trying CARTO…* and then shows the next source that works.

---

## 4. Test scenarios (15 Test scenarios)

**MT-13 · Scenario B – complaint flood (rehearse!)** ☐ Pass ☐ Fail
1. **Play B**. The *Result* table shows DHN-003's new rank and group with "was …".
2. Data time becomes `2025-12-01 18:00:00Z`.
3. **02 Priority queue**: DHN-003 in **? Verify reports first**, review **yes**, "Complaints, but meters look normal + complaint flood (repeats merged)".
4. **Why** on DHN-003:
   - rule **P1 – Complaints, but the meters look normal**, mentioning "10 reports in 6 h collapse to 1 incident";
   - *What each check says*: Flow trend and Pressure near 0, Complaints high;
   - chance of a real leak **low** (single-digit % *(traced)*);
   - next step: call back reporters and take a pressure reading at Dhanmondi 27; no repair crew.
5. **08 Complaints → Repeats merged**: one problem with **10 complaint(s) → 1 problem**, about 7 different wordings *(traced)*,
   "4 marked as repeats by the sender · 5 found by us"; RPT-B-0003 (English) is a marked repeat of RPT-B-0001 (Bangla).
6. **02 Priority queue**: now 3 action areas but CREW-N1 has 2 slots, so the lowest one says "No compatible crew capacity … holds in queue".
7. **08 Complaints**: the chart shows DHN-003 with 10 received vs 1 distinct; flood **yes**.
8. **Play B** again → 0 kept, 10 repeats; queue unchanged.

**MT-14 · Scenario C – late pressure data (rehearse!)** ☐ Pass ☐ Fail
1. Start over, **Play C**.
2. Striped banner **"Some data is late (DMA-GUL-014, DMA-MDP-007)…"**; top bar `■ data: late`.
3. **07 Pressure**:
   - GUL-014 **◌ late**, last live `2025-12-01T14:32:00Z`, **late by 208 min**, dashed striped card;
   - MDP-007 **× offline**, last live `2025-12-01T10:05:00Z`;
   - DHN-003 **● live**, last live `2025-12-01T18:00:00Z`.
4. **04 Areas → GUL-014**: latest reading **still `2025-12-01T00:00:00Z`** with night flow **21.5**; flags `stale|estimated`;
   text "Marked late at 2025-12-01T18:00:00Z – the reading and its time are kept as they were."
5. **02 Priority queue**: GUL-014 and MDP-007 in **◌ Stale data, check**, confidence Low, review **yes**, "◌ stale". DHN-003 not stale.
6. **Why** on GUL-014: rule **P7 – Some data is late or estimated**; the Bangla alert includes the sensor-delay sentence.

**MT-15 · B and C together** ☐ Pass ☐ Fail
1. **Play B and C together**.
2. Queue shows DHN-003 **Verify reports first** and GUL-014 / MDP-007 **Stale data, check** at the same time; late-data banner shown.

**MT-16 · Scenario A – billing spike** ☐ Pass ☐ Fail
1. Start over, **Play A**.
2. DMA-JTR-002: group **≈ Likely a data error**, pattern "Billing-cycle artifact (not physical loss)", low leak chance.
3. **Why**: rule **P4 – Looks like a billing batch, not a leak**; next step is a desk check, no crew.

**MT-17 · Scenario D – heat plus a leak** ☐ Pass ☐ Fail
1. Start over, **Play D**.
2. DMA-MDP-007: pattern "Demand surge + suspected physical loss", group **■ Several causes**; rule **P6 – Two things at once**.
3. **04 Areas → MDP-007**: water in and water billed both rising on 12-02 and 12-03; night flow still well above the band.

**MT-18 · Scenario E – repair finished** ☐ Pass ☐ Fail
1. Start over. Note GUL-014's case number in the queue: ____________
2. **Play E**.
3. **10 Cases → Closed** (or open the case): status **closed**; outcome **Leak repaired** from `work_order WO-8831`.
4. *History* has **Closed from the work order** and **Work order updated** (by `wo-sync`, role `crew lead night`).
5. *Linked work orders*: WO-8831 **closed**, owner role **crew_lead_night** (kept).
6. Queue: GUL-014 now **○ Watch** with a much lower priority; no new case is opened for it.

**MT-19 · Hidden-leak check** ☐ Pass ☐ Fail
1. Start over, **Play holdout**.
2. DMA-BRD-005: night flow up about 67% with flag `estimated` and lower trust; UTT-011 stays normal.
3. **05 Leak signals → Check against known cases** now lists the BRD-005 and UTT-011 days.

---

## 5. Cases and human sign-off

**MT-20 · Full case** ☐ Pass ☐ Fail
1. Start over. **Me** → role Coordinator.
2. Open GUL-014's case. Steps bar highlights **Ranked**. Buttons shown: *Assign a crew, Escalate, Not a real problem, Make me the owner, Add a note* (no *Start on site* or *Close case* yet).
3. **Assign a crew** → CREW-N1 pre-selected ("suggested") → **Assign crew**. Status **crew assigned**.
4. **Me** → role Crew lead. **Crew accepts** → **crew accepted**.
5. **Start on site** → **on site**.
6. **Close case** → *How did it end?* Leak repaired, note "joint clamped" → **closed**; steps bar reaches **Closed**.
7. *History* lists: Case opened by the system → Crew assigned → Crew accepted → Work started on site → Case closed, each with who and when.
8. Back in the queue GUL-014 does **not** get a new case straight away (it waits for new data).

**MT-21 · Review sign-off (no auto-dispatch)** ☐ Pass ☐ Fail
1. Start over, **Play B**. Open DHN-003's case (review **yes**).
2. **Assign a crew** → leave "I have read the evidence…" **unticked** → **Assign crew**.
3. Error: "Human review required … The platform never auto-dispatches." Nothing changes.
4. Tick the box → succeeds; *History* shows "evidence reviewed before assigning".

**MT-22 · Busy crew** ☐ Pass ☐ Fail
1. Start over. GUL-014's case → **Assign a crew** → choose **CREW-N2** (busy) → error "Cannot assign: crew status is 'busy'…".
2. Tick the override box with no note → error "An override requires a note…".
3. Add a note → succeeds; *History* shows "assigned to a busy/full crew (override)".

**MT-23 · Close as not real / escalate** ☐ Pass ☐ Fail
1. Start over, **Play A**. JTR-002's case → **Not a real problem** with an empty note → error.
2. Note "billing batch confirmed with billing team" → **closed – not real**.
3. Another open case → **Escalate** with an empty note → error; with a note → **escalated**.

**MT-24 · 11 Crews** ☐ Pass ☐ Fail
1. Start over. **Can go now = 1** (CREW-N1), **Free slots = 2**; CREW-N2 busy; day crews off shift.
2. Assign one case to CREW-N1 → it shows **1/2** free and the case under *Working on*.
3. **10 Cases → Waiting for a crew**: that case has moved to *With a crew*.

**MT-25 · 12 Audit log** ☐ Pass ☐ Fail
1. Entries for cases, system (data reloaded, test scenario played) and work orders, in plain words.
2. Filters *Everything / Cases / Work orders / System* and *Since last data reload / All time*; search works.
3. **Export CSV** downloads `audit_log.csv`.

**MT-26 · Survives a restart** ☐ Pass ☐ Fail
1. Assign any case. Case number: ____________
2. Restart (Docker `docker compose restart app`; native Ctrl+C then start again – do **not** delete `var/`).
3. The case is still assigned with its history.

---

## 6. Breaking things on purpose (14 System health)

Press **Switch everything back on** after each test.

**MT-27 · One check off** ☐ Pass ☐ Fail
1. **Turn off the pressure check** → banner "Not running: Pressure".
2. Queue still lists every area; **Why** on GUL-014 shows Pressure **off**, rule **P8**, confidence ≤ 60%, review yes.
3. Repeat with the complaints and flow-trend switches.

**MT-28 · Model off** ☐ Pass ☐ Fail
1. **Turn off the learned model** → **Why** shows rule **P9 – Learned model is off, rules only**; 05 Leak signals shows "off" under *Second opinion*.

**MT-29 · Main ranking off** ☐ Pass ☐ Fail
1. **Turn off the main ranking** → inverted banner "The main ranking is not running"; top bar `■ ranking: backup`.
2. Queue headlines start "Backup ranking (main ranking is off) …"; every area review **yes**, confidence Low 30%.

**MT-30 · Database off** ☐ Pass ☐ Fail
1. **Cut the database** → banner "Database is down…"; top bar `■ ranking: read-only`.
2. **02 Priority queue**, **03 Map** and **Why** still work.
3. **10 Cases** shows "This page could not load … database unavailable".
4. **Switch everything back on** → banner gone; Cases loads again.

---

## 7. Terminal, security and load

**MT-31 · Command line** ☐ Pass ☐ Fail
```
python scripts/cli.py status
python scripts/cli.py replay B C
python scripts/cli.py queue
python scripts/cli.py explain DMA-DHN-003
python scripts/cli.py validate
```
(Docker: put `docker compose exec app` in front.) `replay` prints the table with DHN-003 `verify_reports` and GUL-014 `degraded`; `explain` prints the English card and the Bangla alert.

**MT-32 · Admin token (optional)** ☐ Pass ☐ Fail ☐ Skipped
1. Start with `ADMIN_TOKEN=demo123` (native: before `uvicorn`; Docker: in `.env`, then `docker compose up -d`).
2. Without the token in **Me**, **Play B** → error "X-Admin-Token header required" (HTTP 401).
3. Enter `demo123` in **Me** → Play B works. Reading pages never needs the token.

**MT-33 · Automated tests** ☐ Pass ☐ Fail
`python -m pytest -q` (Docker: `docker compose exec app python -m pytest -q -p no:cacheprovider`) → all pass. Passed: ______ / ______

**MT-34 · Load test** ☐ Pass ☐ Fail
`python scripts/loadtest.py --concurrency 5 10 25 --requests 300` → errors = 0; creates `docs/LOAD_TEST_RESULTS.md`.

| Address | 25 users, slow 5% (ms) | Errors |
|---|---|---|
| GET /api/v1/queue | | |
| GET /api/v1/explain/… | | |
| POST /api/v1/fusion/run | | |

**MT-35 · No personal text in logs** ☐ Pass ☐ Fail
1. **14 System health → Event log**, filter *data intake*: refused-row events show reasons and row numbers only.
2. No complaint text in any log line (search for "পানি" → not found).

---

## Results

| Section | Tests | Passed | Failed | Notes |
|---|---|---|---|---|
| 1 Startup, look | MT-01 – MT-03 | | | |
| 2 Data intake | MT-04 – MT-06 | | | |
| 3 Ranking and reasons | MT-07 – MT-12 | | | |
| 4 Test scenarios | MT-13 – MT-19 | | | |
| 5 Cases | MT-20 – MT-26 | | | |
| 6 Breaking things | MT-27 – MT-30 | | | |
| 7 Terminal, security, load | MT-31 – MT-35 | | | |

**Must pass before the demo:** MT-01, MT-02, MT-05, MT-07, MT-08, MT-13, MT-14, MT-15, MT-20, MT-21, MT-29 or MT-30, MT-34.
