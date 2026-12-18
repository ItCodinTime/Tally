"""Verified resident responses for public condition reports.

The report URL is a bearer credential for reading a report, but it is not proof
that the person holding it is the resident.  Disputes therefore use a short-lived
one-time code delivered to the resident's saved iMessage handle.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import time
from pathlib import Path
from typing import Any

from mechus.estates import store
from mechus.filelock import lock_exclusive, unlock


class VerificationNotConfigured(RuntimeError):
    pass


class VerificationError(ValueError):
    pass


class VerificationCooldown(VerificationError):
    def __init__(self, retry_after: int) -> None:
        super().__init__(f"A verification code was already sent. Try again in {retry_after} seconds")
        self.retry_after = retry_after


def _int_env(name: str, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


def _key() -> bytes:
    # A dedicated key is preferred. The report signing key is a safe migration
    # fallback and keeps existing single-service deployments operational.
    value = ((os.getenv("MECHUS_DISPUTE_VERIFICATION_KEY") or "").strip()
             or (os.getenv("MECHUS_REPORT_SIGNING_KEY") or "").strip())
    if len(value) < 32:
        raise VerificationNotConfigured(
            "Verified disputes are unavailable: configure MECHUS_DISPUTE_VERIFICATION_KEY with at least 32 characters"
        )
    return value.encode("utf-8")


def _resident(insp: dict[str, Any]) -> dict[str, Any]:
    occupancy = store.get_occupancy(str(insp.get("occupancy_id") or ""))
    resident = store.get_resident(str((occupancy or {}).get("resident_id") or ""))
    if resident and str(resident.get("phone") or "").strip():
        return resident
    # Legacy reports predate occupancy records and stored the resident as the
    # embedded tenant contact on the property.
    prop = store.get_property(str(insp.get("property_id") or "")) or {}
    tenant = prop.get("tenant") if isinstance(prop.get("tenant"), dict) else {}
    if str(tenant.get("phone") or "").strip():
        return tenant
    raise VerificationError("No resident iMessage number is saved for this report")


def _slot(insp_id: str, finding_id: str) -> Path:
    digest = hashlib.sha256(f"{insp_id}\0{finding_id}".encode()).hexdigest()
    path = store.base_dir() / "dispute-verifications"
    path.mkdir(parents=True, exist_ok=True)
    return path / f"{digest}.json"


def _digest(challenge_id: str, code: str) -> str:
    return hmac.new(_key(), f"{challenge_id}:{code}".encode(), hashlib.sha256).hexdigest()


def _masked(handle: str) -> str:
    value = str(handle or "").strip()
    if "@" in value:
        local, _, domain = value.partition("@")
        return f"{local[:1]}***@{domain}"
    digits = re.sub(r"\D", "", value)
    return f"••• ••• {digits[-4:]}" if len(digits) >= 4 else "saved resident number"


def _locked(path: Path):
    """Open a stable sidecar that can coordinate challenge writes across workers."""
    lock_path = path.with_suffix(".lock")
    handle = open(lock_path, "a+b")
    if lock_path.stat().st_size == 0:
        handle.write(b"0")
        handle.flush()
    lock_exclusive(handle)
    return handle


def issue(insp: dict[str, Any], finding_id: str, sender) -> dict[str, Any]:
    """Send a new code with ``sender(phone, text)`` and persist only its digest."""
    key = _key()  # fail before contacting the provider
    del key
    resident = _resident(insp)
    phone = str(resident.get("phone") or "").strip()
    path = _slot(str(insp["id"]), finding_id)
    now = time.time()
    cooldown = _int_env("MECHUS_DISPUTE_CODE_COOLDOWN_S", 60, 15, 600)
    ttl = _int_env("MECHUS_DISPUTE_CODE_TTL_S", 600, 300, 1800)
    handle = _locked(path)
    try:
        existing = store._read_json(path)
        sent_at = float((existing or {}).get("sent_at") or 0) if isinstance(existing, dict) else 0
        if sent_at > now - cooldown and not (existing or {}).get("used_at"):
            raise VerificationCooldown(max(1, int(cooldown - (now - sent_at))))
        challenge_id = "v_" + secrets.token_urlsafe(18)
        code = f"{secrets.randbelow(1_000_000):06d}"
        sender(phone, f"Your Tally dispute verification code is {code}. It expires in {ttl // 60} minutes. Do not share this code.")
        record = {
            "version": 1,
            "challenge_id": challenge_id,
            "inspection_id": insp["id"],
            "finding_id": finding_id,
            "code_digest": _digest(challenge_id, code),
            "sent_at": now,
            "expires_at": now + ttl,
            "attempts": 0,
            "used_at": None,
            "destination_fingerprint": hmac.new(_key(), phone.encode(), hashlib.sha256).hexdigest(),
        }
        store._atomic_write_json(path, record)
    finally:
        unlock(handle)
        handle.close()
    return {"challenge_id": challenge_id, "expires_in": ttl, "destination": _masked(phone)}


def consume(insp: dict[str, Any], finding_id: str, challenge_id: str, code: str) -> dict[str, Any]:
    """Validate and atomically consume a code, returning audit-safe metadata."""
    if not re.fullmatch(r"v_[A-Za-z0-9_-]{16,64}", challenge_id or "") or not re.fullmatch(r"\d{6}", code or ""):
        raise VerificationError("Enter the six-digit verification code sent by iMessage")
    path = _slot(str(insp["id"]), finding_id)
    handle = _locked(path)
    try:
        record = store._read_json(path)
        if not isinstance(record, dict) or not hmac.compare_digest(str(record.get("challenge_id") or ""), challenge_id):
            raise VerificationError("That verification code is invalid or has been replaced")
        now = time.time()
        if record.get("used_at"):
            raise VerificationError("That verification code has already been used")
        if now > float(record.get("expires_at") or 0):
            raise VerificationError("That verification code has expired. Request a new one")
        attempts = int(record.get("attempts") or 0)
        if attempts >= 5:
            raise VerificationError("Too many incorrect attempts. Request a new verification code")
        expected = str(record.get("code_digest") or "")
        if not hmac.compare_digest(expected, _digest(challenge_id, code)):
            record["attempts"] = attempts + 1
            store._atomic_write_json(path, record)
            raise VerificationError("That verification code is incorrect")
        record["used_at"] = now
        record["attempts"] = attempts + 1
        store._atomic_write_json(path, record)
    finally:
        unlock(handle)
        handle.close()
    return {
        "channel": "imessage",
        "challenge_id": challenge_id,
        "verified_at": now,
        "destination_fingerprint": record["destination_fingerprint"],
    }


def delete_for_inspection(inspection_id: str) -> None:
    """Remove verification metadata when its inspection is deleted."""
    directory = store.base_dir() / "dispute-verifications"
    for path in directory.glob("*.json"):
        record = store._read_json(path)
        if isinstance(record, dict) and record.get("inspection_id") == inspection_id:
            path.unlink(missing_ok=True)
            path.with_suffix(".lock").unlink(missing_ok=True)
