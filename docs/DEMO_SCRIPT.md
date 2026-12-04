# Live demo script (prepare both B and C)

About 6 minutes. Numbers marked *(traced)* were worked out by hand; confirm them in your rehearsal.

## 0. Before the judges arrive
1. `docker compose up --build` (or `scripts/run_local.*`). Check http://localhost:8000/ready → `ready: true`.
2. **Me** → a made-up name, role Coordinator.
3. **15 Test scenarios → Start over (reload data)**. On **14 System health** press **Switch everything back on**.
4. Pick the theme you will present in (**Light** is easier to read on a projector).

## 1. The normal picture (1 min)
* **01 Overview**: six counts, top of the queue, priority chart, alert for the #1 area in English and Bangla.
* **02 Priority queue** *(traced)*: GUL-014 at the top (night flow about +18% over its own normal, complaint cluster,
  WO-8831 open about 13 days, clinic close by); MDP-007 next (demand surge + suspected loss). Click a row to show
  the five parts of the score. Press **Why**: what each check says, how the evidence adds up, the rules that applied,
  evidence with sources, other options, what is left to people.
* Point out: only CREW-N1 (2 jobs) can go now, so it is suggested for the two action areas. Once B adds a third,
  the lowest one "holds in queue".

## 2a. Scenario B – complaint flood (if the judge picks B)
1. **15 Test scenarios → Play B**. The result table shows DHN-003 moving up.
2. **08 Complaints → Repeats merged**: 10 complaints → 1 problem; 4 marked as repeats by the sender, 5 found by us
   (Bangla ↔ English, same landmark, 18 minutes); mostly social media.
3. **08 Complaints → All complaints**: language fixes, problem type, place → area for each complaint.
4. **02 Priority queue → DHN-003 → Why**: group **Verify reports first**, rule **P1 – Complaints, but the meters look
   normal** (night flow and water balance normal, pressure sensor live and flat), pressure confidence lowered, review yes.
   Leak chance stays low; the system does not call it a leak. Next step: call back and take a pressure reading at Dhanmondi 27.
5. Read the Bangla alert aloud.

## 2b. Scenario C – late pressure data (if the judge picks C)
1. **15 Test scenarios → Play C**. Striped banner: "Some data is late".
2. **07 Pressure**: GUL-014 late since 14:32Z (208 min), MDP-007 offline since 10:05Z, DHN-003 live at 18:00Z.
3. **04 Areas → GUL-014**: latest reading still 2025-12-01 00:00Z with its original values; flags stale|estimated,
   "the reading and its time are kept as they were".
4. **02 Priority queue**: GUL-014 and MDP-007 in **Stale data, check**, confidence Low, review yes. DHN-003 unaffected.
5. **Why** on GUL-014: rule **P7**; the Bangla alert mentions the sensor delay.

## 2c. Tie-break: B and C together
**15 Test scenarios → Play B and C together.** Both show up in one queue.

## 3. A case from start to finish (1.5 min)
1. Queue → GUL-014 → its case → **Assign a crew** (CREW-N1 pre-selected). If review is "yes", the tick box
   "I have read the evidence" must be ticked first.
2. **Me** → Crew lead. **Crew accepts** → **Start on site** → **Close case** (Leak repaired), or **Escalate** with a note.
3. The *History* on the case shows every step with who and when. **12 Audit log → Export CSV**.
4. Optional: **Play E** – WO-8831 closes as repaired, the case closes from the work order (owner kept), and GUL-014
   drops to **Watch**.

## 4. Breaking things (1 min)
**14 System health → Break something on purpose**: turn off the pressure check (the rest carries on, the gap is shown),
then the main ranking (backup ranking, everything needs review), then the database (read-only, queue still works,
case actions refused). **Switch everything back on.**

## 5. If asked for evidence
* `docs/LOAD_TEST_RESULTS.md` (from `scripts/loadtest.py`), `/metrics`, Grafana.
* `python -m pytest -q` output.
* **05 Leak signals → Check against known cases** (labels used only here, never for ranking).
* **13 Data intake → Test with bad data** → 6 of 6 rows refused with reasons.
