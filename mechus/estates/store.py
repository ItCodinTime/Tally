"""File-backed store for properties, inspections, media and timelines.

Layout under ``MECHUS_ESTATES_DIR`` (default ``$MECHUS_NOTES_DIR/estates``)::

    properties/<pid>.json
    residents/<rid>.json
    occupancies/<oid>.json
    inspections/<iid>.json
    media/<iid>/<mid><ext>          originals (never modified)
    frames/<iid>/<fid>.jpg          keyframes / normalized photos
    evidence/<iid>/<name>.jpg       highlighted evidence crops
    audio/<iid>-<lang>.wav          spoken summaries
    timeline/<pid>.jsonl            iMessage + system events per property
    chats.json                      Chert chat id -> property id
    shares/<token>                  public report token -> inspection id

Production replaces this with Postgres + S3 (see docs/PROPERTIES.md); the API
surface stays the same.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

SCHEMA_VERSION = 2
DEFAULT_ORGANIZATION_ID = "org_default"

PROPERTY_KINDS = ("student_housing", "residential", "commercial", "warehouse", "land")
INSPECTION_KINDS = ("move_in", "move_out", "routine", "job", "survey")
CATEGORIES = ("defect", "new_damage", "pre_existing", "wear_and_tear", "cleaning", "missing", "resolved")
CHARGEABLE = ("new_damage", "cleaning", "missing")
SEVERITIES = ("minor", "moderate", "major")
REVIEW_STATES = ("pending", "confirmed", "dismissed")
OCCUPANCY_STATUSES = ("future", "active", "notice", "ended")
RESPONSIBILITY_SCOPES = ("undetermined", "resident", "shared", "property", "not_chargeable")
MOBILE_PLATFORMS = ("auto", "apple", "android")

STAGES = (
    ("ingest", "Reading your footage"),
    ("transcribe", "Transcribing narration (ElevenLabs)"),
    ("rooms", "Finding the rooms"),
    ("inspect", "Inspecting each room"),
    ("costs", "Estimating repair costs"),
    ("evidence", "Marking up the evidence"),
    ("summary", "Recording the audio summary (ElevenLabs)"),
)

_lock = threading.RLock()
_ID_RE = re.compile(r"^[a-z]_[A-Za-z0-9_-]{6,40}$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def base_dir() -> Path:
    explicit = (os.getenv("MECHUS_ESTATES_DIR") or "").strip()
    root = Path(explicit) if explicit else Path(os.getenv("MECHUS_NOTES_DIR", "mechus_notes")) / "estates"
    root.mkdir(parents=True, exist_ok=True)
    return root


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_urlsafe(9).replace('-', 'x').replace('_', 'y')}"


def valid_id(value: str, prefix: str) -> bool:
    return bool(value) and value.startswith(prefix + "_") and bool(_ID_RE.match(value))


def now() -> float:
    return time.time()


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=1)
        # Windows refuses to replace a file another thread has open for reading
        # (the dashboard polls while the pipeline writes); retry briefly.
        for attempt in range(20):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.02)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


# ---------------------------------------------------------------------------
# Bulk reads for list views
# ---------------------------------------------------------------------------

_SCAN_PREFIX = {"properties": "p_", "residents": "n_", "occupancies": "o_", "inspections": "i_"}
_scan_cache: dict[str, tuple[tuple[int, int, int], Any]] = {}
_scan_lock = threading.Lock()


def scan(kind: str) -> list[dict[str, Any]]:
    """Every record of one kind, read in one directory pass.

    List endpoints use this instead of ``list_*(pid)`` per property, which re-globs
    the whole folder for each property. Parsed files are reused until the file's
    mtime, size or inode changes, so writes from worker processes show up on the
    next call. The returned dicts are shared: treat them as read-only and go through
    ``get_*``/``update_*`` to change a record.
    """
    prefix = _SCAN_PREFIX[kind]
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    root = base_dir() / kind
    for path in root.glob(f"{prefix}*.json"):
        key = str(path)
        seen.add(key)
        try:
            st = path.stat()
        except OSError:
            continue
        sig = (st.st_mtime_ns, st.st_size, st.st_ino)
        with _scan_lock:
            hit = _scan_cache.get(key)
        if hit is not None and hit[0] == sig:
            value = hit[1]
        else:
            value = _read_json(path)
            with _scan_lock:
                _scan_cache[key] = (sig, value)
        if isinstance(value, dict):
            out.append(value)
    # Forget deleted records under this folder so the cache cannot grow without bound.
    root_key = str(root) + os.sep
    with _scan_lock:
        for key in [k for k in _scan_cache if k.startswith(root_key) and k not in seen]:
            del _scan_cache[key]
    return out


def group_by_property(records: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for record in records:
        out.setdefault(str(record.get("property_id") or ""), []).append(record)
    return out


# ---------------------------------------------------------------------------
# Properties
# ---------------------------------------------------------------------------

def _clean_contact(value: Any) -> dict[str, str]:
    if not isinstance(value, dict):
        return {"name": "", "phone": "", "language": "en", "mobile_platform": "auto"}
    phone = re.sub(r"[^\d+@a-zA-Z._-]", "", str(value.get("phone") or ""))[:64]
    lang = str(value.get("language") or "en").strip().lower()[:8] or "en"
    platform = str(value.get("mobile_platform") or "auto").strip().lower()
    if platform not in MOBILE_PLATFORMS:
        raise ValueError(f"mobile_platform must be one of {', '.join(MOBILE_PLATFORMS)}")
    if platform == "auto" and "@" in phone:
        platform = "apple"
    return {
        "name": str(value.get("name") or "").strip()[:80],
        "phone": phone,
        "language": lang,
        "mobile_platform": platform,
    }


def mobile_delivery(contact: dict[str, Any] | None) -> dict[str, str]:
    """Choose a full-capability mobile channel without guessing from a number.

    Apple-ID email is a deterministic FaceTime signal.  A saved platform choice
    is authoritative.  Otherwise SMS is the universal fallback because the
    browser walkthrough works on both Android and iPhone.
    """
    value = contact if isinstance(contact, dict) else {}
    phone = str(value.get("phone") or "").strip()
    platform = str(value.get("mobile_platform") or "auto").strip().lower()
    if platform == "apple" or (platform == "auto" and "@" in phone):
        return {"platform": "apple", "channel": "facetime", "reason": "saved" if platform == "apple" else "apple_id"}
    if platform == "android":
        return {"platform": "android", "channel": "sms", "reason": "saved"}
    return {"platform": "unknown", "channel": "sms", "reason": "universal_fallback"}


def _clean_date(value: Any, field: str) -> str:
    date = str(value or "").strip()
    if date and not _DATE_RE.fullmatch(date):
        raise ValueError(f"{field} must use YYYY-MM-DD")
    return date


def create_property(data: dict[str, Any]) -> dict[str, Any]:
    name = str(data.get("name") or "").strip()[:120]
    if not name:
        raise ValueError("Property name is required")
    kind = str(data.get("kind") or "student_housing")
    if kind not in PROPERTY_KINDS:
        raise ValueError(f"kind must be one of {', '.join(PROPERTY_KINDS)}")
    prop = {
        "schema_version": SCHEMA_VERSION,
        "id": new_id("p"),
        "organization_id": str(data.get("organization_id") or DEFAULT_ORGANIZATION_ID).strip()[:80],
        "name": name,
        "address": str(data.get("address") or "").strip()[:200],
        "kind": kind,
        "community": str(data.get("community") or "").strip()[:120],
        "building": str(data.get("building") or "").strip()[:80],
        "floor": str(data.get("floor") or "").strip()[:40],
        "unit": str(data.get("unit") or "").strip()[:40],
        "landlord": _clean_contact(data.get("landlord")),
        "tenant": _clean_contact(data.get("tenant")),
        "resident_ids": [],
        "occupancy_ids": [],
        "contractors": [],
        "chat_id": "",
        "created_at": now(),
        "updated_at": now(),
    }
    with _lock:
        _atomic_write_json(base_dir() / "properties" / f"{prop['id']}.json", prop)
    # Keep the legacy tenant input working while making resident + occupancy the
    # canonical relationship for all new student-housing records.
    prop = ensure_property_domain(prop["id"])
    occupancy_data = data.get("occupancy") if isinstance(data.get("occupancy"), dict) else {}
    occupancy = current_occupancy(prop["id"])
    if occupancy and occupancy_data:
        patch_occupancy(occupancy["id"], occupancy_data)
    return prop


def get_property(pid: str) -> dict[str, Any] | None:
    if not valid_id(pid, "p"):
        return None
    value = _read_json(base_dir() / "properties" / f"{pid}.json")
    return value if isinstance(value, dict) else None


def list_properties() -> list[dict[str, Any]]:
    out = []
    for path in (base_dir() / "properties").glob("p_*.json"):
        value = _read_json(path)
        if isinstance(value, dict):
            out.append(value)
    return sorted(out, key=lambda p: p.get("created_at", 0), reverse=True)


def update_property(pid: str, fn: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
    with _lock:
        prop = get_property(pid)
        if prop is None:
            raise KeyError(pid)
        fn(prop)
        prop["updated_at"] = now()
        _atomic_write_json(base_dir() / "properties" / f"{pid}.json", prop)
        return prop


def patch_property(pid: str, data: dict[str, Any]) -> dict[str, Any]:
    def apply(p: dict[str, Any]) -> None:
        for key in ("name", "address", "community", "building", "floor", "unit"):
            if key in data:
                p[key] = str(data[key] or "").strip()[:200]
        for key in ("landlord", "tenant"):
            if key in data:
                contact = _clean_contact(data[key])
                if isinstance(data[key], dict) and "mobile_platform" not in data[key]:
                    contact["mobile_platform"] = str((p.get(key) or {}).get("mobile_platform") or "auto")
                p[key] = contact
    prop = update_property(pid, apply)
    if "tenant" in data:
        active = list_occupancies(pid, active_only=True)
        occupancy = active[0] if len(active) == 1 else None
        resident = get_resident(str((occupancy or {}).get("resident_id") or ""))
        if resident is not None:
            contact = _clean_contact(data["tenant"])
            if isinstance(data["tenant"], dict) and "mobile_platform" not in data["tenant"]:
                contact["mobile_platform"] = str(resident.get("mobile_platform") or "auto")
            resident.update(contact, updated_at=now())
            _atomic_write_json(_resident_path(resident["id"]), resident)
        elif (prop.get("tenant") or {}).get("name") or (prop.get("tenant") or {}).get("phone"):
            ensure_property_domain(pid)
    return get_property(pid) or prop


# ---------------------------------------------------------------------------
# Residents + time-bound occupancy
# ---------------------------------------------------------------------------

def _resident_path(rid: str) -> Path:
    return base_dir() / "residents" / f"{rid}.json"


def _occupancy_path(oid: str) -> Path:
    return base_dir() / "occupancies" / f"{oid}.json"


def create_resident(pid: str, data: dict[str, Any]) -> dict[str, Any]:
    prop = get_property(pid)
    if prop is None:
        raise KeyError(pid)
    contact = _clean_contact(data)
    if not contact["name"] and not contact["phone"]:
        raise ValueError("Resident name or phone is required")
    resident = {
        "schema_version": SCHEMA_VERSION,
        "id": new_id("n"),
        "organization_id": prop.get("organization_id") or DEFAULT_ORGANIZATION_ID,
        "property_id": pid,
        **contact,
        "email": str(data.get("email") or "").strip().lower()[:190],
        "student_id": str(data.get("student_id") or "").strip()[:80],
        "created_at": now(),
        "updated_at": now(),
    }
    with _lock:
        _atomic_write_json(_resident_path(resident["id"]), resident)
        update_property(pid, lambda p: p.setdefault("resident_ids", []).append(resident["id"]))
    return resident


def get_resident(rid: str) -> dict[str, Any] | None:
    if not valid_id(rid, "n"):
        return None
    value = _read_json(_resident_path(rid))
    return value if isinstance(value, dict) else None


def patch_resident(rid: str, data: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        resident = get_resident(rid)
        if resident is None:
            raise KeyError(rid)
        contact = _clean_contact({**resident, **data})
        if not contact["name"] and not contact["phone"]:
            raise ValueError("Resident name or phone is required")
        resident.update(contact)
        for key, limit in (("email", 190), ("student_id", 80)):
            if key in data:
                resident[key] = str(data.get(key) or "").strip()[:limit]
        resident["updated_at"] = now()
        _atomic_write_json(_resident_path(rid), resident)
        return resident


def list_residents(pid: str) -> list[dict[str, Any]]:
    prop = get_property(pid)
    if prop is None:
        raise KeyError(pid)
    out = []
    for path in (base_dir() / "residents").glob("n_*.json"):
        value = _read_json(path)
        if isinstance(value, dict) and value.get("property_id") == pid:
            out.append(value)
    return sorted(out, key=lambda r: r.get("created_at", 0), reverse=True)


def create_occupancy(pid: str, data: dict[str, Any]) -> dict[str, Any]:
    prop = get_property(pid)
    if prop is None:
        raise KeyError(pid)
    rid = str(data.get("resident_id") or "")
    resident = get_resident(rid)
    if resident is None or resident.get("property_id") != pid:
        raise ValueError("resident_id must belong to this property")
    status = str(data.get("status") or "active")
    if status not in OCCUPANCY_STATUSES:
        raise ValueError(f"status must be one of {', '.join(OCCUPANCY_STATUSES)}")
    start_date = _clean_date(data.get("start_date"), "start_date")
    end_date = _clean_date(data.get("end_date"), "end_date")
    if start_date and end_date and end_date < start_date:
        raise ValueError("end_date cannot be before start_date")
    occupancy = {
        "schema_version": SCHEMA_VERSION,
        "id": new_id("o"),
        "organization_id": prop.get("organization_id") or DEFAULT_ORGANIZATION_ID,
        "property_id": pid,
        "resident_id": rid,
        "academic_term": str(data.get("academic_term") or "").strip()[:80],
        "space_label": str(data.get("space_label") or "").strip()[:80],
        "bed_label": str(data.get("bed_label") or "").strip()[:80],
        "start_date": start_date,
        "end_date": end_date,
        "status": status,
        "created_at": now(),
        "updated_at": now(),
    }
    with _lock:
        _atomic_write_json(_occupancy_path(occupancy["id"]), occupancy)
        update_property(pid, lambda p: p.setdefault("occupancy_ids", []).append(occupancy["id"]))
    return occupancy


def get_occupancy(oid: str) -> dict[str, Any] | None:
    if not valid_id(oid, "o"):
        return None
    value = _read_json(_occupancy_path(oid))
    return value if isinstance(value, dict) else None


def patch_occupancy(oid: str, data: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        occupancy = get_occupancy(oid)
        if occupancy is None:
            raise KeyError(oid)
        if "status" in data:
            status = str(data.get("status") or "")
            if status not in OCCUPANCY_STATUSES:
                raise ValueError(f"status must be one of {', '.join(OCCUPANCY_STATUSES)}")
            occupancy["status"] = status
        for key in ("start_date", "end_date"):
            if key in data:
                occupancy[key] = _clean_date(data.get(key), key)
        if occupancy.get("start_date") and occupancy.get("end_date") and occupancy["end_date"] < occupancy["start_date"]:
            raise ValueError("end_date cannot be before start_date")
        for key in ("academic_term", "space_label", "bed_label"):
            if key in data:
                occupancy[key] = str(data.get(key) or "").strip()[:80]
        occupancy["updated_at"] = now()
        _atomic_write_json(_occupancy_path(oid), occupancy)
        return occupancy


def list_occupancies(pid: str, *, active_only: bool = False) -> list[dict[str, Any]]:
    if get_property(pid) is None:
        raise KeyError(pid)
    out = []
    for path in (base_dir() / "occupancies").glob("o_*.json"):
        value = _read_json(path)
        if not isinstance(value, dict) or value.get("property_id") != pid:
            continue
        if active_only and value.get("status") not in ("active", "notice"):
            continue
        out.append(value)
    return sorted(out, key=lambda o: (o.get("start_date") or "", o.get("created_at", 0)), reverse=True)


def current_occupancy(pid: str) -> dict[str, Any] | None:
    rows = list_occupancies(pid, active_only=True)
    return rows[0] if rows else None


def ensure_property_domain(pid: str) -> dict[str, Any]:
    """Backfill a legacy embedded tenant into canonical resident/occupancy records."""
    with _lock:
        prop = get_property(pid)
        if prop is None:
            raise KeyError(pid)
        changed = False
        if prop.get("schema_version") != SCHEMA_VERSION:
            prop["schema_version"] = SCHEMA_VERSION
            changed = True
        if not prop.get("organization_id"):
            prop["organization_id"] = DEFAULT_ORGANIZATION_ID
            changed = True
        for key in ("resident_ids", "occupancy_ids"):
            if not isinstance(prop.get(key), list):
                prop[key] = []
                changed = True
        if changed:
            _atomic_write_json(base_dir() / "properties" / f"{pid}.json", prop)

        tenant = prop.get("tenant") if isinstance(prop.get("tenant"), dict) else {}
        if (tenant.get("name") or tenant.get("phone")) and not list_residents(pid):
            resident = create_resident(pid, tenant)
            create_occupancy(pid, {"resident_id": resident["id"], "status": "active"})
        return get_property(pid) or prop


# ---------------------------------------------------------------------------
# Inspections
# ---------------------------------------------------------------------------

def _inspection_path(iid: str) -> Path:
    return base_dir() / "inspections" / f"{iid}.json"


def create_inspection(pid: str, data: dict[str, Any]) -> dict[str, Any]:
    prop = get_property(pid)
    if prop is None:
        raise KeyError(pid)
    occupancy_id = str(data.get("occupancy_id") or "")
    if not occupancy_id:
        active = list_occupancies(pid, active_only=True)
        if len(active) > 1 and str(data.get("kind") or "move_in") in ("move_in", "move_out"):
            raise ValueError("occupancy_id is required when a unit has multiple current residents")
        occupancy_id = str((active[0] if active else {}).get("id") or "")
    elif (get_occupancy(occupancy_id) or {}).get("property_id") != pid:
        raise ValueError("occupancy_id must belong to this property")
    kind = str(data.get("kind") or "move_in")
    if kind not in INSPECTION_KINDS:
        raise ValueError(f"kind must be one of {', '.join(INSPECTION_KINDS)}")
    compare_to = str(data.get("compare_to") or "")
    if kind == "move_out" and not compare_to:
        # Default baseline: the latest ready move-in for this exact occupancy.
        # Legacy properties without occupancy records retain the old property-level behavior.
        previous = [
            i for i in list_inspections(pid)
            if i["kind"] == "move_in" and i["status"] == "ready"
            and (not occupancy_id or i.get("occupancy_id") == occupancy_id)
        ]
        compare_to = previous[0]["id"] if previous else ""
    if compare_to:
        base = get_inspection(compare_to)
        if base is None or base.get("property_id") != pid:
            raise ValueError("compare_to must be an inspection of the same property")
        if occupancy_id and base.get("occupancy_id") and base.get("occupancy_id") != occupancy_id:
            raise ValueError("compare_to must belong to the same occupancy")
    try:
        share_ttl_days = max(1, min(3650, int(os.getenv("MECHUS_REPORT_LINK_TTL_DAYS", "90"))))
    except ValueError:
        share_ttl_days = 90
    created_at = now()
    insp = {
        "schema_version": SCHEMA_VERSION,
        "id": new_id("i"),
        "organization_id": prop.get("organization_id") or DEFAULT_ORGANIZATION_ID,
        "property_id": pid,
        "occupancy_id": occupancy_id,
        "scope": {
            "space_label": str((data.get("scope") or {}).get("space_label") or "")[:80]
            if isinstance(data.get("scope"), dict) else "",
            "bed_label": str((data.get("scope") or {}).get("bed_label") or "")[:80]
            if isinstance(data.get("scope"), dict) else "",
            "shared": bool((data.get("scope") or {}).get("shared"))
            if isinstance(data.get("scope"), dict) else False,
        },
        "kind": kind,
        "label": str(data.get("label") or "").strip()[:80],
        "status": "draft",
        "stage": "",
        "progress": 0.0,
        "stages": [{"key": k, "label": label, "state": "pending", "detail": ""} for k, label in STAGES],
        "error": "",
        "compare_to": compare_to,
        "media": [],
        "frames": [],
        "transcript": None,
        "rooms": [],
        "findings": [],
        "totals": {},
        "summary_text": "",
        "audio": {},
        "share_token": secrets.token_urlsafe(18),
        "share_created_at": created_at,
        "share_expires_at": created_at + share_ttl_days * 86400,
        "share_revoked_at": None,
        "reviewed": False,
        "created_at": created_at,
        "processed_at": None,
        "warnings": [],
        "record_revision": 1,
        "updated_at": now(),
    }
    with _lock:
        _atomic_write_json(_inspection_path(insp["id"]), insp)
        shares = base_dir() / "shares"
        shares.mkdir(parents=True, exist_ok=True)
        (shares / insp["share_token"]).write_text(insp["id"], encoding="utf-8")
    return insp


def get_inspection(iid: str) -> dict[str, Any] | None:
    if not valid_id(iid, "i"):
        return None
    value = _read_json(_inspection_path(iid))
    return value if isinstance(value, dict) else None


def inspection_for_token(token: str) -> dict[str, Any] | None:
    if not token or not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", token):
        return None
    try:
        iid = (base_dir() / "shares" / token).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    insp = get_inspection(iid)
    if not insp or insp.get("share_token") != token or insp.get("share_revoked_at"):
        return None
    expires_at = float(insp.get("share_expires_at") or 0)
    return insp if not expires_at or expires_at > now() else None


def rotate_share_token(iid: str, *, ttl_days: int | None = None) -> dict[str, Any]:
    """Revoke the current bearer URL and issue a new expiring report URL."""
    if ttl_days is None:
        try:
            ttl_days = int(os.getenv("MECHUS_REPORT_LINK_TTL_DAYS", "90"))
        except ValueError:
            ttl_days = 90
    ttl_days = max(1, min(3650, int(ttl_days)))
    with _lock:
        insp = get_inspection(iid)
        if insp is None:
            raise KeyError(iid)
        old = str(insp.get("share_token") or "")
        if old:
            (base_dir() / "shares" / old).unlink(missing_ok=True)
        issued = now()
        token = secrets.token_urlsafe(18)
        insp.update(
            share_token=token,
            share_created_at=issued,
            share_expires_at=issued + ttl_days * 86400,
            share_revoked_at=None,
            record_revision=int(insp.get("record_revision") or 0) + 1,
            updated_at=issued,
        )
        _atomic_write_json(_inspection_path(iid), insp)
        shares = base_dir() / "shares"
        shares.mkdir(parents=True, exist_ok=True)
        (shares / token).write_text(iid, encoding="utf-8")
        return insp


def revoke_share_token(iid: str) -> dict[str, Any]:
    """Immediately invalidate a public report URL without deleting the report."""
    with _lock:
        insp = get_inspection(iid)
        if insp is None:
            raise KeyError(iid)
        token = str(insp.get("share_token") or "")
        if token:
            (base_dir() / "shares" / token).unlink(missing_ok=True)
        revoked = now()
        insp.update(
            share_revoked_at=revoked,
            record_revision=int(insp.get("record_revision") or 0) + 1,
            updated_at=revoked,
        )
        _atomic_write_json(_inspection_path(iid), insp)
        return insp


def ensure_share_token(iid: str) -> dict[str, Any]:
    insp = get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    expires_at = float(insp.get("share_expires_at") or 0)
    if insp.get("share_revoked_at") or (expires_at and expires_at <= now()):
        return rotate_share_token(iid)
    return insp


def list_inspections(pid: str) -> list[dict[str, Any]]:
    out = []
    for path in (base_dir() / "inspections").glob("i_*.json"):
        value = _read_json(path)
        if isinstance(value, dict) and value.get("property_id") == pid:
            out.append(value)
    return sorted(out, key=lambda i: i.get("created_at", 0), reverse=True)


def update_inspection(iid: str, fn: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
    with _lock:
        insp = get_inspection(iid)
        if insp is None:
            raise KeyError(iid)
        fn(insp)
        insp["record_revision"] = int(insp.get("record_revision") or 0) + 1
        insp["updated_at"] = now()
        _atomic_write_json(_inspection_path(iid), insp)
        return insp


def media_dir(iid: str) -> Path:
    return base_dir() / "media" / iid


def frames_dir(iid: str) -> Path:
    return base_dir() / "frames" / iid


def evidence_dir(iid: str) -> Path:
    return base_dir() / "evidence" / iid


def audio_dir() -> Path:
    path = base_dir() / "audio"
    path.mkdir(parents=True, exist_ok=True)
    return path


def resolve_asset(iid: str, kind: str, name: str) -> Path | None:
    """Safe path for a served asset (frames/evidence/audio) or None."""
    if not valid_id(iid, "i") or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", name or "") or ".." in name:
        return None
    roots = {"frames": frames_dir(iid), "evidence": evidence_dir(iid), "audio": audio_dir()}
    root = roots.get(kind)
    if root is None:
        return None
    if kind == "audio" and not name.startswith(iid + "-"):
        return None
    path = (root / name).resolve()
    if not str(path).startswith(str(root.resolve())) or not path.is_file():
        return None
    return path


# ---------------------------------------------------------------------------
# Timeline + chats
# ---------------------------------------------------------------------------

def append_event(pid: str, event: dict[str, Any]) -> dict[str, Any]:
    entry = {"id": new_id("e"), "ts": now(), **event}
    path = base_dir() / "timeline" / f"{pid}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with _lock, open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


def list_events(pid: str, limit: int = 200) -> list[dict[str, Any]]:
    path = base_dir() / "timeline" / f"{pid}.jsonl"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines[-max(1, limit):]:
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def update_event(pid: str, event_id: str, fn: Callable[[dict[str, Any]], None]) -> dict[str, Any] | None:
    path = base_dir() / "timeline" / f"{pid}.jsonl"
    with _lock:
        events = list_events(pid, limit=100000)
        found = None
        for ev in events:
            if ev.get("id") == event_id:
                fn(ev)
                found = ev
        if found is not None:
            tmp = path.with_suffix(".jsonl.tmp")
            tmp.write_text("".join(json.dumps(e, ensure_ascii=False) + "\n" for e in events), encoding="utf-8")
            os.replace(tmp, path)
        return found


def _chats_path() -> Path:
    return base_dir() / "chats.json"


def link_chat(chat_id: str, pid: str, *, kind: str = "group") -> None:
    with _lock:
        chats = _read_json(_chats_path()) or {}
        chats[chat_id] = {"property_id": pid, "kind": kind, "linked_at": now()}
        _atomic_write_json(_chats_path(), chats)


def property_for_chat(chat_id: str) -> str:
    chats = _read_json(_chats_path()) or {}
    entry = chats.get(chat_id) if isinstance(chats, dict) else None
    return str(entry.get("property_id") or "") if isinstance(entry, dict) else ""


def property_for_handle(handle: str) -> str:
    """Route a 1:1 message to a property by the sender's phone (landlord/tenant/contractor)."""
    if not handle:
        return ""
    matches: list[str] = []
    for prop in list_properties():
        people = [prop.get("landlord") or {}, prop.get("tenant") or {}, *(prop.get("contractors") or []),
                  *list_residents(prop["id"])]
        if any(_same_handle(p.get("phone", ""), handle) for p in people if isinstance(p, dict)):
            matches.append(prop["id"])
    # A direct message from a handle attached to multiple properties needs an
    # already-linked chat; choosing the first property would cross-file evidence.
    return matches[0] if len(matches) == 1 else ""


def _same_handle(a: str, b: str) -> bool:
    da, db = re.sub(r"\D", "", a or ""), re.sub(r"\D", "", b or "")
    if da and db:
        return da[-10:] == db[-10:]
    return bool(a) and a.strip().lower() == (b or "").strip().lower()


def role_for_handle(prop: dict[str, Any], handle: str) -> str:
    if _same_handle((prop.get("landlord") or {}).get("phone", ""), handle):
        return "landlord"
    if _same_handle((prop.get("tenant") or {}).get("phone", ""), handle):
        return "tenant"
    for resident in list_residents(prop["id"]):
        if _same_handle(resident.get("phone", ""), handle):
            return "tenant"  # Keep the Chert classifier's stable external role name.
    for c in prop.get("contractors") or []:
        if isinstance(c, dict) and _same_handle(c.get("phone", ""), handle):
            return "contractor"
    return "guest"


# ---------------------------------------------------------------------------
# Deletion
# ---------------------------------------------------------------------------

def delete_inspection(iid: str) -> None:
    import shutil
    from mechus.estates import disputes

    insp = get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    with _lock:
        # Finalized evidence reports carry resident details; delete them with the inspection.
        for d in (media_dir(iid), frames_dir(iid), evidence_dir(iid), base_dir() / "reports" / iid):
            shutil.rmtree(d, ignore_errors=True)
        for f in audio_dir().glob(f"{iid}-*.wav"):
            f.unlink(missing_ok=True)
        disputes.delete_for_inspection(iid)
        (base_dir() / "shares" / str(insp.get("share_token") or "x")).unlink(missing_ok=True)
        _inspection_path(iid).unlink(missing_ok=True)
        # Later move-outs that compared against this one lose their baseline link, not their data.
        for other in (base_dir() / "inspections").glob("i_*.json"):
            value = _read_json(other)
            if isinstance(value, dict) and value.get("compare_to") == iid:
                value["compare_to"] = ""
                _atomic_write_json(other, value)


def delete_property(pid: str) -> None:
    import shutil

    prop = get_property(pid)
    if prop is None:
        raise KeyError(pid)
    for insp in list_inspections(pid):
        delete_inspection(insp["id"])
    with _lock:
        for occupancy in list_occupancies(pid):
            _occupancy_path(occupancy["id"]).unlink(missing_ok=True)
        for resident in list_residents(pid):
            _resident_path(resident["id"]).unlink(missing_ok=True)
        (base_dir() / "timeline" / f"{pid}.jsonl").unlink(missing_ok=True)
        shutil.rmtree(base_dir() / "inbox" / pid, ignore_errors=True)
        chats = _read_json(_chats_path()) or {}
        if isinstance(chats, dict):
            chats = {k: v for k, v in chats.items() if not (isinstance(v, dict) and v.get("property_id") == pid)}
            _atomic_write_json(_chats_path(), chats)
        (base_dir() / "properties" / f"{pid}.json").unlink(missing_ok=True)
