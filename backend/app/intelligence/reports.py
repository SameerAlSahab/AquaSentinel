"""ROLE 3 – Citizen report intelligence (Bangla / English / Banglish).

Pipeline
  1. normalise    NFC, Bangla digits -> ASCII, chandrabindu removed, punctuation/hyphens -> space
  2. language     script analysis + Banglish lexicon; flags wrong labels (Banglish labelled 'en')
  3. concepts     cross-lingual concept tags (water, none, low, pressure, leak, dirty, ...)
  4. category     no_water / low_pressure / leak_visible / water_quality / waterlogging / ...
  5. landmarks    gazetteer alias matching (longest first); ambiguous areas flagged for review
  6. DMA mapping  hint -> landmark field -> text -> polygon -> nearest centroid; conflicts flagged
  7. dedup        explicit duplicate_of + TF-IDF char n-gram cosine + concept Jaccard + same landmark,
                  within the same DMA and a 3 h window -> incident clusters (union-find)
  8. volume       raw vs unique counts, Poisson burst test vs a background rate
A flood of near-identical posts counts as ONE incident; social reposts are down-weighted, so
volume alone never proves a leak.
"""
from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from datetime import timedelta

from .common import clamp, evidence, haversine_m, hours_between, iso, point_in_polygon
from ..logging_setup import redact

ROLE = "reports"
INCIDENT_WINDOW_H = 3.0
RECENCY_HALF_H = 12.0
LOOKBACK_H = 48.0
BACKGROUND_REPORTS_PER_DAY = 0.5   # assumed background rate for a 45k-population DMA
CHANNEL_WEIGHT = {"social": 0.5, "app": 0.9, "call_center": 1.0, "ward_booth": 1.0}

_BN_TO_ASCII = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_PUNCT = re.compile(r"[\-_,.;:!?।॥()\[\]{}\"'/\\|#@*+=~`<>…“”‘’]+")
_ZW = re.compile(r"[​‌‍﻿]")

# concept -> (exact tokens, prefixes). Bangla prefixes catch inflections (পানির, চাপে, রাতে).
LEXICON: dict[str, tuple[set[str], tuple[str, ...]]] = {
    "water": ({"জল", "water", "pani", "panir", "supply"}, ("পানি",)),
    "none": ({"নেই", "নাই", "না", "nai", "nei", "na", "no", "not", "without", "nothing", "none"}, ()),
    "dry": ({"dry", "shukna", "শুকনা"}, ()),
    "low": ({"কম", "কমে", "কমছে", "অল্প", "kom", "low", "weak", "slow"}, ("trickl",)),
    "pressure": ({"chap", "pressure"}, ("চাপ",)),
    "leak": ({"leak", "leaks", "leakage", "leaking", "burst", "fata", "লিক", "লিকেজ"}, ("ফুটো", "ফাট", "ফেটে")),
    "dirty": ({"dirty", "smell", "smelly", "brown", "muddy", "ghola", "moyla", "contaminated"},
              ("ময়লা", "ঘোলা", "দুর্গন্ধ", "গন্ধ")),
    "flood": ({"flood", "flooding", "waterlogging", "overflow", "overflowing", "জমে"}, ("জলাবদ্ধ", "বন্যা")),
    "night": ({"night", "raat", "rate", "raate"}, ("রাত",)),
    "help": ({"help", "sos", "please", "সাহায্য"}, ()),
}
BANGLISH = {"pani", "panir", "nai", "nei", "kom", "ase", "ashe", "asche", "matro", "khub", "chap", "ache",
            "hocche", "hoy", "ekdom", "raat", "theke", "bhai", "apa", "shob", "kichu", "dao", "koren",
            "kore", "keno", "shukna", "fata", "ghola", "moyla", "nai", "jacche", "lagbe"}
BANGLISH_WEAK = {"e", "te", "er", "na", "ki", "o"}

CATEGORY_WEIGHT = {"leak_visible": 1.0, "no_water": 0.8, "low_pressure": 0.7, "supply_unclear": 0.45,
                   "water_quality": 0.5, "waterlogging": 0.3, "other": 0.25}
SUPPLY_GROUP = {"leak_visible", "no_water", "low_pressure", "supply_unclear"}
CATEGORY_LABEL = {"leak_visible": "Visible leak / burst", "no_water": "No water", "low_pressure": "Low pressure",
                  "supply_unclear": "Supply issue (unclear)", "water_quality": "Water quality",
                  "waterlogging": "Waterlogging", "other": "Other"}

# Area names that span several DMAs – never guessed, always sent to review.
AMBIGUOUS_AREAS = {
    "mirpur": ["DMA-MDP-007", "DMA-MDP-019"],
    "মিরপুর": ["DMA-MDP-007", "DMA-MDP-019"],
}


# ------------------------------------------------------------------ text helpers
def normalize(text: str | None) -> str:
    t = unicodedata.normalize("NFC", text or "")
    t = _ZW.sub("", t)
    t = t.translate(_BN_TO_ASCII)
    t = t.replace("ঁ", "")  # chandrabindu: বেড়িবাঁধ == বেড়িবাধ
    t = t.lower()
    t = _PUNCT.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip()


def tokenize(norm: str) -> list[str]:
    return [tok for tok in norm.split(" ") if tok]


def detect_language(text: str) -> str:
    bn = sum(1 for ch in text if "ঀ" <= ch <= "৿")
    latin = sum(1 for ch in text if ch.isascii() and ch.isalpha())
    if bn and latin >= 3:
        return "mixed"
    if bn:
        return "bn"
    toks = tokenize(normalize(text))
    strong = [t for t in toks if t in BANGLISH]
    weak = [t for t in toks if t in BANGLISH_WEAK]
    if strong or len(weak) >= 2:
        return "banglish"
    return "en" if latin else "unknown"


def label_consistent(provided: str | None, detected: str) -> bool:
    if provided == detected:
        return True
    if detected == "banglish" and provided == "mixed":
        return True
    return False


def extract_concepts(tokens: list[str]) -> set[str]:
    found: set[str] = set()
    for tok in tokens:
        for concept, (exact, prefixes) in LEXICON.items():
            if tok in exact or (prefixes and tok.startswith(prefixes)):
                found.add(concept)
    if "dry" in found:
        found |= {"water", "none"}
    return found


def classify(concepts: set[str]) -> str:
    if "leak" in concepts:
        return "leak_visible"
    if "water" in concepts and "none" in concepts:
        return "no_water"
    if "low" in concepts or ("pressure" in concepts and "none" not in concepts):
        return "low_pressure"
    if "dirty" in concepts:
        return "water_quality"
    if "flood" in concepts:
        return "waterlogging"
    if "water" in concepts or "help" in concepts:
        return "supply_unclear"
    return "other"


# ------------------------------------------------------------------ gazetteer
def build_alias_index(landmarks: list[dict]) -> list[tuple[str, str, str, str]]:
    seen, index = set(), []
    for lm in landmarks:
        names = [lm["landmark"]] + [a for a in (lm.get("aliases") or "").split("|") if a]
        for alias in names:
            norm = normalize(alias)
            if len(norm) < 3 or (norm, lm["landmark_id"]) in seen:
                continue
            seen.add((norm, lm["landmark_id"]))
            index.append((norm, lm["landmark_id"], lm["dma_id"], lm["landmark"]))
    index.sort(key=lambda item: -len(item[0]))
    return index


def match_landmarks(norm_text: str, index) -> tuple[list[dict], list[dict]]:
    padded = f" {norm_text} "
    matches: dict[str, dict] = {}
    for alias, lm_id, dma_id, name in index:
        if alias.isascii():
            needle = f" {alias} "
            if needle in padded:
                padded = padded.replace(needle, " " + " " * len(alias) + " ")
                matches.setdefault(lm_id, {"landmark_id": lm_id, "landmark": name, "dma_id": dma_id, "alias": alias})
        elif alias in padded:
            padded = padded.replace(alias, " " * len(alias))
            matches.setdefault(lm_id, {"landmark_id": lm_id, "landmark": name, "dma_id": dma_id, "alias": alias})
    ambiguous = []
    for area, cands in AMBIGUOUS_AREAS.items():
        hit = (f" {area} " in padded) if area.isascii() else (area in padded)
        if hit:
            ambiguous.append({"area": area, "candidates": cands})
    return list(matches.values()), ambiguous


# ------------------------------------------------------------------ similarity
def _tfidf_cosine(texts: list[str]):
    n = len(texts)
    if n < 2:
        return [[1.0] * n for _ in range(n)]
    try:
        from sklearn.feature_extraction.text import TfidfVectorizer
        from sklearn.metrics.pairwise import cosine_similarity
        vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), min_df=1)
        mat = vec.fit_transform([t or " " for t in texts])
        return cosine_similarity(mat).tolist()
    except ValueError:  # empty vocabulary
        return [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]


def _jaccard(a: set, b: set) -> float:
    if not a and not b:
        return 0.0
    return len(a & b) / len(a | b)


class _UnionFind:
    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


def _poisson_sf(k: int, lam: float) -> float:
    """P(X >= k) for X ~ Poisson(lam)."""
    if k <= 0:
        return 1.0
    term, cdf = math.exp(-lam), 0.0
    for i in range(k):
        if i > 0:
            term *= lam / i
        cdf += term
    return max(0.0, 1.0 - cdf)


# ------------------------------------------------------------------ main
def resolve_dma(rep: dict, field_matches, text_matches, ambiguous, snap) -> dict:
    flags: list[str] = []
    hint = rep.get("dma_id_hint") if rep.get("dma_id_hint") in snap.dmas else None
    field_dmas = {m["dma_id"] for m in field_matches}
    text_dmas = {m["dma_id"] for m in text_matches}
    dma, method, conf = None, "unresolved", 0.0
    if hint:
        dma, method, conf = hint, "dma_id_hint", 0.9
        others = (field_dmas | text_dmas) - {hint}
        if others:
            flags.append(f"hint conflicts with landmark DMA {', '.join(sorted(others))}")
            conf = 0.5
    elif len(field_dmas) == 1:
        dma, method, conf = next(iter(field_dmas)), "landmark_field", 0.85
        if text_dmas - field_dmas:
            flags.append("text mentions a landmark in another DMA")
            conf = 0.55
    elif len(field_dmas) > 1:
        flags.append("landmark field matches several DMAs")
    elif len(text_dmas) == 1:
        dma, method, conf = next(iter(text_dmas)), "landmark_text", 0.75
    elif len(text_dmas) > 1:
        flags.append("text mentions landmarks in several DMAs")
    elif rep.get("lat") is not None and rep.get("lon") is not None:
        lat, lon = float(rep["lat"]), float(rep["lon"])
        for d_id, b in snap.boundaries.items():
            if point_in_polygon(lat, lon, b["geometry"]):
                dma = d_id
                method = "geo_polygon" if b["origin"] == "original" else "geo_polygon_generated"
                conf = 0.8 if b["origin"] == "original" else 0.6
                break
        if dma is None:
            best = None
            for d_id, d in snap.dmas.items():
                if d.get("centroid_lat") is None:
                    continue
                dist = haversine_m(lat, lon, d["centroid_lat"], d["centroid_lon"])
                if best is None or dist < best[1]:
                    best = (d_id, dist)
            if best and best[1] <= 1500:
                dma, method, conf = best[0], "geo_nearest_centroid", 0.5
    if dma is None and ambiguous:
        flags.append("ambiguous area '" + ambiguous[0]["area"] + "' could be "
                     + " or ".join(ambiguous[0]["candidates"]) + " – needs review")
    if dma is None and not flags:
        flags.append("no hint, landmark or coordinates – cannot map to a DMA")
    return {"dma_id": dma, "method": method, "confidence": conf, "flags": flags,
            "review": dma is None or conf < 0.6 or bool(flags)}


def analyze(snap) -> dict:
    clock = snap.clock
    index = build_alias_index(snap.landmarks)
    reports = [r for r in snap.reports if hours_between(clock, r["dt"]) <= 24 * 30]
    enriched: list[dict] = []
    for rep in reports:
        norm = normalize(rep.get("text"))
        tokens = tokenize(norm)
        concepts = extract_concepts(tokens)
        category = classify(concepts)
        lang = detect_language(rep.get("text") or "")
        field_matches, _ = match_landmarks(normalize(rep.get("landmark")), index) if rep.get("landmark") else ([], [])
        text_matches, ambiguous = match_landmarks(norm, index)
        mapping = resolve_dma(rep, field_matches, text_matches, ambiguous, snap)
        notes = []
        if "flood" in concepts and category == "no_water":
            notes.append("waterlogging mentioned but negated – classified as no water")
        enriched.append({
            "report_id": rep["report_id"], "ts": rep["ts"], "dt": rep["dt"], "channel": rep.get("channel"),
            "text": redact(rep.get("text") or ""), "normalized": norm, "tokens": tokens,
            "language_provided": rep.get("language"), "language_detected": lang,
            "language_label_ok": label_consistent(rep.get("language"), lang),
            "concepts": sorted(concepts), "category": category, "category_label": CATEGORY_LABEL[category],
            "landmark_field": rep.get("landmark"),
            "landmarks": [m["landmark"] for m in (field_matches or text_matches)],
            "landmark_ids": sorted({m["landmark_id"] for m in field_matches + text_matches}),
            "dma_id_hint": rep.get("dma_id_hint"), "dma_id": mapping["dma_id"], "dma_method": mapping["method"],
            "dma_confidence": mapping["confidence"], "mapping_flags": mapping["flags"],
            "review_required": mapping["review"], "lat": rep.get("lat"), "lon": rep.get("lon"),
            "duplicate_of": rep.get("duplicate_of"), "origin": rep.get("origin"),
            "ingest_warnings": rep.get("ingest_warnings") or [], "notes": notes,
        })

    n = len(enriched)
    cos = _tfidf_cosine([e["normalized"] for e in enriched])
    sigs = [set(e["concepts"]) | {f"lm:{x}" for x in e["landmark_ids"]} for e in enriched]
    pos = {e["report_id"]: i for i, e in enumerate(enriched)}
    uf = _UnionFind(n)
    link: dict[int, dict] = {}

    for j in range(n):
        ej = enriched[j]
        dup_target = ej.get("duplicate_of")
        if dup_target and dup_target in pos and pos[dup_target] != j:
            i = pos[dup_target]
            uf.union(i, j)
            link[j] = {"type": "explicit", "of": dup_target, "score": 1.0}
            continue
        best = None
        for i in range(j):
            ei = enriched[i]
            if not ei["dma_id"] or ei["dma_id"] != ej["dma_id"]:
                continue
            if abs(hours_between(ej["dt"], ei["dt"])) > INCIDENT_WINDOW_H:
                continue
            text_sim = cos[i][j]
            concept_sim = _jaccard(sigs[i], sigs[j])
            same_lm = bool(set(ei["landmark_ids"]) & set(ej["landmark_ids"]))
            group_ok = (ei["category"] in SUPPLY_GROUP and ej["category"] in SUPPLY_GROUP) or \
                ei["category"] == ej["category"]
            score = max(text_sim, concept_sim)
            if text_sim >= 0.5 or concept_sim >= 0.5 or (same_lm and group_ok) or (group_ok and score >= 0.3):
                method = "text_similarity" if text_sim >= concept_sim else "concept_similarity"
                if same_lm and score < 0.5:
                    method = "same_landmark_and_issue"
                if best is None or score > best["score"]:
                    best = {"type": "similarity", "of": ei["report_id"], "score": round(score, 3),
                            "method": method, "text_sim": round(text_sim, 3), "concept_sim": round(concept_sim, 3)}
        if best:
            uf.union(pos[best["of"]], j)
            link[j] = best

    # ---- incidents ------------------------------------------------------------
    groups: dict[int, list[int]] = {}
    for i in range(n):
        groups.setdefault(uf.find(i), []).append(i)
    incidents = []
    for k, (root, members) in enumerate(sorted(groups.items(), key=lambda kv: enriched[kv[1][0]]["dt"])):
        members.sort(key=lambda m: enriched[m]["dt"])
        inc_id = f"INC-{k + 1:03d}"
        # distinct wordings: identical normalised text or cosine >= 0.85
        wuf = _UnionFind(len(members))
        for a in range(len(members)):
            for b in range(a):
                ia, ib = members[a], members[b]
                if enriched[ia]["normalized"] == enriched[ib]["normalized"] or cos[ia][ib] >= 0.85:
                    wuf.union(a, b)
        wording_groups: dict[int, list[int]] = {}
        for a in range(len(members)):
            wording_groups.setdefault(wuf.find(a), []).append(members[a])
        channels = Counter(enriched[m]["channel"] for m in members)
        categories = Counter(enriched[m]["category"] for m in members)
        main_cat = categories.most_common(1)[0][0]
        eff_n = sum(max(CHANNEL_WEIGHT.get(enriched[m]["channel"], 0.7) for m in grp)
                    for grp in wording_groups.values()) + 0.5 * (len(channels) - 1)
        last_dt = max(enriched[m]["dt"] for m in members)
        first_dt = min(enriched[m]["dt"] for m in members)
        hours_since = max(0.0, hours_between(clock, last_dt))
        recency = math.exp(-hours_since / RECENCY_HALF_H)
        strength = CATEGORY_WEIGHT[main_cat] * (1 - math.exp(-eff_n / 3.0)) * recency
        coords = [(enriched[m]["lat"], enriched[m]["lon"]) for m in members if enriched[m]["lat"] is not None]
        centroid = [sum(c[0] for c in coords) / len(coords), sum(c[1] for c in coords) / len(coords)] if coords else None
        dmas = Counter(enriched[m]["dma_id"] for m in members if enriched[m]["dma_id"])
        dma_id = dmas.most_common(1)[0][0] if dmas else None
        explicit = sum(1 for m in members if link.get(m, {}).get("type") == "explicit")
        similar = sum(1 for m in members if link.get(m, {}).get("type") == "similarity")
        landmarks = Counter(l for m in members for l in enriched[m]["landmarks"])
        social_share = channels.get("social", 0) / len(members)
        incident = {
            "incident_id": inc_id, "dma_id": dma_id, "report_ids": [enriched[m]["report_id"] for m in members],
            "n_reports": len(members), "explicit_duplicates": explicit, "similarity_duplicates": similar,
            "distinct_wordings": len(wording_groups), "channels": dict(channels), "social_share": round(social_share, 2),
            "categories": dict(categories), "main_category": main_cat, "category_label": CATEGORY_LABEL[main_cat],
            "first_ts": iso(first_dt), "last_ts": iso(last_dt), "duration_min": round(hours_between(last_dt, first_dt) * 60),
            "landmark": landmarks.most_common(1)[0][0] if landmarks else None,
            "centroid": centroid, "effective_independent_reports": round(eff_n, 2),
            "recency": round(recency, 3), "strength": round(strength, 4),
            "wording_groups": [[enriched[m]["report_id"] for m in grp] for grp in wording_groups.values()],
        }
        incidents.append(incident)
        for m in members:
            e = enriched[m]
            e["incident_id"] = inc_id
            lk = link.get(m)
            if m == members[0]:
                e["dup_status"] = "primary"
            elif lk and lk["type"] == "explicit":
                e["dup_status"] = "explicit_duplicate"
            else:
                e["dup_status"] = "similar_duplicate"
            e["dup_link"] = lk

    # ---- per-DMA aggregation ------------------------------------------------------
    by_dma: dict[str, dict] = {}
    for dma_id, dma in snap.dmas.items():
        dma_reports = [e for e in enriched if e["dma_id"] == dma_id]
        recent = [e for e in dma_reports if 0 <= hours_between(clock, e["dt"]) <= LOOKBACK_H]
        raw_6h = sum(1 for e in dma_reports if 0 <= hours_between(clock, e["dt"]) <= 6)
        raw_24h = sum(1 for e in dma_reports if 0 <= hours_between(clock, e["dt"]) <= 24)
        incs = [i for i in incidents if i["dma_id"] == dma_id and hours_between(clock, _parse(i["last_ts"])) <= LOOKBACK_H]
        inc_24 = [i for i in incs if hours_between(clock, _parse(i["last_ts"])) <= 24]
        prod = 1.0
        for inc in incs:
            prod *= 1 - inc["strength"]
        score = clamp(1 - prod)
        pop = dma.get("population_est") or 45000
        expected = BACKGROUND_REPORTS_PER_DAY * pop / 45000.0
        p_value = _poisson_sf(raw_24h, expected)
        unique_24h = len(inc_24)
        dup_ratio = round(1 - unique_24h / raw_24h, 3) if raw_24h else 0.0
        flood = raw_6h >= 5 and p_value < 0.01
        map_conf = [e["dma_confidence"] for e in recent] or [0.8]
        social_share = (sum(1 for e in recent if e["channel"] == "social") / len(recent)) if recent else 0.0
        reliability = clamp(sum(map_conf) / len(map_conf)) * (0.85 if social_share > 0.6 else 1.0)
        ev, caveats = [], []
        if raw_24h:
            ev.append(evidence(ROLE, "report_volume",
                               f"{raw_24h} reports in 24 h ({raw_6h} in 6 h) → {unique_24h} unique incident(s) after "
                               f"dedup ({dup_ratio:.0%} duplicates); background expectation {expected:.1f}/day, "
                               f"Poisson p={p_value:.2g}", "citizen_reports", raw_24h))
        for inc in incs[:3]:
            ev.append(evidence(ROLE, "incident",
                               f"{inc['incident_id']}: {inc['n_reports']} report(s), {inc['distinct_wordings']} distinct "
                               f"wording(s), channels {', '.join(f'{k}×{v}' for k, v in inc['channels'].items())}, "
                               f"'{inc['category_label']}' near {inc['landmark'] or 'unknown landmark'}",
                               f"incident/{inc['incident_id']}", inc["strength"]))
        if flood:
            caveats.append(f"Report flood: {raw_6h} reports in 6 h with {dup_ratio:.0%} duplicates – volume is not "
                           f"proof of a leak; social share {social_share:.0%}")
        unresolved_lm = [e for e in recent if e["review_required"]]
        if unresolved_lm:
            caveats.append(f"{len(unresolved_lm)} report(s) with uncertain DMA mapping sent to review")
        by_dma[dma_id] = {
            "dma_id": dma_id, "role": ROLE, "status": "ok", "report_score": round(score, 4),
            "reliability": round(reliability, 4), "raw_6h": raw_6h, "raw_24h": raw_24h,
            "unique_incidents_24h": unique_24h, "incidents_48h": len(incs), "dup_ratio": dup_ratio, "flood": flood,
            "p_value": round(p_value, 6), "expected_24h": round(expected, 2), "social_share": round(social_share, 2),
            "incident_ids": [i["incident_id"] for i in incs],
            "top_landmark": incs[0]["landmark"] if incs else None,
            "centroid": next((i["centroid"] for i in incs if i["centroid"]), None),
            "categories": dict(Counter(e["category"] for e in recent)),
            "channels": dict(Counter(e["channel"] for e in recent)),
            "evidence": ev, "caveats": caveats, "degraded": False,
        }

    for e in enriched:
        e.pop("dt", None)
        e.pop("tokens", None)
    review_queue = [e for e in enriched if e["review_required"] or not e["language_label_ok"]]
    stats = {
        "total": n,
        "explicit_duplicates": sum(1 for e in enriched if e.get("dup_status") == "explicit_duplicate"),
        "similarity_duplicates": sum(1 for e in enriched if e.get("dup_status") == "similar_duplicate"),
        "unique_incidents": len(incidents),
        "language_label_mismatches": sum(1 for e in enriched if not e["language_label_ok"]),
        "unresolved_or_ambiguous": sum(1 for e in enriched if e["review_required"]),
        "by_language_detected": dict(Counter(e["language_detected"] for e in enriched)),
        "by_category": dict(Counter(e["category"] for e in enriched)),
    }
    return {"reports": enriched, "incidents": incidents, "by_dma": by_dma, "review_queue": review_queue,
            "stats": stats}


def _parse(ts: str):
    from .common import parse_ts
    return parse_ts(ts)


__all__ = ["analyze", "normalize", "detect_language", "extract_concepts", "classify", "timedelta"]
