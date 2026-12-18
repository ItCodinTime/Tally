"""Roster CSV import: one row per resident and bed.

Units are matched by (community, building, unit), case-insensitively; a unit
that does not exist yet is created. A row whose resident already holds a
current occupancy of the same bed in that unit is reported as a duplicate, so
importing the same file twice changes nothing.

``plan`` validates and previews without writing; ``apply`` writes the rows the
plan marked ok and skips the rest.
"""

from __future__ import annotations

import csv
import io
import re
from typing import Any

from mechus.estates import messaging, store

MAX_ROWS = 5000
MAX_BYTES = 2 * 1024 * 1024
COLUMNS = ("community", "building", "unit", "space", "bed", "name", "phone", "email", "term", "start", "end", "platform")

_ALIASES = {
    "community": "community", "property": "community", "property name": "community",
    "building": "building", "bldg": "building",
    "unit": "unit", "unit number": "unit", "apartment": "unit", "apt": "unit",
    "space": "space", "room": "space", "bedroom": "space",
    "bed": "bed", "bed label": "bed", "bed space": "bed",
    "name": "name", "resident": "name", "resident name": "name", "full name": "name", "student": "name", "student name": "name",
    "phone": "phone", "mobile": "phone", "cell": "phone", "phone number": "phone", "mobile number": "phone",
    "email": "email", "email address": "email",
    "term": "term", "academic term": "term", "lease term": "term",
    "start": "start", "start date": "start", "move in": "start", "move-in": "start", "lease start": "start",
    "end": "end", "end date": "end", "move out": "end", "move-out": "end", "lease end": "end",
    "platform": "platform", "phone type": "platform", "device": "platform",
}
_PLATFORMS = {"": "auto", "auto": "auto", "apple": "apple", "iphone": "apple", "ios": "apple",
              "android": "android"}


def _key(*parts: Any) -> tuple[str, ...]:
    return tuple(re.sub(r"\s+", " ", str(p or "")).strip().casefold() for p in parts)


def _phone_key(phone: str) -> str:
    return re.sub(r"[^\d+@a-z.]", "", phone.lower())


def _header(name: str) -> str:
    return _ALIASES.get(re.sub(r"[\s_]+", " ", name.strip().lower()).replace("﻿", ""), "")


def parse(text: str) -> list[dict[str, Any]]:
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Paste a CSV with a header row, or choose a CSV file")
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ValueError("The roster is larger than 2 MB; split it into smaller files")
    reader = csv.reader(io.StringIO(text.lstrip("﻿")))
    header = next(reader, None) or []
    fields = [_header(h) for h in header]
    if "unit" not in fields or "name" not in fields:
        raise ValueError("The header row needs at least unit and name columns (" + ", ".join(COLUMNS) + ")")
    rows = []
    for line, cells in enumerate(reader, start=2):
        if not any(c.strip() for c in cells):
            continue
        if len(rows) >= MAX_ROWS:
            raise ValueError(f"A roster can have at most {MAX_ROWS} rows")
        row: dict[str, Any] = {"line": line}
        for field, value in zip(fields, cells):
            if field and not row.get(field):
                row[field] = value.strip()
        rows.append(row)
    return rows


def _validate(row: dict[str, Any]) -> list[str]:
    errors = []
    if not row.get("unit"):
        errors.append("unit is required")
    if not row.get("name"):
        errors.append("name is required")
    phone = row.get("phone") or ""
    if not phone:
        errors.append("phone is required")
    elif not messaging.valid_handle(phone):
        errors.append("phone must be a full number like +15551234567")
    dates_ok = True
    for field in ("start", "end"):
        if row.get(field) and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", row[field]):
            errors.append(f"{field} must be YYYY-MM-DD")
            dates_ok = False
    if dates_ok and row.get("start") and row.get("end") and row["end"] < row["start"]:
        errors.append("end is before start")
    platform = str(row.get("platform") or "").strip().lower()
    if platform not in _PLATFORMS:
        errors.append("platform must be auto, apple or android")
    if row.get("email") and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", row["email"]):
        errors.append("email is not valid")
    return errors


def _unit_index(snapshot: dict[str, Any]) -> dict[tuple[str, ...], dict[str, Any]]:
    index = {}
    for p in snapshot["props"]:
        if p.get("sample"):
            continue
        for label in {p.get("unit") or "", p.get("name") or ""} - {""}:
            index.setdefault(_key(p.get("community"), p.get("building"), label), p)
    return index


def _seat_keys(snapshot: dict[str, Any]) -> set[tuple[str, ...]]:
    """(property id, person, bed) for every current occupancy already on file."""
    residents = {r["id"]: r for rows in snapshot["residents"].values() for r in rows}
    seats = set()
    for pid, rows in snapshot["occupancies"].items():
        for o in rows:
            if o.get("status") not in ("active", "notice", "future"):
                continue
            r = residents.get(o.get("resident_id")) or {}
            seats.add((pid, _phone_key(str(r.get("phone") or "")) or _key(r.get("name"))[0], _key(o.get("bed_label"))[0]))
    return seats


def plan(text: str, snapshot: dict[str, Any]) -> dict[str, Any]:
    rows = parse(text)
    units = _unit_index(snapshot)
    seats = _seat_keys(snapshot)
    new_units: dict[tuple[str, ...], str] = {}
    touched: set[str] = set()
    out = []
    for row in rows:
        errors = _validate(row)
        unit_key = _key(row.get("community"), row.get("building"), row.get("unit"))
        prop = units.get(unit_key)
        unit_ref = prop["id"] if prop else new_units.setdefault(unit_key, f"new:{len(new_units)}")
        seat = (unit_ref, _phone_key(row.get("phone") or "") or _key(row.get("name"))[0], _key(row.get("bed"))[0])
        if errors:
            action = "error"
        elif seat in seats:
            action = "duplicate"
        else:
            action = "create" if prop else "create_unit"
            seats.add(seat)
            touched.add(unit_ref)
        out.append({**{c: row.get(c, "") for c in COLUMNS}, "line": row["line"], "action": action, "errors": errors,
                    "property_id": prop["id"] if prop else ""})
    units_new = {r for r in touched if r.startswith("new:")}
    summary = {
        "rows": len(out),
        "ok": sum(1 for r in out if r["action"] in ("create", "create_unit")),
        "errors": sum(1 for r in out if r["action"] == "error"),
        "duplicates": sum(1 for r in out if r["action"] == "duplicate"),
        "units_new": len(units_new),
        "units_touched": len(touched),
        "residents_new": sum(1 for r in out if r["action"] in ("create", "create_unit")),
    }
    return {"rows": out, "summary": summary}


def apply(result: dict[str, Any]) -> dict[str, Any]:
    """Write the rows ``plan`` marked ok. Returns the plan with property/resident/occupancy ids filled in."""
    created_units: dict[tuple[str, ...], str] = {}
    for row in result["rows"]:
        if row["action"] not in ("create", "create_unit"):
            continue
        pid = row["property_id"]
        if not pid:
            unit_key = _key(row["community"], row["building"], row["unit"])
            pid = created_units.get(unit_key, "")
            if not pid:
                name = f"{row['building']} · {row['unit']}" if row["building"] else row["unit"]
                pid = store.create_property({"name": name, "kind": "student_housing", "community": row["community"],
                                             "building": row["building"], "unit": row["unit"]})["id"]
                created_units[unit_key] = pid
            row["property_id"] = pid
        resident = store.create_resident(pid, {
            "name": row["name"], "phone": row["phone"], "email": row["email"],
            "mobile_platform": _PLATFORMS[str(row.get("platform") or "").strip().lower()],
        })
        occupancy = store.create_occupancy(pid, {
            "resident_id": resident["id"], "status": "active", "academic_term": row["term"],
            "space_label": row["space"], "bed_label": row["bed"], "start_date": row["start"], "end_date": row["end"],
        })
        row["resident_id"], row["occupancy_id"] = resident["id"], occupancy["id"]
    return result
