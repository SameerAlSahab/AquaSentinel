"""Case workflow: Detect → Explain → Prioritize → Assign → Acknowledge → Investigate → Resolve / Escalate.

* Cases are created automatically (status 'detected') only for queue items in an action lane
  or with priority >= 35. Creating a case never dispatches anything.
* Every transition is validated against a state machine and written to the append-only audit log
  (actor, role, from → to, note, data clock, wall-clock time).
* Human-review boundary: an item flagged review_required cannot be assigned unless the operator
  explicitly confirms they reviewed the evidence; busy / at-capacity crews need an audited override.
"""
from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone

from ..db import db, loads
from ..logging_setup import log_event
from ..metrics import CASE_TRANSITIONS

ACTIVE = {"detected", "assigned", "acknowledged", "investigating", "escalated"}
CLOSED = {"resolved", "dismissed"}
CASE_LANES = {"investigate", "multi_cause", "degraded", "verify_reports", "artifact"}
CASE_PRIORITY_THRESHOLD = 35.0

ACTIONS: dict[str, tuple[set[str], str | None]] = {
    "assign": ({"detected", "escalated", "assigned"}, "assigned"),
    "acknowledge": ({"assigned"}, "acknowledged"),
    "start": ({"acknowledged"}, "investigating"),
    "resolve": ({"investigating", "acknowledged", "escalated"}, "resolved"),
    "escalate": ({"detected", "assigned", "acknowledged", "investigating"}, "escalated"),
    "dismiss": ({"detected", "assigned", "escalated"}, "dismissed"),
    "reopen": ({"resolved", "dismissed"}, "detected"),
    "note": (ACTIVE | CLOSED, None),
    "take_ownership": (set(ACTIVE), None),
}
RESOLUTION_CODES = [
    "leak_repaired", "no_leak_found", "billing_artifact_confirmed", "demand_surge_confirmed",
    "supply_interruption", "duplicate_reports", "sensor_fault", "referred_to_other_team", "other",
]
WORKFLOW_STAGES = ["detect", "explain", "prioritize", "assign", "acknowledge", "investigate", "resolve"]
STATUS_STAGE = {"detected": 2, "assigned": 3, "acknowledged": 4, "investigating": 5, "resolved": 6,
                "dismissed": 6, "escalated": 5}
NEXT_STEP = {
    "detected": "Coordinator: review evidence and assign a crew (or dismiss as false positive)",
    "assigned": "Crew lead: acknowledge the assignment",
    "acknowledged": "Crew lead: start the field investigation",
    "investigating": "Crew lead: resolve with a resolution code, or escalate",
    "escalated": "Supervisor: re-assign, resolve or dismiss",
    "resolved": "Closed – monitor; reopen if the signal returns",
    "dismissed": "Closed as false positive – documented for the NRW analyst",
}


class CaseError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def current_epoch() -> int:
    return int(db.get_state("epoch", 1) or 1)


def audit(entity_type: str, entity_id: str, action: str, actor: str, actor_role: str | None = None,
          from_status: str | None = None, to_status: str | None = None, note: str | None = None,
          details: dict | None = None, data_clock: str | None = None, conn=None) -> None:
    params = (current_epoch(), entity_type, entity_id, _now(), data_clock, actor, actor_role, action,
              from_status, to_status, note, json.dumps(details or {}, ensure_ascii=False, default=str))
    sql = ("INSERT INTO audit_log(epoch, entity_type, entity_id, at, data_clock, actor, actor_role, action,"
           " from_status, to_status, note, details) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    if conn is not None:
        conn.execute(sql, params)
    else:
        db.execute(sql, params)
    log_event(f"audit.{entity_type}.{action}", entity_id=entity_id, actor=actor, actor_role=actor_role,
              from_status=from_status, to_status=to_status)


def next_case_id() -> str:
    seq = int(db.get_state("case_seq", 1000) or 1000) + 1
    db.set_state("case_seq", seq)
    return f"CASE-{seq}"


def _case_fields(item: dict, clock_iso: str) -> dict:
    return {
        "lane": item["lane"], "pattern": item.get("pattern"), "priority_rank": item["rank"],
        "priority_score": item["priority_score"], "risk_score": item.get("risk_score"),
        "confidence": item.get("confidence"), "review_required": 1 if item.get("review_required") else 0,
        "recommended_action": item.get("recommended_action"),
        "evidence": json.dumps(item.get("evidence", [])[:10], ensure_ascii=False, default=str),
        "updated_at": _now(), "data_clock": clock_iso,
        "last_snapshot": json.dumps({
            "headline": item.get("headline"), "confidence_band": item.get("confidence_band"),
            "review_reasons": item.get("review_reasons"), "lane_label": item.get("lane_label"),
            "physical_loss_probability": item.get("physical_loss_probability"),
        }, ensure_ascii=False, default=str),
    }


def sync_from_queue(queue: list[dict], clock_iso: str, run_id: str, work_orders: list[dict]) -> dict[str, dict]:
    """Create / refresh cases from the latest ranked queue. Returns {dma_id: case summary}."""
    existing = db.query("SELECT * FROM cases ORDER BY created_at")
    open_by_dma = {c["dma_id"]: c for c in existing if c["status"] in ACTIVE}
    closed_by_dma = {c["dma_id"]: c for c in existing if c["status"] in CLOSED}
    out: dict[str, dict] = {}
    for item in queue:
        dma = item["dma_id"]
        case = open_by_dma.get(dma)
        qualifies = item["lane"] in CASE_LANES or item["priority_score"] >= CASE_PRIORITY_THRESHOLD
        wos = [w["wo_id"] for w in work_orders if w["dma_id"] == dma]
        fields = _case_fields(item, clock_iso)
        closed = closed_by_dma.get(dma)
        if case is None and qualifies and closed is not None:
            closed_clock = (loads(closed.get("resolution"), {}) or {}).get("data_clock") or closed.get("data_clock") or ""
            if closed_clock >= clock_iso:
                # Closed by a human at this data clock: no new evidence yet, so do not re-detect.
                out[dma] = {"case_id": None, "status": None, "last_closed_case": closed["case_id"],
                            "last_closed_status": closed["status"],
                            "note": "re-detection suppressed until new data arrives after closure"}
                continue
        if case is None and qualifies:
            case_id = next_case_id()
            row = {"case_id": case_id, "dma_id": dma, "status": "detected", "owner": None, "assigned_crew": None,
                   "linked_work_orders": json.dumps(wos), "resolution": None, "created_at": _now(), **fields}
            cols = list(row)
            with db.transaction() as conn:
                conn.execute(f"INSERT INTO cases({', '.join(cols)}) VALUES({', '.join('?' for _ in cols)})",
                             [row[c] for c in cols])
                audit("case", case_id, "detected", actor="system:fusion", actor_role="system",
                      to_status="detected", data_clock=clock_iso,
                      note=f"Auto-detected: {item.get('headline')} (rank #{item['rank']}, lane {item['lane']})",
                      details={"run_id": run_id, "priority": item["priority_score"],
                               "confidence": item.get("confidence"), "review_required": item.get("review_required")},
                      conn=conn)
            CASE_TRANSITIONS.labels("detected").inc()
            out[dma] = {"case_id": case_id, "status": "detected", "owner": None, "assigned_crew": None}
        elif case is not None:
            rank_changed = case["priority_rank"] != item["rank"]
            lane_changed = case["lane"] != item["lane"]
            fields["linked_work_orders"] = json.dumps(sorted(set(loads(case["linked_work_orders"], []) + wos)))
            sets = ", ".join(f"{k}=?" for k in fields)
            with db.transaction() as conn:
                conn.execute(f"UPDATE cases SET {sets} WHERE case_id=?", [*fields.values(), case["case_id"]])
                if rank_changed or lane_changed:
                    audit("case", case["case_id"], "reprioritized", actor="system:fusion", actor_role="system",
                          from_status=case["status"], to_status=case["status"], data_clock=clock_iso,
                          note=f"Rank #{case['priority_rank']} → #{item['rank']}; lane {case['lane']} → {item['lane']}",
                          details={"run_id": run_id, "priority": item["priority_score"],
                                   "confidence": item.get("confidence")}, conn=conn)
            out[dma] = {"case_id": case["case_id"], "status": case["status"], "owner": case["owner"],
                        "assigned_crew": case["assigned_crew"]}
        elif dma in closed_by_dma:
            c = closed_by_dma[dma]
            out[dma] = {"case_id": None, "status": None, "last_closed_case": c["case_id"],
                        "last_closed_status": c["status"]}
    return out


def _parse_case(row: dict) -> dict:
    row = dict(row)
    row["evidence"] = loads(row.get("evidence"), [])
    row["linked_work_orders"] = loads(row.get("linked_work_orders"), [])
    row["resolution"] = loads(row.get("resolution"), None)
    row["last_snapshot"] = loads(row.get("last_snapshot"), {})
    row["review_required"] = bool(row.get("review_required"))
    row["workflow_stage"] = STATUS_STAGE.get(row["status"], 0)
    row["workflow_stages"] = WORKFLOW_STAGES
    row["next_step"] = NEXT_STEP.get(row["status"], "")
    row["allowed_actions"] = [a for a, (frm, _) in ACTIONS.items() if row["status"] in frm]
    return row


def list_cases(status: str | None = None) -> list[dict]:
    rows = db.query("SELECT * FROM cases")
    cases = [_parse_case(r) for r in rows]
    if status == "open":
        cases = [c for c in cases if c["status"] in ACTIVE]
    elif status == "closed":
        cases = [c for c in cases if c["status"] in CLOSED]
    elif status:
        cases = [c for c in cases if c["status"] == status]
    cases.sort(key=lambda c: (c["status"] in CLOSED, c.get("priority_rank") or 999, c["case_id"]))
    return cases


def get_case(case_id: str) -> dict:
    row = db.query_one("SELECT * FROM cases WHERE case_id=?", (case_id,))
    if not row:
        raise CaseError(f"case {case_id} not found", 404)
    case = _parse_case(row)
    case["audit"] = [_parse_audit(a) for a in db.query(
        "SELECT * FROM audit_log WHERE entity_type='case' AND entity_id=? ORDER BY id", (case_id,))]
    wo_audit = []
    for wo_id in case["linked_work_orders"]:
        wo_audit.extend(_parse_audit(a) for a in db.query(
            "SELECT * FROM audit_log WHERE entity_type='work_order' AND entity_id=? ORDER BY id", (wo_id,)))
    case["work_order_audit"] = wo_audit
    case["work_orders"] = db.query(
        f"SELECT * FROM work_orders WHERE wo_id IN ({', '.join('?' for _ in case['linked_work_orders'])})",
        case["linked_work_orders"]) if case["linked_work_orders"] else []
    return case


def _parse_audit(row: dict) -> dict:
    row = dict(row)
    row["details"] = loads(row.get("details"), {})
    return row


def apply_action(case_id: str, payload: dict, clock_iso: str) -> dict:
    case = db.query_one("SELECT * FROM cases WHERE case_id=?", (case_id,))
    if not case:
        raise CaseError(f"case {case_id} not found", 404)
    action = (payload.get("action") or "").strip()
    if action not in ACTIONS:
        raise CaseError(f"unknown action '{action}' (allowed: {', '.join(ACTIONS)})", 400)
    allowed_from, to_status = ACTIONS[action]
    if case["status"] not in allowed_from:
        raise CaseError(f"action '{action}' is not allowed from status '{case['status']}'", 409)
    actor = (payload.get("actor") or "").strip()[:80] or "operator"
    actor_role = (payload.get("actor_role") or "").strip()[:60] or (
        "crew_lead" if action in ("acknowledge", "start") else "coordinator")
    note = (payload.get("note") or "").strip()[:1000] or None
    updates: dict = {}
    details: dict = {}

    if action == "assign":
        crew_id = payload.get("crew_id")
        if not crew_id:
            raise CaseError("crew_id is required to assign", 400)
        crew = db.query_one("SELECT * FROM crews WHERE crew_id=?", (crew_id,))
        if not crew:
            raise CaseError(f"crew {crew_id} not found", 404)
        if case["review_required"] and not payload.get("reviewed_evidence"):
            raise CaseError("Human review required: this item is flagged review_required. Confirm you reviewed the "
                            "evidence (reviewed_evidence=true). The platform never auto-dispatches.", 409)
        active = db.query("SELECT case_id FROM cases WHERE assigned_crew=? AND status IN "
                          "('assigned','acknowledged','investigating') AND case_id != ?", (crew_id, case_id))
        capacity = int(crew.get("max_jobs_per_shift") or 1)
        problems = []
        if crew.get("status") != "available":
            problems.append(f"crew status is '{crew.get('status')}'")
        if len(active) >= capacity:
            problems.append(f"crew at capacity ({len(active)}/{capacity})")
        if problems and not payload.get("override_capacity"):
            raise CaseError("Cannot assign: " + "; ".join(problems) + ". Use override with a note to proceed.", 409)
        if problems and not note:
            raise CaseError("An override requires a note explaining why", 400)
        owner = (payload.get("owner") or "").strip()[:80] or case.get("owner") or actor
        updates = {"assigned_crew": crew_id, "owner": owner}
        details = {"crew_id": crew_id, "crew_type": crew.get("crew_type"), "crew_name": crew.get("crew_name"),
                   "owner": owner, "reviewed_evidence": bool(payload.get("reviewed_evidence")),
                   "override": bool(problems), "override_reasons": problems,
                   "lane_at_assignment": case.get("lane"), "rank_at_assignment": case.get("priority_rank"),
                   "confidence_at_assignment": case.get("confidence")}
    elif action == "take_ownership":
        owner = (payload.get("owner") or "").strip()[:80] or actor
        updates = {"owner": owner}
        details = {"owner": owner, "previous_owner": case.get("owner")}
    elif action == "resolve":
        code = payload.get("resolution_code")
        if code not in RESOLUTION_CODES:
            raise CaseError(f"resolution_code required (one of: {', '.join(RESOLUTION_CODES)})", 400)
        updates = {"resolution": json.dumps({"code": code, "note": note, "resolved_by": actor,
                                             "resolved_at": _now(), "data_clock": clock_iso})}
        details = {"resolution_code": code}
    elif action == "dismiss":
        if not note:
            raise CaseError("Dismissal requires a note documenting why this is a false positive", 400)
        code = payload.get("resolution_code") or "no_leak_found"
        updates = {"resolution": json.dumps({"code": code, "note": note, "dismissed_by": actor,
                                             "false_positive": True, "resolved_at": _now(),
                                             "data_clock": clock_iso})}
        details = {"resolution_code": code, "false_positive": True}
    elif action == "escalate":
        if not note:
            raise CaseError("Escalation requires a note", 400)
        details = {"escalated_to": payload.get("escalate_to") or "zone supervisor"}
    elif action == "reopen":
        updates = {"resolution": None, "assigned_crew": None}
    elif action == "note":
        if not note:
            raise CaseError("note text required", 400)

    new_status = to_status or case["status"]
    updates["status"] = new_status
    updates["updated_at"] = _now()
    sets = ", ".join(f"{k}=?" for k in updates)
    with db.transaction() as conn:
        conn.execute(f"UPDATE cases SET {sets} WHERE case_id=?", [*updates.values(), case_id])
        audit("case", case_id, action, actor=actor, actor_role=actor_role, from_status=case["status"],
              to_status=new_status, note=note, details=details, data_clock=clock_iso, conn=conn)
    CASE_TRANSITIONS.labels(action).inc()
    return get_case(case_id)


def resolve_via_work_order(wo: dict, clock_iso: str) -> list[str]:
    """Scenario E: a work order closed in the field resolves the linked open case (owner preserved)."""
    resolved = []
    for case in db.query("SELECT * FROM cases WHERE dma_id=?", (wo["dma_id"],)):
        if case["status"] not in ACTIVE:
            continue
        linked = set(loads(case["linked_work_orders"], [])) | {wo["wo_id"]}
        resolution = {"code": wo.get("resolution_code") or "other", "note": wo.get("notes"),
                      "source": f"work_order {wo['wo_id']}", "closed_at": wo.get("closed_at"),
                      "resolved_by": f"wo-sync ({wo.get('assignee_role') or 'unassigned role'})",
                      "data_clock": clock_iso}
        with db.transaction() as conn:
            conn.execute("UPDATE cases SET status='resolved', resolution=?, linked_work_orders=?, updated_at=?"
                         " WHERE case_id=?", (json.dumps(resolution), json.dumps(sorted(linked)), _now(),
                                              case["case_id"]))
            audit("case", case["case_id"], "resolved_via_work_order", actor="wo-sync",
                  actor_role=wo.get("assignee_role"), from_status=case["status"], to_status="resolved",
                  note=f"{wo['wo_id']} closed {wo.get('closed_at')} – {wo.get('resolution_code')}: {wo.get('notes')}",
                  details={"wo_id": wo["wo_id"], "owner_preserved": case.get("owner"),
                           "crew_preserved": case.get("assigned_crew")}, data_clock=clock_iso, conn=conn)
        CASE_TRANSITIONS.labels("resolved_via_work_order").inc()
        resolved.append(case["case_id"])
    return resolved


def list_audit(entity_type: str | None = None, entity_id: str | None = None, epoch: str = "current",
               limit: int = 500) -> list[dict]:
    where, params = [], []
    if entity_type:
        where.append("entity_type=?")
        params.append(entity_type)
    if entity_id:
        where.append("entity_id=?")
        params.append(entity_id)
    if epoch == "current":
        where.append("epoch=?")
        params.append(current_epoch())
    sql = "SELECT * FROM audit_log" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY id DESC LIMIT ?"
    params.append(int(limit))
    return [_parse_audit(r) for r in db.query(sql, params)]


def audit_csv(epoch: str = "all") -> str:
    rows = list(reversed(list_audit(epoch=epoch, limit=100000)))
    buf = io.StringIO()
    writer = csv.writer(buf)
    cols = ["id", "epoch", "at", "data_clock", "entity_type", "entity_id", "action", "actor", "actor_role",
            "from_status", "to_status", "note", "details"]
    writer.writerow(cols)
    for r in rows:
        writer.writerow([json.dumps(r[c], ensure_ascii=False) if c == "details" else r.get(c) for c in cols])
    return buf.getvalue()
