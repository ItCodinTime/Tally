"""Staff sign-in for the Tally dashboard.

Staff accounts live in ``auth/staff/<id>.json`` under the estates store, with
scrypt password hashes (Werkzeug). A sign-in creates a server-side session:
the browser holds only a random session id in an HttpOnly cookie, and the
store keeps its SHA-256, so signing out or disabling an account takes effect
on the next request and a leaked store does not leak live sessions.

Sign-in is switched on as soon as one active staff account exists. The first
admin comes from ``MECHUS_ADMIN_EMAIL`` + ``MECHUS_ADMIN_PASSWORD`` on first
use, or from ``python -m mechus.estates.auth create-admin``. The shared
``MECHUS_API_KEY`` keeps working for workers and scripts.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import os
import re
import secrets
import sys
import threading
import time
from pathlib import Path
from typing import Any

from werkzeug.security import check_password_hash, generate_password_hash

from mechus.estates import store

COOKIE = "tally_session"
ROLES = ("admin", "staff")
MIN_PASSWORD = 10
SESSION_TTL_S = 7 * 86400          # absolute lifetime
SESSION_IDLE_S = 24 * 3600         # signed out after a day without use
_TOUCH_EVERY_S = 300
_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$")

# Login throttling: failures per email and per client address in a sliding window.
LOGIN_WINDOW_S = 15 * 60
MAX_FAILS_PER_EMAIL = 5
MAX_FAILS_PER_IP = 20
_fails: dict[str, list[float]] = {}
_fails_lock = threading.Lock()
_lock = threading.RLock()
_bootstrapped: set[str] = set()
# A real hash to compare against when the email is unknown, so timing does not reveal accounts.
_DUMMY_HASH = generate_password_hash("not-a-real-password", method="scrypt")


class AuthError(Exception):
    def __init__(self, message: str, status: int = 401, code: str = "auth_failed", retry_after: int = 0):
        super().__init__(message)
        self.status, self.code, self.retry_after = status, code, retry_after


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def _root() -> Path:
    return store.base_dir() / "auth"


def _staff_path(sid: str) -> Path:
    return _root() / "staff" / f"{sid}.json"


def _session_path(digest: str) -> Path:
    return _root() / "sessions" / f"{digest}.json"


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def public(staff: dict[str, Any] | None) -> dict[str, Any] | None:
    if not staff:
        return None
    return {k: staff.get(k) for k in ("id", "email", "name", "role", "active", "created_at", "last_login_at")}


def list_staff() -> list[dict[str, Any]]:
    out = []
    for path in (_root() / "staff").glob("s_*.json"):
        value = store._read_json(path)
        if isinstance(value, dict):
            out.append(value)
    return sorted(out, key=lambda s: s.get("created_at", 0))


def get_staff(sid: str) -> dict[str, Any] | None:
    if not store.valid_id(sid, "s"):
        return None
    value = store._read_json(_staff_path(sid))
    return value if isinstance(value, dict) else None


def find_by_email(email: str) -> dict[str, Any] | None:
    email = (email or "").strip().casefold()
    return next((s for s in list_staff() if s.get("email") == email), None)


def _check_password(password: str) -> str:
    if not isinstance(password, str) or len(password) < MIN_PASSWORD:
        raise ValueError(f"Password must be at least {MIN_PASSWORD} characters")
    if len(password) > 256:
        raise ValueError("Password is too long")
    return password


def create_staff(email: str, password: str, *, name: str = "", role: str = "staff") -> dict[str, Any]:
    email = (email or "").strip().casefold()
    if not _EMAIL_RE.match(email):
        raise ValueError("Enter a valid email address")
    if role not in ROLES:
        raise ValueError("role must be admin or staff")
    _check_password(password)
    with _lock:
        if find_by_email(email):
            raise ValueError("A staff account with that email already exists")
        staff = {
            "id": store.new_id("s"), "email": email, "name": str(name or "").strip()[:80] or email.split("@")[0],
            "role": role, "active": True, "password_hash": generate_password_hash(password, method="scrypt"),
            "created_at": store.now(), "updated_at": store.now(), "last_login_at": 0,
        }
        store._atomic_write_json(_staff_path(staff["id"]), staff)
    return staff


def update_staff(sid: str, data: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        staff = get_staff(sid)
        if staff is None:
            raise KeyError(sid)
        if "name" in data:
            staff["name"] = str(data.get("name") or "").strip()[:80] or staff["name"]
        if "role" in data:
            if data["role"] not in ROLES:
                raise ValueError("role must be admin or staff")
            staff["role"] = data["role"]
        if "active" in data:
            staff["active"] = bool(data["active"])
        if data.get("password"):
            staff["password_hash"] = generate_password_hash(_check_password(data["password"]), method="scrypt")
        if staff["role"] != "admin" or not staff["active"]:
            others = [s for s in list_staff() if s["id"] != sid and s.get("role") == "admin" and s.get("active")]
            if not others:
                raise ValueError("Keep at least one active admin")
        staff["updated_at"] = store.now()
        store._atomic_write_json(_staff_path(sid), staff)
        if not staff["active"] or data.get("password"):
            revoke_sessions(sid)
        return staff


def ensure_bootstrap_admin() -> None:
    """Create the first admin from MECHUS_ADMIN_EMAIL/MECHUS_ADMIN_PASSWORD when no staff exist yet."""
    root = str(_root())
    if root in _bootstrapped:
        return
    email = (os.getenv("MECHUS_ADMIN_EMAIL") or "").strip()
    password = os.getenv("MECHUS_ADMIN_PASSWORD") or ""
    with _lock:
        if email and password and not list_staff():
            create_staff(email, password, name=os.getenv("MECHUS_ADMIN_NAME") or "", role="admin")
        _bootstrapped.add(root)


def enabled() -> bool:
    """Sign-in is on once any active staff account exists."""
    ensure_bootstrap_admin()
    return any(s.get("active") for s in list_staff())


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------

def start_session(staff: dict[str, Any], *, ip: str = "", user_agent: str = "") -> str:
    token = secrets.token_urlsafe(32)
    now = store.now()
    store._atomic_write_json(_session_path(_digest(token)), {
        "staff_id": staff["id"], "created_at": now, "last_seen_at": now, "expires_at": now + SESSION_TTL_S,
        "ip": ip[:64], "user_agent": user_agent[:200],
    })
    return token


def session_user(token: str) -> dict[str, Any] | None:
    if not token or len(token) > 200:
        return None
    path = _session_path(_digest(token))
    sess = store._read_json(path)
    if not isinstance(sess, dict):
        return None
    now = store.now()
    if now >= float(sess.get("expires_at") or 0) or now - float(sess.get("last_seen_at") or 0) >= SESSION_IDLE_S:
        path.unlink(missing_ok=True)
        return None
    staff = get_staff(str(sess.get("staff_id") or ""))
    if staff is None or not staff.get("active"):
        path.unlink(missing_ok=True)
        return None
    if now - float(sess.get("last_seen_at") or 0) >= _TOUCH_EVERY_S:
        sess["last_seen_at"] = now
        store._atomic_write_json(path, sess)
    return staff


def end_session(token: str) -> None:
    if token and len(token) <= 200:
        _session_path(_digest(token)).unlink(missing_ok=True)


def revoke_sessions(staff_id: str) -> int:
    count = 0
    for path in (_root() / "sessions").glob("*.json"):
        sess = store._read_json(path)
        if isinstance(sess, dict) and sess.get("staff_id") == staff_id:
            path.unlink(missing_ok=True)
            count += 1
    return count


# ---------------------------------------------------------------------------
# Login
# ---------------------------------------------------------------------------

def _recent(key: str, now: float) -> list[float]:
    hits = [t for t in _fails.get(key, []) if now - t < LOGIN_WINDOW_S]
    if hits:
        _fails[key] = hits
    else:
        _fails.pop(key, None)
    return hits


def login(email: str, password: str, *, ip: str = "") -> dict[str, Any]:
    email = str(email or "").strip().casefold()
    keys = (f"email:{email}", f"ip:{ip}")
    now = time.time()
    with _fails_lock:
        for key, limit in zip(keys, (MAX_FAILS_PER_EMAIL, MAX_FAILS_PER_IP)):
            hits = _recent(key, now)
            if len(hits) >= limit:
                wait = int(LOGIN_WINDOW_S - (now - hits[0])) + 1
                raise AuthError("Too many sign-in attempts. Try again in a few minutes.", 429, "rate_limited", wait)
    staff = find_by_email(email)
    ok = check_password_hash(staff["password_hash"] if staff else _DUMMY_HASH, str(password or ""))
    if not staff or not ok or not staff.get("active"):
        with _fails_lock:
            for key in keys:
                _fails.setdefault(key, []).append(now)
        raise AuthError("Email or password is incorrect")
    with _fails_lock:
        _fails.pop(keys[0], None)
    with _lock:
        fresh = get_staff(staff["id"]) or staff
        fresh["last_login_at"] = store.now()
        store._atomic_write_json(_staff_path(fresh["id"]), fresh)
    return fresh


def reset_rate_limits() -> None:
    with _fails_lock:
        _fails.clear()


# ---------------------------------------------------------------------------
# CLI: python -m mechus.estates.auth create-admin --email you@example.com
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m mechus.estates.auth", description="Manage Tally staff accounts")
    sub = parser.add_subparsers(dest="cmd", required=True)
    create = sub.add_parser("create-admin", help="Create an admin account")
    create.add_argument("--email", required=True)
    create.add_argument("--name", default="")
    sub.add_parser("list", help="List staff accounts")
    args = parser.parse_args(argv)
    if args.cmd == "list":
        for s in list_staff():
            print(f"{s['id']}  {s['role']:<5}  {'active' if s.get('active') else 'disabled':<8}  {s['email']}")
        return 0
    password = os.getenv("MECHUS_ADMIN_PASSWORD") or getpass.getpass("Password (10+ characters): ")
    try:
        staff = create_staff(args.email, password, name=args.name, role="admin")
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(f"Created admin {staff['email']} ({staff['id']}) in {_root()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
