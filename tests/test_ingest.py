"""Ingest: schema validation, rejection logging, labelled history, data quirks."""
from backend.app.db import db
from backend.app.intelligence.reports import classify, detect_language, extract_concepts, normalize, tokenize


def test_invalid_ingest_rejects_and_logs_all_rows(fresh):
    res = fresh.post("/api/v1/scenarios/invalid/apply")
    assert res.status_code == 200, res.text
    step = res.json()["steps"][0]
    assert step["rows_total"] == 6
    assert step["rejected"] == 6
    assert step["accepted"] == 0
    reasons = " | ".join(" ; ".join(r["reasons"]) for r in step["rejections"])
    assert "below minimum" in reasons            # negative consumption
    assert "invalid timestamp" in reasons        # not-a-timestamp
    assert "unknown DMA" in reasons              # DMA-XXX-999
    assert "unknown_flag" in reasons             # flag outside the enum
    assert "not a number" in reasons             # 'abc'
    assert "'dma_id' is a required property" in reasons  # empty dma_id
    logged = fresh.get("/api/v1/ingest/rejections").json()["items"]
    assert len([r for r in logged if r["source"] == "invalid_ingest.csv"]) == 6


def test_history_is_extended_and_labelled_and_originals_unchanged(fresh):
    summary = fresh.get("/api/v1/ingest/summary").json()
    origins = {r["origin"]: r["n"] for r in summary["metrics_by_origin"]}
    assert origins["original"] == 17
    assert origins["generated"] == 8 * 28
    row = db.query_one("SELECT * FROM dma_metrics WHERE dma_id='DMA-GUL-014' AND ts='2025-12-01T00:00:00Z'")
    assert row["origin"] == "original"
    assert (row["metered_consumption_kl"], row["night_flow_kl_h"], row["inflow_kl"]) == (706.0, 21.5, 778.0)
    gen = db.query("SELECT ts FROM dma_metrics WHERE dma_id='DMA-GUL-014' AND origin='generated' ORDER BY ts DESC")
    assert gen[0]["ts"] < "2025-11-28T00:00:00Z"   # generated rows never overlap originals


def test_null_literal_and_flag_split(fresh):
    wo = db.query_one("SELECT assignee_role FROM work_orders WHERE wo_id='WO-9100'")
    assert wo["assignee_role"] is None              # literal string 'null' -> NULL
    billing = db.query_one("SELECT data_quality_flags FROM dma_metrics WHERE dma_id='DMA-DHN-003' "
                           "AND ts='2025-11-30T00:00:00Z'")
    assert billing["data_quality_flags"] == '["billing_batch"]'


def test_reapplying_a_scenario_is_idempotent(fresh):
    first = fresh.post("/api/v1/scenarios/B/apply").json()
    second = fresh.post("/api/v1/scenarios/B/apply").json()
    assert first["steps"][0]["accepted"] == 10
    assert second["steps"][0]["accepted"] == 0
    assert second["steps"][0]["duplicates"] == 10


def test_language_detection_and_classification():
    assert detect_language("Mirpur 10 e shower e pani kom") == "banglish"   # labelled 'en' in the pack
    assert detect_language("Low pressure near Beribadh WASA line") == "en"
    assert detect_language("বেড়িবাধে পানি আসে না পুরো রাত") == "bn"
    assert classify(extract_concepts(tokenize(normalize("ধানমন্ডি ২৭-এ পানি নেই")))) == "no_water"
    assert classify(extract_concepts(tokenize(normalize("চাপ একদম কম")))) == "low_pressure"
    assert classify(extract_concepts(tokenize(normalize("WASA line dry Dhanmondi 27")))) == "no_water"
    assert normalize("বেড়িবাঁধ") == normalize("বেড়িবাধ")   # chandrabindu-insensitive matching
