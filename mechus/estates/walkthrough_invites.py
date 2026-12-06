"""Short-lived, one-time browser invites for LiveKit walkthroughs.

The URL token is a bearer credential, so only its SHA-256 digest is persisted.  The
LiveKit API secret never reaches the browser; a successful exchange returns a separate,
room-scoped JWT with a much shorter lifetime.
"""

from __future__ import annotations

import hashlib
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any

from mechus.estates import store

DEFAULT_TTL_S = 30 * 60
MAX_TTL_S = 60 * 60
_lock = threading.RLock()


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _path_for(token: str) -> Path:
    return store.base_dir() / "walkthrough_invites" / f"{_digest(token)}.json"


def _claim_path_for(token: str) -> Path:
    return store.base_dir() / "walkthrough_invites" / f"{_digest(token)}.claimed"


def create(
    *,
    property_id: str,
    occupancy_id: str,
    meeting_id: str,
    mode: str,
    resident_name: str,
    ttl_s: int = DEFAULT_TTL_S,
) -> tuple[str, dict[str, Any]]:
    """Create an invite and return ``(raw_token, safe_record)``.

    The raw token is returned exactly once and deliberately omitted from the record.
    """
    ttl = max(60, min(int(ttl_s), MAX_TTL_S))
    token = secrets.token_urlsafe(32)
    created_at = time.time()
    record: dict[str, Any] = {
        "version": 1,
        "token_hash": _digest(token),
        "property_id": property_id,
        "occupancy_id": occupancy_id,
        "meeting_id": meeting_id,
        "mode": mode,
        "resident_name": resident_name[:80],
        "created_at": created_at,
        "expires_at": created_at + ttl,
        "consumed_at": None,
        "revoked_at": None,
    }
    with _lock:
        store._atomic_write_json(_path_for(token), record)
    return token, dict(record)


def inspect(token: str) -> dict[str, Any] | None:
    if not token or len(token) > 160:
        return None
    value = store._read_json(_path_for(token))
    if not isinstance(value, dict):
        return None
    if not secrets.compare_digest(str(value.get("token_hash") or ""), _digest(token)):
        return None
    return value


def consume(token: str, *, at: float | None = None) -> dict[str, Any]:
    """Atomically consume an invite once, rejecting expired/replayed links."""
    now = time.time() if at is None else float(at)
    with _lock:
        record = inspect(token)
        if record is None:
            raise KeyError("invite")
        if record.get("revoked_at"):
            raise ValueError("This walkthrough link was revoked")
        if float(record.get("expires_at") or 0) <= now:
            raise ValueError("This walkthrough link expired")
        if record.get("consumed_at") or _claim_path_for(token).exists():
            raise ValueError("This walkthrough link has already been used")
        # O_EXCL is the cross-process compare-and-set. This stays safe when several
        # gunicorn workers receive the same bearer link at the same time.
        claim = _claim_path_for(token)
        claim.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd = os.open(claim, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            raise ValueError("This walkthrough link has already been used") from None
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(str(now))
        record["consumed_at"] = now
        store._atomic_write_json(_path_for(token), record)
        return dict(record)


def release(token: str, *, consumed_at: float) -> bool:
    """Release this caller's claim when the walkthrough worker did not start.

    ``consumed_at`` is a compare-and-set value: a stale failing request cannot
    release a newer successful claim.  The claim file remains in place until
    after the record is updated, so another process never observes a partially
    released invite as available.
    """
    with _lock:
        record = inspect(token)
        if record is None or record.get("revoked_at"):
            return False
        claimed_at = float(record.get("consumed_at") or 0)
        if not claimed_at or claimed_at != float(consumed_at):
            return False
        record["consumed_at"] = None
        store._atomic_write_json(_path_for(token), record)
        try:
            _claim_path_for(token).unlink()
        except FileNotFoundError:
            pass
        return True


def revoke(token: str) -> bool:
    with _lock:
        record = inspect(token)
        if record is None:
            return False
        record["revoked_at"] = time.time()
        store._atomic_write_json(_path_for(token), record)
        return True
