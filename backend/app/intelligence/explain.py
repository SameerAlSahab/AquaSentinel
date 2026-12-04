"""Explanation role (template-based, bound to stored evidence fields – no generative model).

Produces, for every queue item:
  * an English "priority case" card (format of problem statement section 8)
  * a Bangla operator alert with Bangla numerals
Every number in the text is read from the role outputs; nothing is invented. When a value is
not available the sentence is omitted rather than guessed.
"""
from __future__ import annotations

from .common import bn_num

SITE_BN = {"clinic": "ক্লিনিক", "school": "স্কুল", "hospital": "হাসপাতাল", "other": "গুরুত্বপূর্ণ স্থাপনা"}
CATEGORY_BN = {
    "low_pressure": "পানির চাপ কম থাকার", "no_water": "পানি না থাকার", "leak_visible": "পাইপ লিকের",
    "supply_unclear": "পানি সরবরাহ সংক্রান্ত", "water_quality": "পানির মান খারাপ থাকার",
    "waterlogging": "জলাবদ্ধতার", "other": "পানি সংক্রান্ত",
}
CONF_BN = {"High": "উচ্চ", "Medium": "মাঝারি", "Low": "কম"}
NEXT_STEP_BN = {
    "investigate": "পরবর্তী নিরাপদ পদক্ষেপ হলো শব্দ শনাক্তকারী যন্ত্র দিয়ে পাইপে লিক আছে কি না যাচাই করতে মাঠে দল পাঠানো; "
                   "লিক নিশ্চিত হওয়ার আগে খনন নয়।",
    "multi_cause": "চাহিদা বৃদ্ধি ও সম্ভাব্য লিক—দুটোই দেখা যাচ্ছে; পরবর্তী নিরাপদ পদক্ষেপ হলো লিকের অংশটি শব্দ শনাক্তকারী "
                   "যন্ত্র দিয়ে যাচাই করা।",
    "degraded": "পরবর্তী নিরাপদ পদক্ষেপ হলো প্রথমে সেন্সরের তথ্য যাচাই করা এবং শব্দ শনাক্তকারী দল দিয়ে লিক নিশ্চিত করা; "
                "বর্তমান তথ্যের ভিত্তিতে খনন করা যাবে না।",
    "verify_reports": "পরবর্তী নিরাপদ পদক্ষেপ হলো অভিযোগকারীদের সাথে যোগাযোগ করে এবং মাঠে পানির চাপ মেপে যাচাই করা; "
                      "এখনই মেরামত দল বা খননের প্রয়োজন নেই।",
    "artifact": "এটি বিলিং ব্যাচের কারণে তথ্যগত অসংগতি হতে পারে; পরবর্তী পদক্ষেপ হলো মিটার ও বিলিং তথ্য পর্যালোচনা করা, "
                "মাঠে দল পাঠানোর প্রয়োজন নেই।",
    "watch": "পরবর্তী ডেটা চক্রে আবার পর্যবেক্ষণ করুন; এখন মাঠে দল পাঠানোর প্রয়োজন নেই।",
    "monitor": "এই মুহূর্তে কোনো পদক্ষেপের প্রয়োজন নেই; পর্যবেক্ষণ চলবে।",
}


def _bn_landmark(name: str | None, landmarks: list[dict]) -> str | None:
    if not name:
        return None
    for lm in landmarks:
        if lm.get("landmark") == name:
            for alias in (lm.get("aliases") or "").split("|"):
                if any("ঀ" <= ch <= "৿" for ch in alias):
                    return alias
    return name


def build(item: dict, T: dict | None, H: dict | None, R: dict | None, landmarks: list[dict]) -> dict:
    # ---------------------------------------------------------------- English card
    ev_lines = []
    feats = (T or {}).get("features") or {}
    base = (T or {}).get("baseline") or {}
    if T and T.get("status") == "ok":
        if T.get("pattern") in ("physical_leak", "leak_and_surge", "watch") or abs(feats.get("nf_pct", 0)) >= 0.05:
            ev_lines.append(f"night flow {feats.get('nf_pct', 0) * 100:+.0f}% vs {base.get('n_rows')}d baseline")
        if T.get("pattern") == "billing_artifact":
            ev_lines.append(f"metered {feats.get('cons_pct', 0) * 100:+.0f}% with inflow "
                            f"{feats.get('inflow_pct', 0) * 100:+.0f}% (billing signature)")
        if T.get("pattern") in ("demand_surge", "leak_and_surge"):
            ev_lines.append(f"consumption {feats.get('cons_pct', 0) * 100:+.0f}% and inflow "
                            f"{feats.get('inflow_pct', 0) * 100:+.0f}%")
        if T.get("pattern") == "normal" and item.get("lane") == "verify_reports":
            ev_lines.append(f"night flow {feats.get('nf_pct', 0) * 100:+.1f}% (within baseline)")
    if R and R.get("raw_24h"):
        win = "6h" if R.get("raw_6h") else "24h"
        n = R.get("raw_6h") or R.get("raw_24h")
        ev_lines.append(f"{n} reports in {win} → {R.get('unique_incidents_24h')} incident(s) after dedup")
    if H:
        for wo in H.get("work_orders", []):
            if wo.get("status") in ("open", "assigned", "in_progress", "escalated") and wo.get("type") == "suspected_leak":
                ev_lines.append(f"{wo['wo_id']} open {wo['age_days']:.0f}d")
                break
        active = [e for e in H.get("events", []) if e["strength"] >= 0.2]
        if active:
            e = active[0]
            ev_lines.append(f"pressure {e['severity']} {e['pressure_kpa']} kPa ({e['state']})")

    impact_bits = []
    band = item.get("nrw_band_kl_day")
    if band:
        impact_bits.append(f"NRW band {band[0]}-{band[1]} kL/day")
    sites = item.get("critical_sites") or []
    if sites:
        s = sites[0]
        impact_bits.append(f"{s['site_type']} within {s['distance_m']} m")
    caveat = "; ".join(item.get("caveats", [])[:2]) or "none"
    if item.get("frozen_at"):
        caveat = f"Pressure feed {item.get('feed_status')} – hydraulic evidence frozen at last live reading " \
                 f"{item['frozen_at']}; " + caveat
    review = "REVIEW REQUIRED – " + "; ".join(item.get("review_reasons", [])[:2]) if item.get("review_required") \
        else "no review flag (operator still confirms dispatch)"
    card = "\n".join([
        f"PRIORITY CASE: {item['dma_id']} | Rank #{item['rank']} | Priority {item['priority_score']:.0f}/100",
        f"Pattern: {item.get('headline')}",
        f"Evidence: {'; '.join(ev_lines) or 'no significant evidence'}",
        f"Impact: {'; '.join(impact_bits) or 'no loss volume estimated'}",
        f"Confidence: {item.get('confidence_band')} ({item.get('confidence', 0) * 100:.0f}%) – {review}",
        f"Next step: {item.get('recommended_action')}",
        f"Caveat: {caveat}",
    ])

    # ---------------------------------------------------------------- Bangla alert
    bn = []
    lm = _bn_landmark((R or {}).get("top_landmark"), landmarks) or item["dma_id"]
    if R and R.get("raw_24h"):
        hours = 6 if R.get("raw_6h") else 24
        n = R.get("raw_6h") if R.get("raw_6h") else R.get("raw_24h")
        cats = R.get("categories") or {}
        main = max(cats, key=cats.get) if cats else "other"
        bn.append(f"{lm} এলাকায় গত {bn_num(hours)} ঘণ্টায় {CATEGORY_BN.get(main, 'পানি সংক্রান্ত')} "
                  f"{bn_num(n)}টি অভিযোগ এসেছে (ডুপ্লিকেট বাদে {bn_num(R.get('unique_incidents_24h') or 0)}টি ঘটনা)।")
    if T and T.get("status") == "ok":
        pct = feats.get("nf_pct", 0.0) * 100
        if T.get("pattern") == "billing_artifact":
            bn.append(f"{item['dma_id']} এলাকায় বিলিং ব্যাচের কারণে মিটারকৃত ব্যবহার হঠাৎ বেড়েছে, কিন্তু সরবরাহ (ইনফ্লো) "
                      f"অপরিবর্তিত—এটি তথ্যগত অসংগতি, লিক নয়।")
        elif pct >= 5:
            bn.append(f"{item['dma_id']} এলাকায় রাতে পানির প্রবাহ স্বাভাবিকের চেয়ে {bn_num(round(pct))}% বেশি।")
        else:
            bn.append(f"{item['dma_id']} এলাকায় রাতের প্রবাহ ও মিটারের তথ্য স্বাভাবিক সীমার মধ্যে আছে।")
        if T.get("pattern") in ("demand_surge", "leak_and_surge"):
            bn.append(f"গরমের কারণে চাহিদা প্রায় {bn_num(round(feats.get('cons_pct', 0) * 100))}% বেড়েছে।")
    if band:
        bn.append(f"সম্ভাব্য অতিরিক্ত ক্ষতি দৈনিক {bn_num(band[0])}–{bn_num(band[1])} কিলোলিটার।")
    if sites and item.get("is_action"):
        s = sites[0]
        bn.append(f"কাছেই একটি {SITE_BN.get(s['site_type'], 'গুরুত্বপূর্ণ স্থাপনা')} ({bn_num(s['distance_m'])} মিটার) রয়েছে।")
    feed = (H or {}).get("feed") or {}
    if feed.get("status") == "stale":
        bn.append(f"পানির চাপ মাপার সেন্সর থেকে তথ্য আসতে {bn_num(feed.get('staleness_min') or 0)} মিনিট দেরি হচ্ছে।")
    elif feed.get("status") == "offline":
        bn.append("পানির চাপ মাপার সেন্সর বর্তমানে বন্ধ (অফলাইন) আছে।")
    prefix = "তাই " if (item.get("degraded") or item.get("conflicts")) else ""
    bn.append(f"{prefix}এই মূল্যায়নের ওপর আস্থা {CONF_BN.get(item.get('confidence_band'), 'কম')}।")
    bn.append(NEXT_STEP_BN.get(item.get("lane"), NEXT_STEP_BN["monitor"]))
    if item.get("review_required"):
        bn.append("চূড়ান্ত সিদ্ধান্ত নিয়ন্ত্রণ কক্ষের দায়িত্বপ্রাপ্ত কর্মকর্তা নেবেন।")

    return {
        "card_en": card,
        "alert_bn": " ".join(bn),
        "generated_by": "template (bound to stored evidence fields; no generative model)",
        "evidence_fields": [e.get("source") for e in item.get("evidence", []) if e.get("source")],
    }
