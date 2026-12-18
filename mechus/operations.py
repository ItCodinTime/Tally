"""Small production-operations layer: request IDs, metrics, limits and readiness."""

from __future__ import annotations

import hmac
import logging
import os
import shutil
import tempfile
import threading
import time
import uuid
from collections import defaultdict, deque
from typing import Any

from flask import Flask, Response, g, jsonify, request

log = logging.getLogger("mechus.operations")
_lock = threading.Lock()
_requests: dict[tuple[str, int], int] = defaultdict(int)
_durations: dict[str, float] = defaultdict(float)
_rate_windows: dict[tuple[str, ...], deque[float]] = defaultdict(deque)


def _int_env(name: str, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


def _client_ip() -> str:
    # Trust forwarded addresses only when the deployment explicitly enables it;
    # otherwise an attacker could choose another rate-limit bucket.
    if os.getenv("MECHUS_TRUST_PROXY", "0") == "1":
        forwarded = (request.headers.get("X-Forwarded-For") or "").split(",", 1)[0].strip()
        if forwarded:
            return forwarded[:80]
    return str(request.remote_addr or "unknown")[:80]


def _buckets() -> list[tuple[tuple[str, ...], int]]:
    """Rate-limit windows that apply to this request (all must have room).

    Public share-link routes are limited per (client IP, share token), so many
    residents behind one campus NAT or proxy do not starve each other, plus a
    per-IP ceiling so cycling through random tokens cannot bypass the limits.
    Images on a report page get a generous window; PDF/manifest generation,
    the expensive part, gets a tight one.
    """
    path = request.path
    ip = _client_ip()
    if path.startswith("/api/estates/public/"):
        parts = path.split("/")
        token = parts[4][:80] if len(parts) > 4 else ""
        rest = "/".join(parts[5:])
        ceiling = (("public_ip", ip), _int_env("MECHUS_PUBLIC_IP_RPM", 3000, 1, 100000))
        if request.method not in ("GET", "HEAD"):
            return [(("public_write", ip, token), _int_env("MECHUS_PUBLIC_WRITE_RPM", 10, 1, 1000)),
                    (("public_write_ip", ip), _int_env("MECHUS_PUBLIC_WRITE_IP_RPM", 60, 1, 10000)), ceiling]
        if rest.startswith("asset/"):
            return [(("public_asset", ip, token), _int_env("MECHUS_PUBLIC_ASSET_RPM", 600, 1, 100000)), ceiling]
        if rest in ("report.pdf", "manifest.json"):
            return [(("public_download", ip, token), _int_env("MECHUS_PUBLIC_DOWNLOAD_RPM", 20, 1, 1000)), ceiling]
        return [(("public_report", ip, token), _int_env("MECHUS_PUBLIC_REPORT_RPM", 120, 1, 10000)), ceiling]
    if path.startswith("/api/estates/walkthrough/"):
        return [(("walkthrough", ip), _int_env("MECHUS_WALKTHROUGH_RPM", 30, 1, 1000))]
    if path == "/webhooks/chert":
        return [(("chert_webhook", ip), _int_env("MECHUS_CHERT_WEBHOOK_RPM", 300, 1, 10000))]
    return []


def _rate_limited() -> Response | None:
    if os.getenv("MECHUS_RATE_LIMITS", "1") == "0":
        return None
    buckets = _buckets()
    if not buckets:
        return None
    now = time.monotonic()
    with _lock:
        windows = []
        for key, limit in buckets:
            entries = _rate_windows[key]
            while entries and entries[0] <= now - 60:
                entries.popleft()
            if len(entries) >= limit:
                retry = max(1, int(60 - (now - entries[0])))
                response = jsonify({"success": False, "error": "Too many requests", "code": "rate_limited"})
                response.status_code = 429
                response.headers["Retry-After"] = str(retry)
                return response
            windows.append(entries)
        for entries in windows:
            entries.append(now)
        if len(_rate_windows) > 10000:
            for stale in list(_rate_windows)[:2000]:
                if not _rate_windows[stale] or _rate_windows[stale][-1] <= now - 120:
                    _rate_windows.pop(stale, None)
    return None


def readiness() -> tuple[dict[str, Any], int]:
    from mechus.estates import store

    checks: dict[str, dict[str, Any]] = {}
    root = store.base_dir()
    try:
        with tempfile.NamedTemporaryFile(prefix=".ready-", dir=root, delete=True) as fh:
            fh.write(b"ok")
            fh.flush()
        checks["storage"] = {"ok": True, "detail": "writable"}
    except OSError as exc:
        checks["storage"] = {"ok": False, "detail": type(exc).__name__}
    try:
        usage = shutil.disk_usage(root)
        minimum_mb = _int_env("MECHUS_MIN_FREE_DISK_MB", 1024, 64, 1024 * 1024)
        free_mb = usage.free // (1024 * 1024)
        checks["disk"] = {"ok": free_mb >= minimum_mb, "free_mb": free_mb, "minimum_mb": minimum_mb}
    except OSError as exc:
        checks["disk"] = {"ok": False, "detail": type(exc).__name__}
    dispute_key = ((os.getenv("MECHUS_DISPUTE_VERIFICATION_KEY") or "").strip()
                   or (os.getenv("MECHUS_REPORT_SIGNING_KEY") or "").strip())
    required = {
        "api_key": bool((os.getenv("MECHUS_API_KEY") or "").strip()),
        "cors": bool((os.getenv("MECHUS_CORS_ORIGINS") or "").strip()),
        "public_url": bool((os.getenv("MECHUS_PUBLIC_BASE_URL") or "").strip()),
        "report_signing": len((os.getenv("MECHUS_REPORT_SIGNING_KEY") or "").strip()) >= 32,
        "dispute_verification": len(dispute_key) >= 32,
        "chert_signing": bool((os.getenv("MECHUS_CHERT_SIGNING_SECRET") or "").strip()),
        "chert_tenant": bool((os.getenv("MECHUS_CHERT_TENANT") or "").strip()),
        "chert_webhook": bool((os.getenv("MECHUS_CHERT_WEBHOOK_SECRET") or "").strip()),
    }
    checks["configuration"] = {"ok": all(required.values()), "configured": required}
    try:
        from mechus.estates import auth

        active = sum(1 for s in auth.list_staff() if s.get("active"))
        # Informational: without staff accounts the dashboard is reached with the shared API key.
        checks["staff_sign_in"] = {"ok": True, "enabled": active > 0, "active_accounts": active}
    except Exception as exc:  # noqa: BLE001
        checks["staff_sign_in"] = {"ok": True, "enabled": False, "detail": type(exc).__name__}
    strict = os.getenv("MECHUS_STRICT_READINESS", "0") == "1"
    essential_ok = bool(checks["storage"]["ok"] and checks["disk"]["ok"])
    ready = essential_ok and (checks["configuration"]["ok"] or not strict)
    return {
        "status": "ready" if ready else "not_ready",
        "service": "mechus-api",
        "strict": strict,
        "checks": checks,
    }, 200 if ready else 503


def metrics_text() -> str:
    lines = [
        "# HELP mechus_http_requests_total HTTP requests by endpoint and status.",
        "# TYPE mechus_http_requests_total counter",
    ]
    with _lock:
        for (endpoint, status), count in sorted(_requests.items()):
            lines.append(f'mechus_http_requests_total{{endpoint="{endpoint}",status="{status}"}} {count}')
        lines.extend([
            "# HELP mechus_http_request_duration_seconds_sum Cumulative request duration by endpoint.",
            "# TYPE mechus_http_request_duration_seconds_sum counter",
        ])
        for endpoint, value in sorted(_durations.items()):
            lines.append(f'mechus_http_request_duration_seconds_sum{{endpoint="{endpoint}"}} {value:.6f}')
    try:
        from mechus.estates import outbox, store

        failed = len(outbox.list_entries(statuses=("failed",)))
        inspections = sum(len(store.list_inspections(prop["id"])) for prop in store.list_properties())
        lines.append("# TYPE mechus_outbox_failed gauge")
        lines.append(f"mechus_outbox_failed {failed}")
        lines.append("# TYPE mechus_estates_inspections gauge")
        lines.append(f"mechus_estates_inspections {inspections}")
    except Exception:  # noqa: BLE001
        log.debug("business metrics unavailable", exc_info=True)
    return "\n".join(lines) + "\n"


def register(app: Flask) -> None:
    @app.before_request
    def _operations_before() -> Response | None:
        supplied = str(request.headers.get("X-Request-ID") or "")
        g.request_id = supplied[:80] if supplied and all(c.isalnum() or c in "-_." for c in supplied) else uuid.uuid4().hex
        g.request_started = time.monotonic()
        return _rate_limited()

    @app.after_request
    def _operations_after(response: Response) -> Response:
        elapsed = max(0.0, time.monotonic() - float(getattr(g, "request_started", time.monotonic())))
        endpoint = str(request.endpoint or "unknown")[:100]
        with _lock:
            _requests[(endpoint, int(response.status_code))] += 1
            _durations[endpoint] += elapsed
        response.headers["X-Request-ID"] = str(getattr(g, "request_id", ""))
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Permissions-Policy", "geolocation=(), payment=(), usb=()")
        if request.path.startswith("/api/estates/public/") and "/asset/" not in request.path:
            response.headers["Cache-Control"] = "no-store, private"
        forwarded_https = (os.getenv("MECHUS_TRUST_PROXY", "0") == "1"
                           and (request.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip() == "https")
        if request.is_secure or forwarded_https:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if response.status_code >= 500 or elapsed >= 2:
            log.warning(
                "request endpoint=%s method=%s status=%s duration_ms=%s request_id=%s",
                endpoint, request.method, response.status_code, round(elapsed * 1000), getattr(g, "request_id", ""),
            )
        return response

    @app.get("/metrics")
    def _metrics() -> Response:
        if os.getenv("MECHUS_METRICS_ENABLED", "0") != "1":
            return Response("Not found", status=404, mimetype="text/plain")
        # /metrics is exempt from MECHUS_API_KEY (Prometheus sends one credential),
        # so its own token is mandatory.
        token = (os.getenv("MECHUS_METRICS_TOKEN") or "").strip()
        if not token:
            log.warning("/metrics is enabled but MECHUS_METRICS_TOKEN is not set; refusing to serve metrics")
            return Response("Set MECHUS_METRICS_TOKEN to enable metrics", status=503, mimetype="text/plain")
        supplied = (request.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(token.encode(), supplied.encode()):
            return Response("Unauthorized", status=401, mimetype="text/plain")
        return Response(metrics_text(), mimetype="text/plain; version=0.0.4")
