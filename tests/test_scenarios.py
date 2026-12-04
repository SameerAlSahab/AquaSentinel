"""Scenario replays A–E behave as the problem statement requires."""
from conftest import item


def test_baseline_gul_is_top_suspected_loss(fresh):
    q = fresh.get("/api/v1/queue").json()
    gul = item(q, "DMA-GUL-014")
    assert gul["lane"] == "investigate"
    assert gul["physical_loss_probability"] > 0.8
    assert gul["rank"] <= 2
    assert gul["case_id"]
    assert gul["nrw_band_kl_day"] is not None
    assert gul["explanation"]["alert_bn"]


def test_scenario_a_billing_artifact_not_a_leak(fresh):
    fresh.post("/api/v1/scenarios/A/apply")
    jtr = item(fresh.get("/api/v1/queue").json(), "DMA-JTR-002")
    assert jtr["pattern"] == "billing_artifact"
    assert jtr["lane"] == "artifact"
    assert jtr["physical_loss_probability"] < 0.2
    assert any(p["id"] == "P4" for p in jtr["policies"])


def test_scenario_b_report_flood_is_verification_first(fresh):
    fresh.post("/api/v1/scenarios/B/apply")
    dhn = item(fresh.get("/api/v1/queue").json(), "DMA-DHN-003")
    assert dhn["lane"] == "verify_reports"
    assert dhn["review_required"] is True
    assert dhn["physical_loss_probability"] < 0.3
    assert any(p["id"] == "P1" for p in dhn["policies"])
    hyd = dhn["role_signals"]["hydraulic"]
    assert hyd["confidence"] < hyd["reliability"]          # hydraulic confidence lowered
    text = (dhn["recommended_action"] + " " + dhn["headline"]).lower()
    assert "confirmed" not in text
    incidents = fresh.get("/api/v1/reports/incidents").json()["incidents"]
    burst = [i for i in incidents if any(r.startswith("RPT-B-") for r in i["report_ids"])]
    assert len(burst) == 1
    assert burst[0]["n_reports"] == 10
    assert burst[0]["explicit_duplicates"] == 4
    assert burst[0]["similarity_duplicates"] == 5


def test_scenario_c_stale_pressure_degraded_mode(fresh):
    before = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    fresh.post("/api/v1/scenarios/C/apply")
    q = fresh.get("/api/v1/queue").json()
    gul, mdp, dhn = item(q, "DMA-GUL-014"), item(q, "DMA-MDP-007"), item(q, "DMA-DHN-003")
    assert (gul["feed_status"], mdp["feed_status"], dhn["feed_status"]) == ("stale", "offline", "live")
    assert gul["degraded"] and mdp["degraded"] and not dhn["degraded"]
    assert gul["confidence"] < before["confidence"]
    assert gul["confidence"] <= 0.55 and mdp["confidence"] <= 0.55
    assert gul["review_required"] and mdp["review_required"]
    assert any(p["id"] == "P7" for p in gul["policies"])
    detail = fresh.get("/api/v1/dmas/DMA-GUL-014").json()
    cur = detail["temporal"]["current"]
    assert cur["ts"] == "2025-12-01T00:00:00Z"              # original observation time kept
    assert cur["night_flow_kl_h"] == 21.5                     # last known value kept
    assert "stale" in cur["effective_flags"]
    assert cur["overlays"][0]["applies_at"] == "2025-12-01T18:00:00Z"
    assert detail["hydraulic"]["feed"]["last_live_at"] == "2025-12-01T14:32:00Z"
    assert fresh.get("/api/v1/meta").json()["global_ingest_status"] == "degraded"


def test_b_and_c_together_on_one_baseline(fresh):
    res = fresh.post("/api/v1/scenarios/replay", json={"ids": ["B", "C"], "reset": True})
    assert res.status_code == 200, res.text
    q = fresh.get("/api/v1/queue").json()
    assert item(q, "DMA-DHN-003")["lane"] == "verify_reports"
    assert item(q, "DMA-GUL-014")["degraded"] is True


def test_scenario_d_multi_cause(fresh):
    fresh.post("/api/v1/scenarios/D/apply")
    mdp = item(fresh.get("/api/v1/queue").json(), "DMA-MDP-007")
    assert mdp["pattern"] == "leak_and_surge"
    assert any(p["id"] == "P6" for p in mdp["policies"])


def test_scenario_e_closure_audit_and_rank_refresh(fresh):
    gul0 = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    case_id = gul0["case_id"]
    assert case_id
    fresh.post("/api/v1/scenarios/E/apply")
    wo = next(w for w in fresh.get("/api/v1/work-orders").json()["items"] if w["wo_id"] == "WO-8831")
    assert wo["status"] == "closed"
    assert wo["assignee_role"] == "crew_lead_night"          # ownership preserved
    assert wo["resolution_code"] == "leak_repaired"
    assert wo["closed_at"] == "2025-12-01T20:15:00Z"
    case = fresh.get(f"/api/v1/cases/{case_id}").json()
    assert case["status"] == "resolved"
    assert "resolved_via_work_order" in [a["action"] for a in case["audit"]]
    assert "wo_update_merged" in [a["action"] for a in case["work_order_audit"]]
    gul1 = item(fresh.get("/api/v1/queue").json(), "DMA-GUL-014")
    assert gul1["priority_score"] < gul0["priority_score"]
    assert gul1["lane"] in ("watch", "monitor")
