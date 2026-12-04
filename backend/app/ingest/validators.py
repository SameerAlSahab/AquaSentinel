"""Type coercion + JSON-schema validation + semantic checks for every ingest entity.

Pipeline for one CSV/JSON row:
  1. coerce_row()      CSV strings -> typed values ('' / 'null' -> None, flags split on '|')
  2. schema_errors()   validate against the official Data_Pack/schemas/*.schema.json
  3. semantic_checks() rules the schema cannot express (DMA exists, time order, plausibility)
Any error rejects the row; warnings keep the row but are recorded.
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any

from .. import config

try:  # jsonschema is a hard requirement, but keep ingest alive if it is missing
    from jsonschema import Draft202012Validator
except Exception:  # pragma: no cover
    Draft202012Validator = None  # type: ignore

ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$")
NULL_TOKENS = {"", "null", "none", "nan", "n/a"}
TEXT_FIELDS = {"text", "notes"}

# type codes: str | nstr (nullable str) | num | nnum | int | ts | nts | flags
FIELD_TYPES: dict[str, dict[str, str]] = {
    "dma_master": {
        "dma_id": "str", "name": "str", "zone_code": "str", "centroid_lat": "num",
        "centroid_lon": "num", "population_est": "int", "pipe_km_est": "num", "parent_dma_id": "nstr",
    },
    "dma_metrics": {
        "dma_id": "str", "ts": "ts", "metered_consumption_kl": "num", "night_flow_kl_h": "num",
        "inflow_kl": "num", "data_quality_flags": "flags", "ground_truth_tag": "nstr",
    },
    "citizen_reports": {
        "report_id": "str", "ts": "ts", "channel": "str", "text": "str", "language": "str",
        "landmark": "nstr", "dma_id_hint": "nstr", "lat": "nnum", "lon": "nnum", "duplicate_of": "nstr",
    },
    "work_orders": {
        "wo_id": "str", "dma_id": "str", "opened_at": "ts", "type": "str", "status": "str",
        "priority_hint": "str", "sla_hours_remaining": "num", "assignee_role": "nstr",
        "closed_at": "nts", "resolution_code": "nstr", "notes": "nstr",
    },
    "pressure_events": {
        "event_id": "str", "dma_id": "str", "ts_start": "ts", "ts_end": "nts", "severity": "str",
        "pressure_kpa": "num", "sensor_id": "str", "feed_status": "str",
    },
    "critical_sites": {
        "site_id": "str", "name": "str", "site_type": "str", "dma_id": "str", "lat": "num", "lon": "num",
    },
    "crews": {
        "crew_id": "str", "crew_name": "str", "crew_type": "str", "assignee_role": "nstr",
        "shift": "str", "shift_start": "ts", "shift_end": "ts", "status": "str",
        "base_zone_code": "nstr", "max_jobs_per_shift": "int",
    },
    "landmark_gazetteer": {
        "landmark_id": "str", "landmark": "str", "aliases": "str", "dma_id": "str",
        "lat": "num", "lon": "num",
    },
}

SCHEMA_FILES = {entity: f"{entity}.schema.json" for entity in FIELD_TYPES}
DMA_REF_FIELD = {
    "dma_metrics": "dma_id", "work_orders": "dma_id", "pressure_events": "dma_id",
    "critical_sites": "dma_id", "landmark_gazetteer": "dma_id",
}
# Generous bounding box around Dhaka for coordinate sanity checks.
LAT_RANGE = (23.4, 24.2)
LON_RANGE = (90.1, 90.8)


# --------------------------------------------------------------------------- time
def parse_ts(value: Any) -> datetime | None:
    """Strict ISO-8601 parser. Requires an explicit timezone; returns UTC datetime."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc) if value.tzinfo else None
    text = str(value).strip()
    if not ISO_RE.match(text):
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------- coercion
def coerce_row(entity: str, raw: dict) -> tuple[dict, list[str], list[str]]:
    types = FIELD_TYPES[entity]
    record: dict[str, Any] = {}
    errors: list[str] = []
    warnings: list[str] = []
    for field, ftype in types.items():
        value = raw.get(field)
        if isinstance(value, str):
            value = value.strip()
        is_null = value is None or (isinstance(value, str) and value.lower() in NULL_TOKENS)

        if ftype == "flags":
            if is_null:
                continue
            if isinstance(value, list):
                record[field] = [str(v).strip() for v in value if str(v).strip()]
            else:
                record[field] = [tok.strip() for tok in str(value).split("|") if tok.strip()]
            continue

        if is_null:
            if ftype.startswith("n"):
                record[field] = None
            continue  # omitted -> schema reports it if it is required

        if ftype in ("num", "nnum"):
            try:
                number = float(value)
                if math.isnan(number) or math.isinf(number):
                    raise ValueError
            except (TypeError, ValueError):
                errors.append(f"{field}: not a number")
                continue
            record[field] = number
        elif ftype == "int":
            try:
                number = float(value)
                if not number.is_integer():
                    raise ValueError
            except (TypeError, ValueError):
                errors.append(f"{field}: not an integer")
                continue
            record[field] = int(number)
        elif ftype in ("ts", "nts"):
            parsed = parse_ts(value)
            if parsed is None:
                errors.append(f"{field}: invalid timestamp (expected ISO-8601 UTC such as 2025-12-01T00:00:00Z)")
                continue
            record[field] = iso(parsed)
        else:
            record[field] = str(value)
    return record, errors, warnings


# ------------------------------------------------------------------ JSON schema
@lru_cache(maxsize=32)
def _validator(schema_name: str):
    if Draft202012Validator is None:
        return None
    path = config.DATA_PACK_DIR / "schemas" / schema_name
    if not path.exists():
        return None
    schema = json.loads(path.read_text(encoding="utf-8"))
    return Draft202012Validator(schema)


def _describe(err) -> str:
    loc = ".".join(str(p) for p in err.path) or "(record)"
    kind = err.validator
    if kind == "required":
        return err.message
    if kind == "enum":
        allowed = ", ".join(str(v) for v in err.validator_value)
        field = str(err.path[0]) if err.path else ""
        shown = "" if field in TEXT_FIELDS else f" '{err.instance}'"
        return f"{loc}: value{shown} not allowed (allowed: {allowed})"
    if kind == "minimum":
        return f"{loc}: below minimum {err.validator_value}"
    if kind == "maximum":
        return f"{loc}: above maximum {err.validator_value}"
    if kind == "type":
        return f"{loc}: wrong type (expected {err.validator_value})"
    if kind == "pattern":
        return f"{loc}: does not match required pattern {err.validator_value}"
    if kind == "maxLength":
        return f"{loc}: exceeds max length {err.validator_value}"
    return f"{loc}: {str(err.message)[:160]}"


def schema_errors(entity: str, record: dict, schema_name: str | None = None) -> list[str]:
    validator = _validator(schema_name or SCHEMA_FILES.get(entity, ""))
    if validator is None:
        return []
    errs = sorted(validator.iter_errors(record), key=lambda e: [str(p) for p in e.path])
    return [_describe(e) for e in errs]


# --------------------------------------------------------------- semantic rules
def semantic_checks(entity: str, record: dict, known_dmas: set[str]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    ref = DMA_REF_FIELD.get(entity)
    if ref and record.get(ref) and record[ref] not in known_dmas:
        errors.append(f"{ref}: unknown DMA '{record[ref]}' (absent from dma_master)")

    if entity == "dma_metrics":
        nf, inflow = record.get("night_flow_kl_h"), record.get("inflow_kl")
        if nf is not None and inflow is not None and inflow > 0 and nf * 24 >= inflow:
            warnings.append("night_flow_kl_h*24 >= inflow_kl (implausible; README says night flow < inflow/24)")
        if record.get("ground_truth_tag"):
            warnings.append("ground_truth_tag stored for offline validation only (never used for ranking)")

    elif entity == "citizen_reports":
        hint = record.get("dma_id_hint")
        if hint and hint not in known_dmas:
            warnings.append(f"dma_id_hint '{hint}' unknown -> ignored, DMA will be inferred")
            record["dma_id_hint"] = None
        lat, lon = record.get("lat"), record.get("lon")
        if (lat is None) != (lon is None):
            warnings.append("only one of lat/lon supplied -> location dropped")
            record["lat"] = record["lon"] = None
        elif lat is not None and not (LAT_RANGE[0] <= lat <= LAT_RANGE[1] and LON_RANGE[0] <= lon <= LON_RANGE[1]):
            warnings.append("lat/lon outside service area -> location dropped")
            record["lat"] = record["lon"] = None

    elif entity == "work_orders":
        if record.get("status") == "closed" and not record.get("closed_at"):
            warnings.append("status closed without closed_at")

    elif entity == "pressure_events":
        start, end = parse_ts(record.get("ts_start")), parse_ts(record.get("ts_end"))
        if start and end and end < start:
            errors.append("ts_end: earlier than ts_start")

    elif entity == "crews":
        start, end = parse_ts(record.get("shift_start")), parse_ts(record.get("shift_end"))
        if start and end and end <= start:
            errors.append("shift_end: must be after shift_start")

    elif entity == "dma_master":
        lat, lon = record.get("centroid_lat"), record.get("centroid_lon")
        if lat is not None and lon is not None and not (
            LAT_RANGE[0] <= lat <= LAT_RANGE[1] and LON_RANGE[0] <= lon <= LON_RANGE[1]
        ):
            warnings.append("centroid outside Dhaka bounding box")
    return errors, warnings


def redact_raw(raw: dict) -> dict:
    """Copy of a raw row safe to store in the rejection log (free text removed)."""
    out = {}
    for key, value in raw.items():
        if key is None:
            out["_extra_columns"] = "[present]"
            continue
        if key in TEXT_FIELDS and isinstance(value, str):
            out[key] = f"[redacted-text:{len(value)} chars]"
        else:
            out[key] = value
    return out
