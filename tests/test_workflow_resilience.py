"""Case workflow, human-review gate, resilience behaviour, ground-truth independence, observability."""
from backend.app.db import db
from conftest import item


def act(client, case_id, **payload):
    return client.post(f"/api/v1/cases/{case_id}/actions", json={"actor": "Test Operator", **payload})


def test_case_full_workflow(fresh):
    gul = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    cid = gul["case_id"]
    assert act(fresh, cid, action="start").status_code == 409          # cannot skip assignment
    r = act(fresh, cid, action="assign", crew_id="CREW-N1", owner="Coordinator A", reviewed_evidence=True)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "assigned" and r.json()["owner"] == "Coordinator A"
    assert act(fresh, cid, action="acknowledge", actor_role="crew_lead").json()["status"] == "acknowledged"
    assert act(fresh, cid, action="start").json()["status"] == "investigating"
    assert act(fresh, cid, action="resolve").status_code == 400         # resolution code required
    done = act(fresh, cid, action="resolve", resolution_code="leak_repaired", note="joint clamped")
    assert done.json()["status"] == "resolved"
    actions = [a["action"] for a in done.json()["audit"]]
    for expected in ("detected", "assign", "acknowledge", "start", "resolve"):
        assert expected in actions


def test_review_required_blocks_assignment_without_confirmation(fresh):
    fresh.post("/api/v1/scenarios/B/apply")
    dhn = item(fresh.get("/api/v1/queue").json(), "DMA-DHN-003")
    assert dhn["review_required"]
    blocked = act(fresh, dhn["case_id"], action="assign", crew_id="CREW-N1")
    assert blocked.status_code == 409 and "review" in blocked.json()["detail"].lower()
    ok = act(fresh, dhn["case_id"], action="assign", crew_id="CREW-N1", reviewed_evidence=True)
    assert ok.status_code == 200


def test_busy_crew_needs_audited_override(fresh):
    gul = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    r = act(fresh, gul["case_id"], action="assign", crew_id="CREW-N2", reviewed_evidence=True)
    assert r.status_code == 409
    r = act(fresh, gul["case_id"], action="assign", crew_id="CREW-N2", reviewed_evidence=True,
            override_capacity=True, note="repair crew freed early")
    assert r.status_code == 200
    assign_entry = [a for a in r.json()["audit"] if a["action"] == "assign"][-1]
    assert assign_entry["details"]["override"] is True


def test_one_role_down_fuses_remaining_roles(fresh):
    fresh.post("/api/v1/system/faults", json={"fault": "hydraulic_down", "enabled": True})
    gul = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    assert gul["role_signals"]["hydraulic"]["available"] is False
    assert gul["review_required"] and gul["confidence"] <= 0.6
    assert any(p["id"] == "P8" for p in gul["policies"])
    fresh.post("/api/v1/system/faults", json={"fault": "all_off"})


def test_fusion_failure_uses_fallback_ranker(fresh):
    fresh.post("/api/v1/system/faults", json={"fault": "fusion_down", "enabled": True})
    q = fresh.get("/api/v1/queue").json()
    assert q["mode"] == "fallback"
    assert all(i["review_required"] for i in q["items"])
    fresh.post("/api/v1/system/faults", json={"fault": "all_off"})
    assert fresh.get("/api/v1/queue").json()["mode"] == "normal"


def test_db_outage_serves_cached_snapshot_read_only(fresh):
    gul = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    fresh.post("/api/v1/system/faults", json={"fault": "db_down", "enabled": True})
    q = fresh.get("/api/v1/queue")
    assert q.status_code == 200 and q.json()["snapshot_stale"] is True
    assert fresh.get("/api/v1/cases").status_code == 503
    assert act(fresh, gul["case_id"], action="note", note="x").status_code == 503
    fresh.post("/api/v1/system/faults", json={"fault": "all_off"})
    assert fresh.get("/api/v1/queue").json()["snapshot_stale"] is False


def test_ground_truth_tag_is_not_a_ranking_feature(fresh):
    for sid in ("A", "B", "D"):
        fresh.post(f"/api/v1/scenarios/{sid}/apply")
    before = {i["dma_id"]: (i["priority_score"], i["lane"], i["confidence"]) for i in fresh.get("/api/v1/queue").json()["items"]}
    db.execute("UPDATE dma_metrics SET ground_truth_tag='physical_leak_onset'")
    fresh.post("/api/v1/fusion/run")
    after = {i["dma_id"]: (i["priority_score"], i["lane"], i["confidence"]) for i in fresh.get("/api/v1/queue").json()["items"]}
    assert before == after


def test_health_ready_metrics(client):
    assert client.get("/health").json()["status"] == "ok"
    assert client.get("/ready").status_code == 200
    body = client.get("/metrics").text
    assert "aqs_http_requests_total" in body and "aqs_fusion_runs_total" in body


def test_validation_endpoint_reads_tags_offline_only(fresh):
    fresh.post("/api/v1/scenarios/A/apply")
    v = fresh.get("/api/v1/validation").json()
    assert v["tagged_rows_in_scope"] >= 4
    assert "never a ranking feature" in v["note"]
