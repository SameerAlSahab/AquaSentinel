# User guide – what every option does

AquaSentinel is a control-room screen for a water utility. It watches every area (DMA), spots signs of
leaks, ranks the areas by how urgent they are, suggests which crew should go, and keeps a record of every
decision. **It only suggests. A person decides and confirms every action.**

## Top bar (always visible)

| Item | What it does |
|---|---|
| **■ data: ok / late** | Whether every data feed (meters, pressure sensors) is arriving on time. "late" means some area is running on old readings. |
| **■ ranking: normal / backup / read-only** | *normal* = the full ranking is running. *backup* = the main ranking failed and a simple backup list is shown. *read-only* = the database is down; you see the last saved picture. |
| **Data time (UTC)** | The time of the newest reading the system has received. All ages and delays are measured from this time. |
| **Dhaka time** | The same moment in Bangladesh time (UTC+6). |
| **Recalculate** | Runs every check again right now and re-ranks all areas. |
| **Light / Dark** | Switches between the white and black theme. Your choice is remembered. |
| **Me** | Set your name and role (coordinator, crew lead, NRW analyst, supervisor). They are written into the audit log with every action you take. |

Banners under the top bar appear only when something needs attention: late data, the database down,
the backup ranking in use, a check turned off, or test switches turned on.

## Groups (the label on every area)

| Group | Meaning | Usual next step |
|---|---|---|
| ▲ **Investigate** | Strong sign of a real leak | Send a listening (acoustic) crew to confirm, before any digging |
| ■ **Several causes** | Two things at once, e.g. hot-weather demand and a leak | Check the leak part; the demand part needs no repair |
| ? **Verify reports first** | People complain, but the meters look normal | Call people back, take a pressure reading; no repair crew yet |
| ◌ **Stale data, check** | A sensor is late or offline | Check the data before acting |
| ≈ **Likely a data error** | Looks like a billing batch, not water leaving the pipes | Desk check by the NRW analyst; no crew |
| ○ **Watch** | Small change | Look again at the next update |
| · **Routine** | Nothing unusual | Nothing |

**Confidence** (█ High, ▒ Medium, ░ Low) says how sure the system is. **Review: yes** means a person must
sign off before a crew can be assigned.

## Menu

### TODAY
| No. | Page | What it is for |
|---|---|---|
| 01 | **Overview** | The one-screen summary. *Summary* tab: counts (needs action, needs review, stale-data areas, open cases, free crew slots, suspected extra loss), the top 5 areas, a priority chart, the alert for the #1 area in English and Bangla, and any conflicts or data problems. *Area tiles* tab: one tile per area with its three checks, plus a "how likely vs how much it matters" chart. |
| 02 | **Priority queue** | The full ranked list of all areas. Filters: all, needs action, needs review, stale data. Click a row to see how its score is built, the main evidence and the next step. The crew column shows the suggested crew. **Why** opens the full reasons. |
| 03 | **Map** | All areas on a map, coloured by group. Dashed outlines are boundaries we drew ourselves (only 2 of 8 were supplied). Squares are hospitals, clinics and schools; small circles are complaints with a location. Click an area for a summary. The line above the map names the background source; if it is blank or says "access blocked", pick another under **Map tiles** (Automatic switches by itself when a source fails, None shows outlines only). |

### INVESTIGATE
| No. | Page | What it is for |
|---|---|---|
| 04 | **Areas (DMAs)** | List of every area with its latest readings. Click one to open its page: night flow, unaccounted water, water in, water billed, extra-loss estimate, how much to trust the data, three charts, and what the flow, pressure and complaint checks found. |
| 05 | **Leak signals** | How far each area has moved from its own normal: night-flow change, water-balance change, slow drift (CUSUM alarm), and a second opinion from the learned model. **Check against known cases** compares our results with the labels in the data pack (used only here, never for ranking). |
| 06 | **Water balance** | Water in minus water billed. Separates likely leaks from billing errors (billed water jumps, unaccounted goes negative) and hot-weather demand (both go up together). |
| 07 | **Pressure** | Each area's pressure sensor: live, late or offline, when it was last live, how late, and how much we trust it. Also lists pressure drops and how long work orders have been open. |
| 08 | **Complaints** | Citizen complaints in Bangla, English and Banglish. Tabs: *All complaints* (language check, problem type, place → area, repeat or not), *Repeats merged* (complaints grouped into one problem), *Needs a person* (place unclear or conflicting). Shows whether an area has a complaint flood. |
| 09 | **Why this rank** | Full reasons for any area: plain-English summary, Bangla alert, how the score is built, what each check says, how the evidence adds up, special rules that applied, evidence with sources, other options considered, and what is left to people. |

### WORK
| No. | Page | What it is for |
|---|---|---|
| 10 | **Cases** | One case per area that needs action. Tabs: *Open*, *Waiting for a crew* (assign crews here), *Closed*, *All*. A case page shows the steps (Found → Explained → Ranked → Crew assigned → Crew accepted → On site → Closed), the next action, evidence, linked work orders, and the full history. |
| 11 | **Crews** | Who can go out now: status, shift (UTC and Dhaka time), free slots, current jobs, and which area each crew is suggested for. |
| 12 | **Audit log** | Every action by a person or the system, with who, when and why. Filter by cases, work orders or system. **Export CSV** downloads it all. Nothing is ever deleted. |

### SYSTEM
| No. | Page | What it is for |
|---|---|---|
| 13 | **Data intake** | Every file received, how many rows were kept or refused, and why. **Upload a file** to send a new CSV. **Test with bad data** sends the organisers' broken file (all 6 rows should be refused). |
| 14 | **System health** | Which checks are running, recent ranking runs, response times, versions, and the event log. **Break something on purpose** switches let you turn off a check, the model, the main ranking or the database to show how the system copes. **Switch everything back on** undoes them. |
| 15 | **Test scenarios** | Play the organisers' test cases A–E (plus the hidden-leak check and bad-data file) and see the queue before and after. **Start over** reloads the original data. **Play B and C together** runs both on the same data. |

## Case buttons (on a case page)

Only the buttons allowed at the current step are shown.

| Button | Who | What happens |
|---|---|---|
| **Assign a crew** / **Change crew** | Coordinator | Pick a crew (the suggested one is pre-selected) and an owner. If the case needs review you must tick "I have read the evidence". A busy or full crew needs the override box and a note. |
| **Crew accepts** | Crew lead | The crew confirms it has the job. |
| **Start on site** | Crew lead | The crew is working on site. |
| **Close case** | Crew lead / coordinator | Choose how it ended (e.g. leak repaired, no leak found) and add a note. |
| **Escalate** | Anyone | Pass it up, e.g. to the zone supervisor. A note is required. |
| **Not a real problem** | Coordinator / NRW analyst | Close it as a false alarm. A note explaining why is required (it helps the analyst). |
| **Reopen** | Anyone | Reopen a closed case. |
| **Make me the owner** | Anyone | Take ownership of the case. |
| **Add a note** | Anyone | Add a note to the history. |

A closed case is not reopened automatically by the same evidence; the system waits for new data.
