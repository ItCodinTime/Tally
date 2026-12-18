"""HTTP side of staff sign-in: login/logout/me, staff management and the request gate."""

from __future__ import annotations

import hmac
import os
from typing import Any

from flask import Blueprint, Response, g, jsonify, request

from mechus.estates import auth

bp = Blueprint("tally_auth", __name__)

SAFE_METHODS = ("GET", "HEAD", "OPTIONS")
# Always reachable: the sign-in endpoints themselves.
AUTH_PUBLIC = ("/api/auth/login", "/api/auth/logout", "/api/auth/me")


def _client_ip() -> str:
    if os.getenv("MECHUS_TRUST_PROXY", "0") == "1":
        forwarded = (request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        if forwarded:
            return forwarded[:64]
    return (request.remote_addr or "")[:64]


def _https() -> bool:
    if os.getenv("MECHUS_COOKIE_SECURE") in ("0", "1"):
        return os.getenv("MECHUS_COOKIE_SECURE") == "1"
    forwarded = (request.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip() == "https"
    return request.is_secure or (forwarded and (os.getenv("MECHUS_TRUST_PROXY", "0") == "1"
                                                or request.headers.get("X-Mechus-Vercel-Bridge") == "1"))


def _set_cookie(resp: Response, token: str, max_age: int) -> None:
    # A dashboard on another origin (MECHUS_CORS_ORIGINS) needs SameSite=None, which browsers only accept with Secure.
    cross_site = bool((os.getenv("MECHUS_CORS_ORIGINS") or "").strip())
    secure = _https() or cross_site
    resp.set_cookie(auth.COOKIE, token, max_age=max_age, httponly=True, secure=secure,
                    samesite="None" if cross_site else "Lax", path="/")


def identify(api_key: str | None) -> None:
    """Who is calling: sets g.staff, g.auth_via ('session' | 'api_key' | '') for this request."""
    g.staff, g.auth_via = None, ""
    if api_key:
        authorization = (request.headers.get("Authorization") or "").strip()
        bearer = authorization.removeprefix("Bearer ").strip() if authorization.startswith("Bearer ") else ""
        supplied = (request.headers.get("X-API-Key") or bearer).strip()
        if supplied and hmac.compare_digest(supplied.encode("utf-8"), api_key.encode("utf-8")):
            g.auth_via = "api_key"
            return
    token = request.cookies.get(auth.COOKIE) or ""
    staff = auth.session_user(token) if token else None
    if staff:
        g.staff, g.auth_via = staff, "session"


def gate(api_key: str | None, is_public: bool) -> Response | tuple[Response, int] | None:
    """Before-request check for every route. Returns a response to stop the request, or None."""
    identify(api_key)
    if is_public:
        return None
    if (request.method not in SAFE_METHODS and (g.auth_via == "session" or request.path in AUTH_PUBLIC)
            and request.headers.get("X-Tally-Request") != "1"):
        # Cookies ride along on cross-site form posts; a custom header cannot be added by one
        # (and forces a CORS preflight from other origins).
        return jsonify({"success": False, "error": "Missing X-Tally-Request header", "code": "csrf"}), 403
    if request.path in AUTH_PUBLIC or g.auth_via:
        return None
    staff_on = auth.enabled()
    if not staff_on and not api_key:
        return None  # local/dev: nothing configured, everything open
    return jsonify({"success": False, "error": "Unauthorized", "code": "auth_required",
                    "message": "Please sign in" if staff_on else "Missing or invalid API key",
                    "login": staff_on}), 401


def actor() -> dict[str, str]:
    """The signed-in staff member, for audit fields on events and records."""
    staff = getattr(g, "staff", None)
    if staff:
        return {"actor_id": staff["id"], "actor_name": staff.get("name") or staff["email"], "actor_email": staff["email"]}
    return {"actor_id": "", "actor_name": "API key" if getattr(g, "auth_via", "") == "api_key" else "", "actor_email": ""}


def _require_admin() -> dict[str, Any]:
    staff = getattr(g, "staff", None)
    if getattr(g, "auth_via", "") == "api_key":
        return {}
    if not staff and not auth.enabled():
        # Sign-in is off, so the caller already passed the gate with full access
        # (open local server or API key); let them create the first admin.
        return {}
    if not staff or staff.get("role") != "admin":
        raise PermissionError("Only admins can manage staff accounts")
    return staff


def _json(data: dict[str, Any], status: int = 200):
    return jsonify({"success": status < 400, **data}), status


def _body() -> dict[str, Any]:
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


@bp.get("/api/auth/me")
def me():
    from mechus import api_server

    staff = getattr(g, "staff", None)
    staff_on = auth.enabled()
    via = getattr(g, "auth_via", "")
    return _json({"enabled": staff_on, "user": auth.public(staff), "via": via,
                  "key_required": bool(api_server._API_KEY) and not staff_on and not via})


@bp.post("/api/auth/login")
def login():
    d = _body()
    try:
        staff = auth.login(str(d.get("email") or ""), str(d.get("password") or ""), ip=_client_ip())
    except auth.AuthError as exc:
        resp, status = _json({"error": str(exc), "code": exc.code}, exc.status)
        if exc.retry_after:
            resp.headers["Retry-After"] = str(exc.retry_after)
        return resp, status
    token = auth.start_session(staff, ip=_client_ip(), user_agent=request.headers.get("User-Agent") or "")
    resp, status = _json({"user": auth.public(staff)})
    _set_cookie(resp, token, auth.SESSION_TTL_S)
    resp.headers["Cache-Control"] = "no-store"
    return resp, status


@bp.post("/api/auth/logout")
def logout():
    auth.end_session(request.cookies.get(auth.COOKIE) or "")
    resp, status = _json({})
    _set_cookie(resp, "", 0)
    return resp, status


@bp.get("/api/auth/staff")
def staff_list():
    try:
        _require_admin()
    except PermissionError as exc:
        return _json({"error": str(exc), "code": "forbidden"}, 403)
    return _json({"staff": [auth.public(s) for s in auth.list_staff()]})


@bp.post("/api/auth/staff")
def staff_create():
    try:
        _require_admin()
        d = _body()
        first = not auth.enabled()
        staff = auth.create_staff(str(d.get("email") or ""), str(d.get("password") or ""),
                                  name=str(d.get("name") or ""), role="admin" if first else str(d.get("role") or "staff"))
    except PermissionError as exc:
        return _json({"error": str(exc), "code": "forbidden"}, 403)
    except ValueError as exc:
        return _json({"error": str(exc), "code": "bad_request"}, 400)
    return _json({"staff": auth.public(staff)}, 201)


@bp.patch("/api/auth/staff/<sid>")
def staff_update(sid: str):
    try:
        me_ = _require_admin()
        d = {k: v for k, v in _body().items() if k in ("name", "role", "active", "password")}
        if me_ and sid == me_.get("id") and (d.get("active") is False or d.get("role") == "staff"):
            raise ValueError("You can't disable or demote your own account")
        staff = auth.update_staff(sid, d)
    except PermissionError as exc:
        return _json({"error": str(exc), "code": "forbidden"}, 403)
    except KeyError:
        return _json({"error": "Not found", "code": "not_found"}, 404)
    except ValueError as exc:
        return _json({"error": str(exc), "code": "bad_request"}, 400)
    return _json({"staff": auth.public(staff)})
