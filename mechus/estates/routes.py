"""HTTP API for Mechus Properties (registered by mechus/api_server.py)."""

from __future__ import annotations

import concurrent.futures
import functools
import json
import logging
import os
import re
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Callable

from flask import Blueprint, Response, current_app, jsonify, redirect, request, send_file, send_from_directory

from mechus.chert.client import ChertError, REACTIONS
from mechus.chert.webhooks import EventDeduper, InboundMessage, InboundReaction, parse_event, verify_signature
from mechus.estates import ai, auth_routes, costs, disputes, evidence, evidence_pdf, media, messaging, outbox, pipeline, sample, sms, store

log = logging.getLogger(__name__)

bp = Blueprint("estates", __name__)
_STATIC = Path(__file__).resolve().parent.parent / "static"
_WEBHOOK_WORKERS = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="chert-webhook")
def _upload_limit(name: str, default_mb: int, maximum_mb: int) -> int:
    try:
        value = int(os.getenv(name, str(default_mb)))
    except ValueError:
        value = default_mb
    return max(1, min(maximum_mb, value)) * 1024 ** 2


MAX_UPLOAD_BYTES = _upload_limit("MECHUS_MAX_UPLOAD_MB", 512, 2048)
MAX_FILE_BYTES = _upload_limit("MECHUS_MAX_FILE_MB", 256, 2048)
try:
    MAX_UPLOAD_FILES = max(1, min(100, int(os.getenv("MECHUS_MAX_UPLOAD_FILES", "20"))))
except ValueError:
    MAX_UPLOAD_FILES = 20

# Paths that must work without the dashboard API key.
PUBLIC_PREFIXES = (
    "/r/",
    "/api/estates/public/",
    "/api/estates/walkthrough/",
    "/walkthrough/",
    "/webhooks/chert",
    "/checks/",
)
PUBLIC_PATHS = ("/properties", "/tenants", "/residents")


def _err(message: str, status: int, code: str = "") -> tuple[Response, int]:
    return jsonify({"success": False, "error": message, **({"code": code} if code else {})}), status


def api(fn: Callable[..., Any]) -> Callable[..., Any]:
    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any):
        try:
            result = fn(*args, **kwargs)
            if isinstance(result, tuple) or isinstance(result, Response):
                return result
            return jsonify({"success": True, **(result if isinstance(result, dict) else {"data": result})})
        except messaging.NotConfigured as exc:
            return _err(str(exc), 409, "chert_not_configured")
        except messaging.SendFailed as exc:
            return jsonify({"success": False, "error": exc.args[0], "code": exc.code or "send_failed",
                            "outbox_id": exc.outbox_id, "event": exc.event}), 502
        except ChertError as exc:
            detail = exc.body.get("error") if isinstance(exc.body, dict) else None
            msg = (detail.get("message") if isinstance(detail, dict) else None) or str(exc)
            return _err(f"Chert: {msg}", 502, exc.code or "chert_error")
        except KeyError:
            return _err("Not found", 404, "not_found")
        except (ValueError, FileNotFoundError) as exc:
            return _err(str(exc), 400, "bad_request")
        except RuntimeError as exc:
            return _err(str(exc), 502, "upstream")
    return wrapper


def _body() -> dict[str, Any]:
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


# ---------------------------------------------------------------------------
# Pages
# ---------------------------------------------------------------------------

@bp.get("/properties")
def page_properties():
    resp = send_from_directory(_STATIC, "properties.html")
    resp.headers["Cache-Control"] = "no-store"
    return resp


@bp.get("/tenants")
def page_tenants():
    """Legacy URL for the resident roster."""
    return redirect("/dashboard#/residents")


@bp.get("/residents")
def page_residents():
    """Residents live in the dashboard."""
    return redirect("/dashboard#/residents")


def _link_missing(title: str, text: str) -> Response:
    """A small branded 404 for expired or mistyped resident links (no data, no scripts)."""
    import html as _html
    body = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{_html.escape(title)} · Tally</title><meta name=\"robots\" content=\"noindex\">"
        '<link rel="icon" href="/static/img/tally-favicon.svg" type="image/svg+xml">'
        "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f5;color:#17191c;"
        "font:15px/1.55 ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif}"
        "main{max-width:420px;padding:32px 24px;text-align:center}img{height:24px;margin-bottom:28px}"
        "h1{font-size:22px;letter-spacing:-.02em;margin:0 0 8px}p{color:#6b6d72;margin:0}</style></head>"
        f'<body><main><img src="/static/img/tally-logo.svg" alt="Tally"><h1>{_html.escape(title)}</h1>'
        f"<p>{_html.escape(text)}</p></main></body></html>"
    )
    resp = Response(body, status=404, mimetype="text/html")
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    return resp


@bp.get("/walkthrough/<token>")
def page_walkthrough(token: str):
    """Camera-first resident join page; the bearer token is exchanged only on tap."""
    from mechus.estates import walkthrough_invites

    if walkthrough_invites.inspect(token) is None:
        return _link_missing("This walkthrough link has expired", "Ask your property team to text you a new link. Links work for a limited time so nobody else can use them.")
    resp = send_from_directory(_STATIC, "walkthrough.html")
    resp.headers["Cache-Control"] = "no-store, private"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Permissions-Policy"] = "camera=(self), microphone=(self)"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


def _walkthrough_checks(pid: str, events: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """Live walkthrough calls for a property, newest first, with what Mechus found.

    Each call is a ``facetime`` timeline event carrying the call's ``meeting_id``; the
    call worker keeps ``worker-status-<meeting_id>.json`` in the notes dir up to date
    with the inspector's findings and tour progress, during the call and after it.
    """
    from mechus.notes_paths import resolve_notes_dir

    notes = Path(resolve_notes_dir())
    checks: list[dict[str, Any]] = []
    for ev in store.list_events(pid, limit=500) if events is None else events:
        mode = str(ev.get("inspect_mode") or "")
        mid = str(ev.get("meeting_id") or "")
        if ev.get("kind") not in ("facetime", "livekit_walkthrough") or mode not in ("move_in", "move_out") or not re.fullmatch(r"[\w.-]{1,80}", mid):
            continue
        status: dict[str, Any] = {}
        try:
            status = json.loads((notes / f"worker-status-{mid}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        insp = status.get("inspection") if isinstance(status.get("inspection"), dict) else {}
        tour = insp.get("tour") if isinstance(insp.get("tour"), dict) else {}
        call = str(status.get("status") or "starting")
        ended = call in ("stopped", "error")
        frames = int(insp.get("frames_analysed") or 0)
        verdict = str(insp.get("verdict") or "")
        if call == "error" and not frames:
            result = "no_answer"
        elif not ended:
            result = "in_progress"
        elif verdict == "in_progress" or not verdict:
            result = "incomplete"  # the call ended before the tour did
        else:
            result = verdict
        checks.append({
            "meeting_id": mid, "mode": mode, "at": ev.get("ts"), "call_status": call, "result": result,
            "occupancy_id": str(ev.get("occupancy_id") or ""),
            "error": str(status.get("worker_error") or status.get("error") or "") if call == "error" else "",
            "current": tour.get("current") or "", "rooms": tour.get("rooms") or [],
            "not_shown": tour.get("not_shown") or [],
            "findings": [
                {"surface": f.get("surface"), "issue": f.get("issue"), "severity": f.get("severity"), "scene": f.get("scene"),
                 "photo": f.get("photo") or "", "room": f.get("room") or "", "item": f.get("item") or ""}
                for f in (insp.get("findings") or []) if isinstance(f, dict)
            ],
            # A report exists once the call got far enough for Mechus to look at anything.
            "report_url": f"/checks/{mid}" if frames or (ended and call != "error") else "",
        })
    checks.sort(key=lambda c: c.get("at") or 0, reverse=True)
    return checks


def _find_check(pid: str, mid: str) -> dict[str, Any] | None:
    return next((c for c in _walkthrough_checks(pid) if c["meeting_id"] == mid), None)


@bp.get("/checks/<mid>")
def page_check_report(mid: str):
    """The landlord's report for one walkthrough call (public by unguessable id, like /r/<token>)."""
    from mechus.estates import checks as check_reports

    for prop in store.list_properties():
        check = _find_check(prop["id"], mid)
        if check is not None:
            resp = Response(check_reports.render(prop, check), mimetype="text/html")
            resp.headers["Cache-Control"] = "no-store"
            return resp
    return Response("Report not found", status=404, mimetype="text/plain")


@bp.get("/checks/<mid>/report.pdf")
def check_report_pdf(mid: str):
    """The same report as a PDF download."""
    from mechus.estates import checks as check_reports

    for prop in store.list_properties():
        check = _find_check(prop["id"], mid)
        if check is not None:
            resp = Response(check_reports.render_pdf(prop, check), mimetype="application/pdf")
            resp.headers["Content-Disposition"] = f'attachment; filename="{check_reports.pdf_filename(prop, check)}"'
            resp.headers["Cache-Control"] = "no-store"
            return resp
    return Response("Report not found", status=404, mimetype="text/plain")


@bp.get("/checks/<mid>/photo/<name>")
def check_report_photo(mid: str, name: str):
    from mechus.estates import checks as check_reports

    path = check_reports.photo_path(mid, name)
    if path is None:
        return Response("Not found", status=404, mimetype="text/plain")
    return send_file(path, mimetype="image/jpeg", max_age=3600)


@bp.get("/api/estates/checks")
@api
def list_check_reports():
    """Every walkthrough call that produced a report, newest first (the Reports tab)."""
    from mechus.estates import checks as check_reports

    rows = []
    for p in store.list_properties():
        if p.get("sample"):
            continue
        for c in _walkthrough_checks(p["id"]):
            if not c["report_url"]:
                continue
            rows.append({
                "meeting_id": c["meeting_id"], "mode": c["mode"], "at": c["at"], "result": c["result"],
                "report_url": c["report_url"], "headline": check_reports.headline(p, c),
                "counts": check_reports.counts(c),
                "property": {"id": p["id"], "name": p.get("name") or ""},
                "tenant": (p.get("tenant") or {}).get("name") or "",
                "landlord_phone": (p.get("landlord") or {}).get("phone") or "",
            })
    rows.sort(key=lambda r: r.get("at") or 0, reverse=True)
    return {"reports": rows}


@bp.post("/api/estates/checks/<mid>/send")
@api
def send_check_report(mid: str):
    """Text the landlord the report summary and link (iMessage via Chert)."""
    from mechus.estates import checks as check_reports

    for p in store.list_properties():
        check = _find_check(p["id"], mid)
        if check is None:
            continue
        try:
            return {"channel": check_reports.deliver_to_landlord(p["id"], p, check)}
        except OSError as exc:  # SMTP connection / login problems
            raise RuntimeError(f"Could not send the email: {exc}") from None
    raise KeyError(mid)


@bp.get("/api/estates/properties/<pid>/checks")
@api
def property_checks(pid: str):
    if store.get_property(pid) is None:
        raise KeyError(pid)
    return {"checks": _walkthrough_checks(pid)}


# ---------------------------------------------------------------------------
# List snapshots: one directory pass per record kind, grouped by property
# ---------------------------------------------------------------------------

WALK_STATES = ("not_started", "in_progress", "needs_review", "incomplete", "no_answer", "done")
_CHECK_STATE = {"passed": "done", "needs_review": "needs_review", "in_progress": "in_progress",
                "incomplete": "incomplete", "no_answer": "no_answer"}
_OPEN_WALK = ("not_started", "no_answer", "incomplete")


def _newest(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(rows, key=lambda r: r.get("created_at", 0), reverse=True)


def _legacy_tenant(p: dict[str, Any]) -> bool:
    tenant = p.get("tenant") if isinstance(p.get("tenant"), dict) else {}
    return bool(tenant.get("name") or tenant.get("phone"))


def _snapshot(*, events: bool = False) -> dict[str, Any]:
    """Every property with its residents, occupancies and inspections (and optionally timeline)."""
    props = store.scan("properties")
    residents = store.group_by_property(store.scan("residents"))
    stale = [p["id"] for p in props if p.get("schema_version") != store.SCHEMA_VERSION
             or not isinstance(p.get("occupancy_ids"), list)
             or (_legacy_tenant(p) and not residents.get(p["id"]))]
    for pid in stale:  # rare: backfill a legacy embedded tenant into resident records
        try:
            store.ensure_property_domain(pid)
        except KeyError:
            pass
    if stale:
        props = store.scan("properties")
        residents = store.group_by_property(store.scan("residents"))
    occupancies = store.group_by_property(store.scan("occupancies"))
    inspections = store.group_by_property(store.scan("inspections"))
    snap: dict[str, Any] = {
        "props": _newest(props),
        "residents": {k: _newest(v) for k, v in residents.items()},
        "occupancies": {k: sorted(v, key=lambda o: (o.get("start_date") or "", o.get("created_at", 0)), reverse=True)
                        for k, v in occupancies.items()},
        "inspections": {k: _newest(v) for k, v in inspections.items()},
    }
    if events:
        snap["events"] = {p["id"]: store.list_events(p["id"], limit=500) for p in props}
    return snap


def _walk_state(mode: str, check: dict[str, Any] | None, inspections: list[dict[str, Any]]) -> str:
    """Where one resident's move-in or move-out record stands: a live call or uploaded footage, newest wins."""
    upload = next((i for i in inspections if i.get("kind") == mode and i.get("status") in ("ready", "processing")), None)
    if upload is not None and (check is None or (upload.get("created_at") or 0) >= (check.get("at") or 0)):
        if upload["status"] == "processing":
            return "in_progress"
        return "needs_review" if (upload.get("totals") or {}).get("pending_review") else "done"
    if check is not None:
        return _CHECK_STATE.get(str(check.get("result") or ""), "incomplete")
    return "not_started"


def _resident_rows(snap: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    snap = snap if snap is not None and "events" in snap else _snapshot(events=True)
    rows = []
    for p in snap["props"]:
        if p.get("sample"):
            continue
        pid = p["id"]
        events = snap["events"].get(pid) or []
        checks = _walkthrough_checks(pid, events)
        reminders: dict[str, dict[str, Any]] = {}
        for ev in events:
            if ev.get("kind") == "walkthrough_invite_sms" and ev.get("delivery") != "failed":
                r = reminders.setdefault(str(ev.get("occupancy_id") or ""), {"count": 0, "last_at": 0})
                r["count"] += 1
                r["last_at"] = max(r["last_at"], ev.get("ts") or 0)
        residents = {r["id"]: r for r in snap["residents"].get(pid, [])}
        occupancies = [o for o in snap["occupancies"].get(pid, []) if o.get("status") in ("active", "notice")]
        inspections = snap["inspections"].get(pid, [])
        for occupancy in occupancies or [None]:
            oid = occupancy["id"] if occupancy else ""
            resident = None
            if occupancy:
                resident = residents.get(occupancy["resident_id"]) or store.get_resident(occupancy["resident_id"])
            contact = resident or p.get("tenant") or {}
            occupancy_checks = [c for c in checks if not occupancy or c.get("occupancy_id") in ("", oid)]
            occupancy_insps = [i for i in inspections if not occupancy or str(i.get("occupancy_id") or "") in ("", oid)]
            move_in = next((c for c in occupancy_checks if c["mode"] == "move_in"), None)
            move_out = next((c for c in occupancy_checks if c["mode"] == "move_out"), None)
            rows.append({
                "id": pid, "unit": p.get("name") or "", "address": p.get("address") or "",
                "community": p.get("community") or "", "building": p.get("building") or "",
                "tenant": contact, "resident": contact,
                "mobile_delivery": store.mobile_delivery(contact),
                "occupancy": occupancy,
                "move_in": move_in, "move_out": move_out,
                "move_in_state": _walk_state("move_in", move_in, occupancy_insps),
                "move_out_state": _walk_state("move_out", move_out, occupancy_insps),
                "reminders": reminders.get(oid) or {"count": 0, "last_at": 0},
                "history": len(occupancy_checks),
            })
    return rows


def _distinct(values: Any) -> list[str]:
    return sorted({str(v) for v in values if v})


def _filter_residents(rows: list[dict[str, Any]], args: Any) -> tuple[list[dict[str, Any]], dict[str, list[str]]]:
    for key in ("move_in", "move_out"):
        if args.get(key) and args[key] not in WALK_STATES:
            raise ValueError(f"{key} must be one of {', '.join(WALK_STATES)}")
    community = args.get("community") or ""
    facets = {
        "communities": _distinct(r["community"] for r in rows),
        "buildings": _distinct(r["building"] for r in rows if not community or r["community"] == community),
        "terms": _distinct((r["occupancy"] or {}).get("academic_term") for r in rows),
    }
    out = rows
    for key in ("community", "building"):
        if args.get(key):
            out = [r for r in out if r[key] == args[key]]
    if args.get("term"):
        out = [r for r in out if (r["occupancy"] or {}).get("academic_term") == args["term"]]
    for key in ("move_in", "move_out"):
        if args.get(key):
            out = [r for r in out if r[f"{key}_state"] == args[key]]
    q = str(args.get("q") or "").strip().lower()
    if q:
        def text(r: dict[str, Any]) -> str:
            person, occ = r["resident"] or {}, r["occupancy"] or {}
            return " ".join(str(x or "") for x in (person.get("name"), person.get("phone"), person.get("email"), r["unit"],
                                                   r["community"], r["building"], occ.get("bed_label"), occ.get("space_label"))).lower()
        out = [r for r in out if q in text(r)]
    return out, facets


@bp.get("/api/estates/tenants")
@api
def list_tenants():
    """One row per current occupancy, with a legacy tenant projection for the UI."""
    rows, facets = _filter_residents(_resident_rows(), request.args)
    return {"tenants": rows, "total": len(rows), "facets": facets}


@bp.get("/api/estates/residents")
@api
def list_residents():
    """Residents by bed, filterable by community, building, term and walkthrough state."""
    rows, facets = _filter_residents(_resident_rows(), request.args)
    return {"residents": rows, "total": len(rows), "facets": facets}


@bp.get("/r/<token>")
def page_report(token: str):
    if store.inspection_for_token(token) is None:
        return _link_missing("This report link isn't available", "It may have been replaced with a newer link. Ask your property team to send it again.")
    resp = send_from_directory(_STATIC, "report.html")
    resp.headers["Cache-Control"] = "no-store, private"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self' https:; "
        "connect-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    return resp


# ---------------------------------------------------------------------------
# Status + overview
# ---------------------------------------------------------------------------

@bp.get("/api/estates/status")
@api
def status():
    from mechus.chert import facetime

    s = messaging.status()
    s["facetime_missing"] = facetime.missing_config()
    s["webhook_path"] = "/webhooks/chert"
    s["public_base_url"] = os.getenv("MECHUS_PUBLIC_BASE_URL", "")
    s["sms_configured"] = sms.configured()
    return s


def _inspection_card(i: dict[str, Any]) -> dict[str, Any]:
    keys = ("id", "property_id", "occupancy_id", "scope", "kind", "label", "status", "stage", "progress", "compare_to", "totals", "created_at",
            "processed_at", "share_token", "share_created_at", "share_expires_at", "share_revoked_at",
            "error", "reviewed", "record_revision", "updated_at")
    card = {k: i.get(k) for k in keys}
    card["media_count"] = len(i.get("media") or [])
    card["sample"] = bool(i.get("sample"))
    card["rooms"] = len(i.get("rooms") or [])
    card["evidence_record"] = evidence.public_status(i)
    thumb = next((f.get("after", {}).get("image") for f in i.get("findings") or [] if (f.get("after") or {}).get("image")), "")
    card["thumb"] = f"/api/estates/public/{i['share_token']}/asset/evidence/{thumb}" if thumb else (
        f"/api/estates/public/{i['share_token']}/asset/frames/{i['frames'][0]['path']}" if i.get("frames") else "")
    return card


def _open_disputes(insp: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """(finding, response) pairs a resident disputed that staff have not reviewed since."""
    findings = {f.get("id"): f for f in insp.get("findings") or [] if isinstance(f, dict)}
    out = []
    for fid, response in (insp.get("responses") or {}).items():
        if not isinstance(response, dict) or response.get("response") != "dispute":
            continue
        finding = findings.get(fid)
        if finding is not None and (finding.get("reviewed_at") or 0) < (response.get("at") or 0):
            out.append((finding, response))
    return out


def _move_out_due(occupancy: dict[str, Any] | None, horizon_days: int = 21) -> bool:
    """A move-out walkthrough is worth chasing once the resident gave notice or the lease ends soon."""
    if not occupancy:
        return False
    if occupancy.get("status") == "notice":
        return True
    end = str(occupancy.get("end_date") or "")
    return bool(end) and end <= time.strftime("%Y-%m-%d", time.localtime(time.time() + horizon_days * 86400))


@bp.get("/api/estates/overview")
@api
def overview():
    snap = _snapshot(events=True)
    props = snap["props"]
    names = {p["id"]: p.get("name") or "" for p in props}
    now = time.time()
    week, month, prev = now - 7 * 86400, now - 30 * 86400, now - 60 * 86400
    day0 = time.mktime(time.localtime(now)[:3] + (0, 0, 0, 0, 0, -1))  # local midnight today
    recent, attention = [], []
    queue: dict[str, list[dict[str, Any]]] = {"review": [], "disputes": [], "walkthroughs": [], "failed": []}
    open_issues = pending = reminders_sent = 0
    chargeable = [0, 0]
    charge_cur = charge_prev = 0
    activity = {i: {"events": 0, "findings": 0} for i in range(30)}

    for p in props:
        pid, pname = p["id"], names[p["id"]]
        for ev in reversed(snap["events"].get(pid) or []):
            ev = {**ev, "property_id": pid, "property": pname}
            recent.append(ev)
            cls = ev.get("classification") or {}
            if cls.get("kind") == "maintenance_request" and not ev.get("resolved"):
                open_issues += 1
            if cls.get("urgent") and not ev.get("resolved") and ev.get("ts", 0) > week:
                attention.append({"type": "urgent", "property_id": pid, "property": pname, "text": cls.get("summary") or ev.get("text"), "ts": ev["ts"], "event_id": ev["id"]})
            if ev.get("kind") == "walkthrough_invite_sms" and ev.get("delivery") != "failed" and ev.get("ts", 0) >= month:
                reminders_sent += 1
        for i in snap["inspections"].get(pid, []):
            t, at = i.get("totals") or {}, i.get("processed_at") or 0
            if i["status"] == "ready" and t.get("pending_review"):
                pending += 1
                text = f"{t['pending_review']} finding{'' if t['pending_review'] == 1 else 's'} to review in the {i['kind'].replace('_', '-')} report"
                attention.append({"type": "review", "property_id": pid, "property": pname, "inspection_id": i["id"], "text": text, "ts": at})
                queue["review"].append({"property_id": pid, "property": pname, "inspection_id": i["id"], "kind": i["kind"],
                                        "pending": int(t["pending_review"]), "ts": at})
            if i["status"] == "failed":
                item = {"type": "failed", "property_id": pid, "property": pname, "inspection_id": i["id"],
                        "text": i.get("error") or "Processing failed", "ts": i.get("created_at", 0)}
                attention.append(item)
                queue["failed"].append(item)
            for finding, response in _open_disputes(i):
                queue["disputes"].append({
                    "property_id": pid, "property": pname, "inspection_id": i["id"], "finding_id": finding.get("id"),
                    "description": finding.get("description") or finding.get("item") or "", "note": response.get("note") or "",
                    "respondent_name": response.get("respondent_name") or "", "identity_status": response.get("identity_status") or "",
                    "ts": response.get("at") or 0,
                })
            if i["status"] == "ready" and i["kind"] == "move_out":
                chargeable[0] += int(t.get("chargeable_low", 0))
                chargeable[1] += int(t.get("chargeable_high", 0))
                if at >= month:
                    charge_cur += int(t.get("chargeable_high", 0))
                elif at >= prev:
                    charge_prev += int(t.get("chargeable_high", 0))
            if i["status"] == "ready" and at >= day0 - 29 * 86400:
                activity[max(0, min(29, int((day0 + 86400 - at) // 86400)))]["findings"] += int(t.get("findings", 0))

    for e in outbox.list_entries(statuses=("failed",)):
        if e.get("pid") in names:
            item = {"type": "send_failed", "property_id": e["pid"], "property": names[e["pid"]], "outbox_id": e["id"],
                    "text": f"Message not delivered: {e.get('error') or 'unknown error'}", "ts": e.get("updated_at", 0)}
            attention.append(item)
            queue["failed"].append(item)

    # Beds and walkthroughs: one row per current occupancy.
    rows = _resident_rows(snap)
    beds = [r for r in rows if r["occupancy"]]
    for r in beds:
        occ, person = r["occupancy"], r["resident"] or {}
        base = {"property_id": r["id"], "unit": r["unit"], "property": r["unit"], "occupancy_id": occ["id"],
                "resident_id": person.get("id") or "", "resident_name": person.get("name") or person.get("phone") or "Resident",
                "last_reminder_at": r["reminders"]["last_at"], "reminders": r["reminders"]["count"]}
        if r["move_in_state"] in _OPEN_WALK:
            queue["walkthroughs"].append({**base, "mode": "move_in", "state": r["move_in_state"], "due": occ.get("start_date") or "",
                                          "ts": (r["move_in"] or {}).get("at") or 0})
        if r["move_out_state"] in _OPEN_WALK and _move_out_due(occ):
            queue["walkthroughs"].append({**base, "mode": "move_out", "state": r["move_out_state"], "due": occ.get("end_date") or "",
                                          "ts": (r["move_out"] or {}).get("at") or 0})
        for mode in ("move_in", "move_out"):
            check = r[mode]
            if r[f"{mode}_state"] == "needs_review" and check and (check.get("at") or 0) >= month:
                queue["review"].append({"property_id": r["id"], "property": r["unit"], "check": True, "meeting_id": check["meeting_id"],
                                        "report_url": check.get("report_url") or "", "resident_name": base["resident_name"],
                                        "kind": mode, "pending": len(check.get("findings") or []), "ts": check.get("at") or 0})

    recent.sort(key=lambda e: e.get("ts", 0), reverse=True)
    attention.sort(key=lambda a: a.get("ts", 0), reverse=True)
    for key in ("review", "disputes", "failed"):
        queue[key].sort(key=lambda a: a.get("ts", 0), reverse=True)
    # Soonest deadline first; rows without a date go last.
    queue["walkthroughs"].sort(key=lambda w: (not w["due"], w["due"], w["resident_name"]))

    def pct(cur: float, before: float) -> float | None:
        return None if before <= 0 else round((cur - before) / before * 100, 1)

    prop_new = sum(1 for p in props if p.get("created_at", 0) >= month)
    prop_prev_total = sum(1 for p in props if p.get("created_at", 0) < month)
    messages, people, seen = [], [], set()
    for ev in recent:
        if ev.get("ts", 0) >= day0 - 29 * 86400:
            activity[max(0, min(29, int((day0 + 86400 - ev["ts"]) // 86400)))]["events"] += 1
        if ev.get("kind") in ("message", "direct") and ev.get("direction") == "in":
            messages.append(ev)
    for p in props:
        roster = [("resident", r) for r in snap["residents"].get(p["id"], [])]
        roster.append(("property manager", p.get("landlord") or {}))
        for c in p.get("contractors") or []:
            roster.append(("contractor", c))
        for role, person in roster:
            key = (person.get("name") or person.get("phone") or "").strip()
            if key and (key, role) not in seen:
                seen.add((key, role))
                people.append({"name": person.get("name") or person.get("phone"), "role": role, "property_id": p["id"], "property": p["name"]})
    today_msgs = sum(1 for m in messages if m.get("ts", 0) >= day0)
    pending_items = sum(int((i.get("totals") or {}).get("pending_review") or 0)
                        for insps in snap["inspections"].values() for i in insps if i.get("status") == "ready")
    return {"kpis": {"properties": len(props), "open_issues": open_issues, "pending_review": pending,
                     "chargeable_low": chargeable[0], "chargeable_high": chargeable[1],
                     "properties_trend": pct(len(props), prop_prev_total) if prop_new else (0.0 if prop_prev_total else None),
                     "chargeable_month": charge_cur, "chargeable_trend": pct(charge_cur, charge_prev),
                     "beds_total": len(beds),
                     "beds_recorded": sum(1 for r in beds if r["move_in_state"] in ("done", "needs_review")),
                     "items_to_review": pending_items + len(queue["disputes"]) + sum(1 for q in queue["review"] if q.get("check")),
                     "reminders_sent": reminders_sent},
            "queue": queue,
            "activity": [{"day_offset": k, **v} for k, v in sorted(activity.items())],
            "people": people[:24], "messages": messages[:12], "today_messages": today_msgs,
            "recent": recent[:20], "attention": attention[:12]}


_LIST_LIMIT_MAX = 200


@bp.get("/api/estates/inspections")
@api
def list_all_inspections():
    """Inspections across every unit, newest first: one call instead of one per property."""
    args = request.args
    status, kind = args.get("status") or "", args.get("kind") or ""
    if status and status not in ("draft", "processing", "ready", "failed"):
        raise ValueError("status must be draft, processing, ready or failed")
    if kind and kind not in store.INSPECTION_KINDS:
        raise ValueError(f"kind must be one of {', '.join(store.INSPECTION_KINDS)}")
    try:
        limit = max(1, min(_LIST_LIMIT_MAX, int(args.get("limit") or 50)))
        offset = max(0, int(args.get("cursor") or 0))
    except ValueError:
        raise ValueError("limit and cursor must be whole numbers") from None
    snap = _snapshot()
    props = {p["id"]: p for p in snap["props"]}
    residents = {r["id"]: r for rows in snap["residents"].values() for r in rows}
    occupancies = {o["id"]: o for rows in snap["occupancies"].values() for o in rows}
    community = args.get("community") or ""

    def resident_name(i: dict[str, Any]) -> str:
        occ = occupancies.get(str(i.get("occupancy_id") or "")) or {}
        return str((residents.get(str(occ.get("resident_id") or "")) or {}).get("name") or "")

    everything = [i for pid, rows in snap["inspections"].items() if pid in props for i in rows]
    facets = {
        "communities": _distinct(props[i["property_id"]].get("community") for i in everything),
        "buildings": _distinct(props[i["property_id"]].get("building") for i in everything
                               if not community or props[i["property_id"]].get("community") == community),
    }
    rows = everything
    if args.get("property_id"):
        rows = [i for i in rows if i["property_id"] == args["property_id"]]
    if status:
        rows = [i for i in rows if i.get("status") == status]
    if kind:
        rows = [i for i in rows if i.get("kind") == kind]
    for key in ("community", "building"):
        if args.get(key):
            rows = [i for i in rows if props[i["property_id"]].get(key) == args[key]]
    if args.get("review") == "pending":
        rows = [i for i in rows if i.get("status") == "ready" and (i.get("totals") or {}).get("pending_review")]
    elif args.get("review") == "disputed":
        rows = [i for i in rows if _open_disputes(i)]
    q = str(args.get("q") or "").strip().lower()
    if q:
        rows = [i for i in rows if q in " ".join((str(i.get("label") or ""), str(props[i["property_id"]].get("name") or ""),
                                                  resident_name(i))).lower()]
    rows.sort(key=lambda i: (i.get("created_at") or 0, i.get("id") or ""), reverse=True)
    page = rows[offset:offset + limit]
    cards = []
    for i in page:
        p = props[i["property_id"]]
        cards.append({**_inspection_card(i), "resident_name": resident_name(i), "open_disputes": len(_open_disputes(i)),
                      "property": {k: p.get(k) or "" for k in ("id", "name", "community", "building", "unit")}})
    more = offset + limit < len(rows)
    return {"inspections": cards, "total": len(rows), "next_cursor": str(offset + limit) if more else None, "facets": facets}


# ---------------------------------------------------------------------------
# Properties
# ---------------------------------------------------------------------------

def _validate_contacts(data: dict[str, Any]) -> None:
    for role in ("landlord", "tenant"):
        phone = ((data.get(role) or {}) if isinstance(data.get(role), dict) else {}).get("phone", "")
        if phone and not messaging.valid_handle(phone):
            raise ValueError(f"{role.capitalize()} phone must be a full number like +15551234567 (or an Apple ID email)")


@bp.get("/api/estates/properties")
@api
def list_properties():
    """Units with residents, occupancies and their latest inspection; filterable by community/building/q."""
    args = request.args
    snap = _snapshot()
    community = args.get("community") or ""
    facets = {"communities": _distinct(p.get("community") for p in snap["props"]),
              "buildings": _distinct(p.get("building") for p in snap["props"] if not community or p.get("community") == community)}
    q = str(args.get("q") or "").strip().lower()
    out = []
    for p in snap["props"]:
        if any(args.get(k) and p.get(k) != args[k] for k in ("community", "building")):
            continue
        residents = snap["residents"].get(p["id"], [])
        if q and q not in " ".join([str(p.get(k) or "") for k in ("name", "address", "community", "building", "unit")]
                                   + [str(r.get("name") or "") for r in residents]).lower():
            continue
        insps = snap["inspections"].get(p["id"], [])
        out.append({**p, "residents": residents, "occupancies": snap["occupancies"].get(p["id"], []),
                    "inspections": len(insps), "latest": _inspection_card(insps[0]) if insps else None})
    return {"properties": out, "total": len(out), "facets": facets}


@bp.post("/api/estates/properties")
@api
def create_property():
    data = _body()
    _validate_contacts(data)
    prop = store.create_property(data)
    store.append_event(prop["id"], {"kind": "system", "direction": "internal", "actor": "Mechus", "text": f"Added {prop['name']}"})
    return {"property": prop}


@bp.get("/api/estates/properties/<pid>")
@api
def get_property(pid: str):
    prop = store.get_property(pid)
    if prop is None:
        raise KeyError(pid)
    prop = store.ensure_property_domain(pid)
    return {"property": prop, "residents": store.list_residents(pid), "occupancies": store.list_occupancies(pid),
            "inspections": [_inspection_card(i) for i in store.list_inspections(pid)]}


@bp.patch("/api/estates/properties/<pid>")
@api
def patch_property(pid: str):
    data = _body()
    _validate_contacts(data)
    return {"property": store.patch_property(pid, data)}


@bp.post("/api/estates/properties/<pid>/contractors")
@api
def add_contractor(pid: str):
    data = _body()
    phone = str(data.get("phone") or "").strip()
    if not messaging.valid_handle(phone):
        raise ValueError("Contractor phone must be a full number like +15551234567")
    entry = {"name": str(data.get("name") or "Contractor").strip()[:80], "phone": phone, "trade": str(data.get("trade") or "")[:40]}
    return {"property": store.update_property(pid, lambda p: p.setdefault("contractors", []).append(entry))}


@bp.post("/api/estates/properties/<pid>/residents")
@api
def add_resident(pid: str):
    data = _body()
    phone = str(data.get("phone") or "").strip()
    if phone and not messaging.valid_handle(phone):
        raise ValueError("Resident phone must be a full number like +15551234567 (or an Apple ID email)")
    resident = store.create_resident(pid, data)
    occupancy_data = data.get("occupancy") if isinstance(data.get("occupancy"), dict) else {}
    occupancy = store.create_occupancy(pid, {**occupancy_data, "resident_id": resident["id"]})
    return {"resident": resident, "occupancy": occupancy}


@bp.patch("/api/estates/residents/<rid>")
@api
def patch_resident(rid: str):
    data = _body()
    phone = str(data.get("phone") or "").strip() if "phone" in data else ""
    if phone and not messaging.valid_handle(phone):
        raise ValueError("Resident phone must be a full number like +15551234567 (or an Apple ID email)")
    return {"resident": store.patch_resident(rid, data)}


@bp.get("/api/estates/properties/<pid>/occupancies")
@api
def property_occupancies(pid: str):
    occupancies = store.list_occupancies(pid)
    residents = {r["id"]: r for r in store.list_residents(pid)}
    return {"occupancies": [{**o, "resident": residents.get(o["resident_id"], {})} for o in occupancies]}


@bp.patch("/api/estates/occupancies/<oid>")
@api
def patch_occupancy(oid: str):
    return {"occupancy": store.patch_occupancy(oid, _body())}


@bp.get("/api/estates/properties/<pid>/timeline")
@api
def timeline(pid: str):
    if store.get_property(pid) is None:
        raise KeyError(pid)
    return {"events": store.list_events(pid, limit=int(request.args.get("limit", 300)))}


@bp.get("/api/estates/properties/<pid>/inbox/<name>")
def inbox_asset(pid: str, name: str):
    """Photos/videos texted into the property's iMessage group."""
    import re as _re

    if not store.valid_id(pid, "p") or not _re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", name or "") or ".." in name:
        return Response("Not found", status=404)
    root = (store.base_dir() / "inbox" / pid).resolve()
    path = (root / name).resolve()
    if not str(path).startswith(str(root)) or not path.is_file():
        return Response("Not found", status=404)
    return send_file(path, conditional=True, max_age=3600)


@bp.patch("/api/estates/properties/<pid>/events/<eid>")
@api
def patch_event(pid: str, eid: str):
    data = _body()
    ev = store.update_event(pid, eid, lambda e: e.update(resolved=bool(data.get("resolved"))))
    if ev is None:
        raise KeyError(eid)
    return {"event": ev}


# ---------------------------------------------------------------------------
# Inspections
# ---------------------------------------------------------------------------

@bp.post("/api/estates/properties/<pid>/inspections")
@api
def create_inspection(pid: str):
    insp = store.create_inspection(pid, _body())
    return {"inspection": insp}


@bp.get("/api/estates/inspections/<iid>")
@api
def get_inspection(iid: str):
    insp = store.get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    insp["running"] = pipeline.is_running(iid)
    insp["evidence_record"] = evidence.public_status(insp)
    return {"inspection": insp}


@bp.post("/api/estates/inspections/<iid>/media")
@api
def upload_media(iid: str):
    insp = store.get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    if insp["status"] == "processing":
        raise ValueError("This inspection is processing; wait for it to finish")
    files = request.files.getlist("files")
    if not files:
        raise ValueError("No files received")
    if len(files) > MAX_UPLOAD_FILES:
        raise ValueError(f"Upload at most {MAX_UPLOAD_FILES} files at a time")
    added = []
    saved: list[Path] = []
    ddir = store.media_dir(iid)
    ddir.mkdir(parents=True, exist_ok=True)
    try:
        for f in files:
            name = os.path.basename(f.filename or "upload")
            kind = media.media_kind(name, f.mimetype or "")
            if not kind:
                raise ValueError(f"{name}: unsupported file type (use video, photos, or voice memos)")
            mid = store.new_id("m")
            ext = Path(name).suffix.lower() or {"video": ".mp4", "photo": ".jpg", "audio": ".m4a"}[kind]
            dest = ddir / f"{mid}{ext}"
            f.save(dest)
            saved.append(dest)
            if dest.stat().st_size > MAX_FILE_BYTES:
                raise ValueError(f"{name}: file exceeds the {MAX_FILE_BYTES // (1024 ** 2)} MB per-file limit")
            media.validate_upload(dest, kind)
            rec = {"id": mid, "kind": kind, "filename": name[:120], "path": dest.name, "size": dest.stat().st_size,
                   "sha256": media.sha256_file(dest), "uploaded_at": media.iso_now(), "source": "upload"}
            if kind == "photo":
                rec.update(media.photo_metadata(dest))
            else:
                pr = media.probe(dest)
                rec.update(duration_s=pr.duration_s, width=pr.width, height=pr.height, captured_at=pr.created_at, has_audio=pr.has_audio)
            added.append(rec)
    except Exception:
        for path in saved:
            path.unlink(missing_ok=True)
        raise
    store.update_inspection(iid, lambda i: (i["media"].extend(added), i.update(status="draft") if i["status"] in ("failed",) else None))
    return {"media": added}


@bp.delete("/api/estates/inspections/<iid>/media/<mid>")
@api
def delete_media(iid: str, mid: str):
    def apply(i: dict[str, Any]) -> None:
        if i["status"] == "processing":
            raise ValueError("Can't remove files while processing")
        keep = []
        for m in i["media"]:
            if m["id"] == mid:
                try:
                    (store.media_dir(iid) / m["path"]).unlink()
                except OSError:
                    pass
            else:
                keep.append(m)
        i["media"] = keep
    store.update_inspection(iid, apply)
    return {}


@bp.post("/api/estates/inspections/<iid>/process")
@api
def process(iid: str):
    insp = store.get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    if not insp["media"]:
        raise ValueError("Add at least one video or photo first")
    if not pipeline.start(iid):
        raise ValueError("Already processing")
    return {"started": True, "ai_mode": ai.mode()}


def _review_one(i: dict[str, Any], fid: str, data: dict[str, Any]) -> None:
    """Apply one staff review edit to a finding (caller recomputes totals)."""
    f = next((x for x in i["findings"] if x["id"] == fid), None)
    if f is None:
        raise KeyError(fid)
    if "review" in data:
        if data["review"] not in store.REVIEW_STATES:
            raise ValueError("review must be pending, confirmed or dismissed")
        f["review"] = data["review"]
    if "category" in data:
        if data["category"] not in store.CATEGORIES:
            raise ValueError("unknown category")
        f["category"] = data["category"]
        f["cost"] = costs.estimate(f)
    if "cost_low" in data or "cost_high" in data:
        low = max(0, int(data.get("cost_low", f["cost"]["low"])))
        high = max(low, int(data.get("cost_high", f["cost"]["high"])))
        f["cost"] = {**f["cost"], "low": low, "high": high, "basis": "Edited by staff", "chargeable": low > 0 or high > 0}
    if "note" in data:
        f["note"] = str(data["note"] or "")[:400]
    if data.keys() & {"review", "category", "cost_low", "cost_high"}:
        # A resident dispute counts as answered once staff review the finding after it.
        f["reviewed_at"] = store.now()
        f["reviewed_by"] = auth_routes.actor()["actor_name"]
    if "responsibility" in data:
        value = data["responsibility"] if isinstance(data["responsibility"], dict) else {}
        scope = str(value.get("scope") or "undetermined")
        if scope not in store.RESPONSIBILITY_SCOPES:
            raise ValueError(f"responsibility scope must be one of {', '.join(store.RESPONSIBILITY_SCOPES)}")
        resident_ids = [str(x) for x in value.get("resident_ids") or []]
        valid_residents = {r["id"] for r in store.list_residents(i["property_id"])}
        if any(rid not in valid_residents for rid in resident_ids):
            raise ValueError("responsibility residents must belong to this property")
        if scope == "resident" and len(resident_ids) != 1:
            raise ValueError("resident responsibility requires exactly one resident")
        if scope == "shared" and len(resident_ids) < 2:
            raise ValueError("shared responsibility requires at least two residents")
        f["responsibility"] = {"scope": scope, "resident_ids": resident_ids}


def _retotal(i: dict[str, Any]) -> None:
    i["totals"] = costs.totals(i["findings"])
    i["reviewed"] = i["totals"]["pending_review"] == 0


@bp.patch("/api/estates/inspections/<iid>/findings/<fid>")
@api
def review_finding(iid: str, fid: str):
    data = _body()

    def apply(i: dict[str, Any]) -> None:
        _review_one(i, fid, data)
        _retotal(i)

    return {"inspection": store.update_inspection(iid, apply)}


@bp.patch("/api/estates/inspections/<iid>/findings")
@api
def review_findings(iid: str):
    """Confirm or dismiss many findings at once.

    Only the review state changes here: who is responsible for a charge stays a
    per-finding decision made in the single-finding route.
    """
    data = _body()
    ids = data.get("finding_ids")
    if not isinstance(ids, list) or not ids or len(ids) > 500 or not all(isinstance(x, str) for x in ids):
        raise ValueError("finding_ids must be a list of 1-500 finding ids")
    review = data.get("review")
    if review not in store.REVIEW_STATES:
        raise ValueError("review must be pending, confirmed or dismissed")
    if data.keys() - {"finding_ids", "review"}:
        raise ValueError("Bulk review only changes review; edit costs and responsibility one finding at a time")
    ids = list(dict.fromkeys(ids))

    def apply(i: dict[str, Any]) -> None:
        known = {f["id"] for f in i.get("findings") or []}
        missing = [x for x in ids if x not in known]
        if missing:
            raise ValueError("Unknown finding ids: " + ", ".join(missing[:5]))
        for fid in ids:
            _review_one(i, fid, {"review": review})
        _retotal(i)

    return {"inspection": store.update_inspection(iid, apply), "updated": len(ids)}


@bp.get("/api/estates/inspections/<iid>/evidence")
@api
def inspection_evidence(iid: str):
    insp = store.get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    manifest = evidence.build_manifest(insp)
    artifact = evidence.get_artifact(iid)
    return {
        "status": evidence.public_status(insp),
        "integrity": evidence.integrity_summary(manifest),
        "latest_artifact": artifact,
    }


@bp.post("/api/estates/inspections/<iid>/finalize")
@api
def finalize_report(iid: str):
    artifact = evidence.finalize(
        iid,
        _body(),
        remote_addr=request.remote_addr or "",
        user_agent=request.headers.get("User-Agent") or "",
        account=auth_routes.actor(),
    )
    return {
        "artifact": artifact,
        "verification": evidence.verify_artifact(artifact),
    }


@bp.get("/api/estates/inspections/<iid>/evidence-package.zip")
def evidence_package(iid: str):
    """Download a finalized manifest, readable PDF, originals, and marked evidence."""
    artifact = evidence.get_artifact(iid)
    if artifact is None:
        return _err("Finalize the report before downloading its evidence package", 409, "not_finalized")
    verification = evidence.verify_artifact(artifact)
    if not verification["manifest_matches"]:
        return _err("The stored evidence manifest failed verification", 409, "integrity_failed")
    manifest = artifact.get("manifest") or {}
    version = int(artifact.get("version") or 1)
    insp = store.get_inspection(iid) or {}
    addendum = evidence.responses_after_finalization(artifact, insp)
    # Re-read every listed file now, so the package proves the bytes it contains
    # still match the hashes frozen at finalization.
    current_files = evidence.integrity_summary(evidence.build_manifest(insp)) if insp else {"status": "missing"}
    verification = {**verification, "files_at_packaging": current_files}
    tmp = tempfile.NamedTemporaryFile(prefix=f"tally-{iid}-", suffix=".zip", delete=False)
    tmp_path = Path(tmp.name)
    tmp.close()
    try:
        with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
            archive.writestr("manifest.json", json.dumps(artifact, ensure_ascii=False, indent=2))
            archive.writestr("verification.json", json.dumps(verification, ensure_ascii=False, indent=2))
            if addendum:
                archive.writestr("responses-after-finalization.json", json.dumps(addendum, ensure_ascii=False, indent=2))
            archive.writestr(
                "README.txt",
                "Tally evidence package\n\n"
                "Keep manifest.json, report.pdf, and the originals together. SHA-256 values in the manifest identify exact "
                "file bytes. This package supports authentication and review; it does not itself determine admissibility.\n",
            )
            archive.writestr(
                "report.pdf",
                evidence_pdf.render(
                    manifest,
                    version=version,
                    manifest_sha256=str((artifact.get("integrity") or {}).get("manifest_sha256") or ""),
                    signing=str((artifact.get("integrity") or {}).get("signature_algorithm") or "unsigned"),
                    addendum_responses=addendum,
                ),
            )
            for source in manifest.get("source_records") or []:
                source_iid = str(source.get("inspection_id") or "")
                source_insp = store.get_inspection(source_iid) or {}
                by_id = {str(m.get("id")): m for m in source_insp.get("media") or [] if isinstance(m, dict)}
                for item in source.get("media") or []:
                    original = by_id.get(str(item.get("media_id") or "")) or {}
                    path = store.media_dir(source_iid) / str(original.get("path") or "")
                    if path.is_file():
                        # Prefix the media id: two uploads named IMG_0001.jpg must not collide.
                        name = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(item.get("name") or path.name))[:100]
                        archive.write(path, f"originals/{source_iid}/{item.get('media_id') or path.stem}_{name}")
            for item in manifest.get("evidence_files") or []:
                name = str(item.get("name") or "")
                path = store.resolve_asset(iid, "evidence", name)
                if path:
                    archive.write(path, f"marked-evidence/{path.name}")
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    def _remove_package() -> None:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            log.warning("could not remove temporary evidence package %s", tmp_path)

    response = send_file(
        tmp_path,
        mimetype="application/zip",
        as_attachment=True,
        download_name=f"tally-evidence-{iid}-v{version}.zip",
        conditional=True,
    )
    response.headers["Cache-Control"] = "no-store, private"
    response.call_on_close(_remove_package)
    return response


@bp.post("/api/estates/inspections/<iid>/audio")
@api
def audio(iid: str):
    return {"audio": pipeline.regenerate_audio(iid, str(_body().get("language") or "en"))}


@bp.post("/api/estates/inspections/<iid>/share")
@api
def manage_report_share(iid: str):
    action = str(_body().get("action") or "rotate")
    if action == "revoke":
        inspection = store.revoke_share_token(iid)
    elif action == "rotate":
        raw_days = _body().get("ttl_days")
        ttl_days = int(raw_days) if raw_days is not None else None
        inspection = store.rotate_share_token(iid, ttl_days=ttl_days)
    else:
        raise ValueError("action must be rotate or revoke")
    return {"share": {
        "token": inspection.get("share_token") if action == "rotate" else "",
        "expires_at": inspection.get("share_expires_at"),
        "revoked_at": inspection.get("share_revoked_at"),
    }}


# ---------------------------------------------------------------------------
# Public report (share token)
# ---------------------------------------------------------------------------

# The resident page leaves out staff notes and reviewer names (they stay in the evidence manifest) and shows
# only how a charge is split, not which other residents share it.
_PRIVATE_FINDING_KEYS = ("note", "reviewed_by")


def _public_finding(f: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in f.items() if k not in _PRIVATE_FINDING_KEYS}
    resp = f.get("responsibility")
    if isinstance(resp, dict):
        out["responsibility"] = {"scope": resp.get("scope") or "undetermined", "residents": len(resp.get("resident_ids") or [])}
    return out


def _public_report(insp: dict[str, Any]) -> dict[str, Any]:
    prop = store.get_property(insp["property_id"]) or {}
    keep = ("id", "kind", "label", "status", "rooms", "findings", "totals", "summary_text", "audio", "processed_at",
            "created_at", "warnings")
    out = {k: insp.get(k) for k in keep}
    public_response_keys = ("response", "note", "respondent_name", "identity_status", "at")
    out["responses"] = {
        str(fid): {key: value.get(key) for key in public_response_keys if key in value}
        for fid, value in (insp.get("responses") or {}).items() if isinstance(value, dict)
    }
    out["findings"] = [_public_finding(f) for f in insp.get("findings") or [] if f.get("review") != "dismissed"]
    out["media"] = [{k: m.get(k) for k in ("id", "kind", "filename", "sha256", "captured_at", "uploaded_at", "duration_s", "source")} for m in insp.get("media") or []]
    out["property"] = {"name": prop.get("name"), "address": prop.get("address"), "unit": prop.get("unit"), "kind": prop.get("kind"),
                       "landlord": (prop.get("landlord") or {}).get("name"), "tenant": (prop.get("tenant") or {}).get("name")}
    occupancy = store.get_occupancy(str(insp.get("occupancy_id") or ""))
    resident = store.get_resident(str((occupancy or {}).get("resident_id") or ""))
    out["occupancy"] = ({k: occupancy.get(k) for k in ("id", "academic_term", "space_label", "bed_label", "start_date", "end_date")}
                        | {"resident": (resident or {}).get("name")}) if occupancy else None
    base = store.get_inspection(insp["compare_to"]) if insp.get("compare_to") else None
    out["baseline"] = {"processed_at": base.get("processed_at"), "kind": base.get("kind")} if base else None
    out["evidence_record"] = evidence.public_status(insp, verify_files=True)
    return out


@bp.get("/api/estates/public/<token>")
@api
def public_report(token: str):
    insp = store.inspection_for_token(token)
    if insp is None:
        raise KeyError(token)
    return {"report": _public_report(insp)}


@bp.get("/api/estates/public/<token>/manifest.json")
def public_manifest(token: str):
    insp = store.inspection_for_token(token)
    if insp is None:
        return _err("Not found", 404, "not_found")
    artifact = evidence.get_artifact(insp["id"])
    if artifact is None:
        return _err("This report has not been finalized", 409, "not_finalized")
    response = Response(json.dumps(artifact, ensure_ascii=False, indent=2), mimetype="application/json")
    response.headers["Content-Disposition"] = f'attachment; filename="tally-manifest-{insp["id"]}-v{artifact.get("version", 1)}.json"'
    response.headers["Cache-Control"] = "no-store, private"
    return response


@bp.get("/api/estates/public/<token>/report.pdf")
def public_report_pdf(token: str):
    insp = store.inspection_for_token(token)
    if insp is None:
        return _link_missing("This report link isn't available", "It may have been replaced with a newer link. Ask your property team to send it again.")
    artifact = evidence.get_artifact(insp["id"])
    addendum: dict[str, Any] = {}
    if artifact:
        manifest = artifact.get("manifest") or {}
        version = int(artifact.get("version") or 1)
        digest = str((artifact.get("integrity") or {}).get("manifest_sha256") or "")
        signing = str((artifact.get("integrity") or {}).get("signature_algorithm") or "unsigned")
        addendum = evidence.responses_after_finalization(artifact, insp)
    else:
        manifest = evidence.build_manifest(insp, cached=True)
        version = None
        digest = evidence.manifest_digest(manifest)
        signing = "not finalized"
    response = Response(
        evidence_pdf.render(manifest, version=version, manifest_sha256=digest, signing=signing,
                            addendum_responses=addendum),
        mimetype="application/pdf",
    )
    response.headers["Content-Disposition"] = f'attachment; filename="{evidence_pdf.filename(manifest, version)}"'
    response.headers["Cache-Control"] = "no-store, private"
    return response


@bp.post("/api/estates/public/<token>/response")
@api
def public_response(token: str):
    insp = store.inspection_for_token(token)
    if insp is None:
        raise KeyError(token)
    data = _body()
    fid, resp = str(data.get("finding_id") or ""), str(data.get("response") or "")
    if resp not in ("acknowledge", "dispute"):
        raise ValueError("response must be acknowledge or dispute")
    finding = next((f for f in insp.get("findings") or [] if f.get("id") == fid), None)
    if finding is None:
        raise KeyError(fid)
    if insp.get("kind") != "move_out" or finding.get("review") == "dismissed" or not (finding.get("cost") or {}).get("chargeable"):
        raise ValueError("Only included, chargeable move-out findings can receive a resident response")
    respondent = re.sub(r"\s+", " ", str(data.get("respondent_name") or "").strip())[:120]
    accepted = data.get("accepted") is True
    note = str(data.get("note") or "").strip()[:500]
    if len(respondent) < 2:
        raise ValueError("respondent_name is required")
    if not accepted:
        raise ValueError("The resident declaration must be accepted")
    if resp == "dispute" and not note:
        raise ValueError("A dispute explanation is required")
    verification: dict[str, Any] | None = None
    if resp == "dispute":
        supplied = data.get("verification") if isinstance(data.get("verification"), dict) else {}
        verification = disputes.consume(
            insp, fid, str(supplied.get("challenge_id") or ""), str(supplied.get("code") or "").strip()
        )
    entry = {
        "response": resp,
        "note": note,
        "respondent_name": respondent,
        "declaration": "I am submitting this response as the resident or an authorized representative.",
        "declaration_accepted": accepted,
        "identity_status": "verified_imessage" if verification else "self_attested",
        **({"verification": verification} if verification else {}),
        "at": store.now(),
    }

    def save_response(i: dict[str, Any]) -> None:
        responses = i.setdefault("responses", {})
        previous = responses.get(fid)
        history = list(previous.get("history") or []) if isinstance(previous, dict) else []
        if isinstance(previous, dict):
            history.append({k: v for k, v in previous.items() if k != "history"})
        responses[fid] = {**entry, "history": history[-20:]}

    store.update_inspection(insp["id"], save_response)
    store.append_event(insp["property_id"], {"kind": "system", "direction": "in", "actor": respondent or "Tenant", "role": "tenant",
                                             "text": f"Resident {'disputed' if resp == 'dispute' else 'acknowledged'} finding {fid}" + (f": {entry['note']}" if entry["note"] else ""),
                                             "inspection_id": insp["id"], "finding_id": fid,
                                             "identity_status": entry["identity_status"]})
    if resp == "dispute":
        prop = store.get_property(insp["property_id"]) or {}
        description = re.sub(r"\s+", " ", str(finding.get("description") or finding.get("item") or "finding")).strip()[:160]
        try:
            messaging.send_direct(
                insp["property_id"], "landlord",
                f"Dispute received for {prop.get('name') or 'a property'} ({fid}): {description}. "
                f"{respondent}: {note} Review: {messaging.public_url(f'/r/{token}')}",
            )
        except (messaging.NotConfigured, messaging.SendFailed, ValueError, ChertError) as exc:
            # The response is the authoritative record. A notification outage
            # must not make the resident resubmit or consume another code.
            log.warning("could not send dispute notification for %s: %s", insp["id"], exc)
    return {"response": {key: entry[key] for key in ("response", "note", "respondent_name", "identity_status", "at")}}


@bp.post("/api/estates/public/<token>/response-verification")
def public_response_verification(token: str):
    insp = store.inspection_for_token(token)
    if insp is None:
        return _err("Not found", 404, "not_found")
    data = _body()
    fid = str(data.get("finding_id") or "")
    finding = next((f for f in insp.get("findings") or [] if f.get("id") == fid), None)
    if finding is None:
        return _err("Not found", 404, "not_found")
    if insp.get("kind") != "move_out" or finding.get("review") == "dismissed" or not (finding.get("cost") or {}).get("chargeable"):
        return _err("Only included, chargeable move-out findings can be disputed", 400, "not_disputable")
    try:
        challenge = disputes.issue(
            insp, fid,
            lambda phone, text: messaging.send_verification_code(insp["property_id"], phone, text),
        )
    except disputes.VerificationCooldown as exc:
        response, status = _err(str(exc), 429, "verification_cooldown")
        response.headers["Retry-After"] = str(exc.retry_after)
        return response, status
    except disputes.VerificationNotConfigured as exc:
        return _err(str(exc), 503, "verification_not_configured")
    except disputes.VerificationError as exc:
        return _err(str(exc), 409, "verification_unavailable")
    except messaging.NotConfigured as exc:
        return _err(str(exc), 503, "chert_not_configured")
    except ChertError:
        log.exception("could not deliver resident dispute verification")
        return _err("The verification message could not be delivered. Try again shortly", 502, "verification_delivery_failed")
    return jsonify({"success": True, "verification": challenge})


@bp.get("/api/estates/public/<token>/asset/<kind>/<name>")
def public_asset(token: str, kind: str, name: str):
    insp = store.inspection_for_token(token)
    path = None
    if insp is not None:
        path = store.resolve_asset(insp["id"], kind, name)
        if path is None and kind == "frames" and insp.get("compare_to"):
            path = store.resolve_asset(insp["compare_to"], kind, name)
    if path is None:
        return Response("Not found", status=404)
    resp = send_file(path, conditional=True, max_age=3600)
    return resp


@bp.delete("/api/estates/properties/<pid>")
@api
def delete_property(pid: str):
    store.delete_property(pid)
    return {}


@bp.delete("/api/estates/inspections/<iid>")
@api
def delete_inspection(iid: str):
    if pipeline.is_running(iid):
        raise ValueError("Wait for processing to finish before deleting")
    store.delete_inspection(iid)
    return {}


@bp.post("/api/estates/sample")
@api
def load_sample():
    prop = sample.create_sample()
    return {"property": prop}


def _norm_item(f: dict[str, Any]) -> str:
    import re as _re

    text = f"{f.get('room', '')}|{(f.get('item') or '').lower()}"
    return _re.sub(r"\s+", " ", text).strip()


@bp.get("/api/estates/reports")
@api
def reports():
    """Every finished report, plus issues that keep coming back across a property's reports."""
    rows, recurring = [], []
    for p in store.list_properties():
        insps = [i for i in store.list_inspections(p["id"]) if i["status"] == "ready"]
        seen: dict[str, list[dict[str, Any]]] = {}
        for i in insps:
            t = i.get("totals") or {}
            rows.append({**_inspection_card(i), "property": {"id": p["id"], "name": p["name"], "sample": bool(p.get("sample"))},
                         "responses": len(i.get("responses") or {}), "disputes": sum(1 for r in (i.get("responses") or {}).values() if r.get("response") == "dispute")})
            for f in i.get("findings") or []:
                if f.get("review") == "dismissed" or not f.get("item") or f.get("category") in ("resolved",):
                    continue
                seen.setdefault(_norm_item(f), []).append({"inspection_id": i["id"], "kind": i["kind"], "category": f["category"],
                                                            "at": i.get("processed_at"), "description": f.get("description")})
        for key, hits in seen.items():
            if len({h["inspection_id"] for h in hits}) >= 2:
                room, item = key.split("|", 1)
                recurring.append({"property_id": p["id"], "property": p["name"], "room": room, "item": item, "count": len(hits),
                                  "hits": sorted(hits, key=lambda h: h.get("at") or 0)})
    rows.sort(key=lambda r: r.get("processed_at") or 0, reverse=True)
    recurring.sort(key=lambda r: -r["count"])
    return {"reports": rows, "recurring": recurring[:20]}


@bp.get("/api/estates/outbox")
@api
def list_outbox():
    pid = request.args.get("property_id", "")
    statuses = tuple(s for s in (request.args.get("status") or "").split(",") if s)
    names = {p["id"]: p["name"] for p in store.list_properties()}
    entries = outbox.list_entries(pid=pid, statuses=statuses)[-200:]
    safe = []
    for e in reversed(entries):
        args = e.get("args") or {}
        preview = args.get("text") or args.get("caption") or ("Photo" if e["op"] == "group_photo" else "Voice note" if e["op"] == "voice_note" else e["op"])
        safe.append({k: e.get(k) for k in ("id", "pid", "op", "status", "attempts", "max_attempts", "error", "error_code", "next_at", "created_at", "updated_at")}
                    | {"property": names.get(e.get("pid"), ""), "preview": str(preview)[:140]})
    return {"entries": safe}


@bp.post("/api/estates/outbox/<oid>/retry")
@api
def retry_outbox(oid: str):
    e = outbox.retry(oid)
    return {"entry": {k: e.get(k) for k in ("id", "status", "error", "attempts")}}


@bp.post("/api/estates/outbox/<oid>/cancel")
@api
def cancel_outbox(oid: str):
    e = outbox.cancel(oid)
    return {"entry": {k: e.get(k) for k in ("id", "status")}}


# ---------------------------------------------------------------------------
# Chert actions
# ---------------------------------------------------------------------------

@bp.post("/api/estates/properties/<pid>/group")
@api
def create_group(pid: str):
    return {"event": messaging.create_group(pid, str(_body().get("intro") or ""))}


@bp.post("/api/estates/properties/<pid>/messages")
@api
def send_message(pid: str):
    if request.files.get("photo"):
        f = request.files["photo"]
        data = f.read()
        if len(data) > 100 * 1024 ** 2:
            raise ValueError("Photos must be under 100 MB")
        return {"event": messaging.send_photo(pid, data, os.path.basename(f.filename or "photo.jpg"), f.mimetype or "image/jpeg",
                                              caption=str(request.form.get("text") or ""))}
    text = str(_body().get("text") or "").strip()
    if not text:
        raise ValueError("Message is empty")
    return {"event": messaging.send_text(pid, text[:4000])}


@bp.post("/api/estates/properties/<pid>/report/<iid>/send")
@api
def send_report(pid: str, iid: str):
    return {"event": messaging.send_report(pid, iid)}


@bp.post("/api/estates/properties/<pid>/voice-note")
@api
def voice_note(pid: str):
    d = _body()
    return {"event": messaging.send_voice_note(pid, str(d.get("inspection_id") or ""), str(d.get("role") or "tenant"), str(d.get("language") or ""))}


@bp.post("/api/estates/properties/<pid>/direct")
@api
def direct(pid: str):
    d = _body()
    text = str(d.get("text") or "").strip()
    if not text:
        raise ValueError("Message is empty")
    role = str(d.get("role") or "tenant")
    if role not in ("landlord", "tenant"):
        raise ValueError("role must be landlord or tenant")
    return {"event": messaging.send_direct(pid, role, text[:4000], str(d.get("effect") or ""))}


@bp.post("/api/estates/properties/<pid>/events/<eid>/react")
@api
def react(pid: str, eid: str):
    reaction = str(_body().get("reaction") or "")
    if reaction not in REACTIONS:
        raise ValueError(f"reaction must be one of {', '.join(REACTIONS)}")
    return {"event": messaging.react(pid, eid, reaction)}


@bp.post("/api/estates/properties/<pid>/events/<eid>/edit")
@api
def edit(pid: str, eid: str):
    text = str(_body().get("text") or "").strip()
    if not text:
        raise ValueError("New text is empty")
    return {"event": messaging.edit(pid, eid, text)}


@bp.post("/api/estates/properties/<pid>/typing")
@api
def typing(pid: str):
    return {"result": messaging.typing(pid)}


@bp.post("/api/estates/properties/<pid>/facetime")
@api
def facetime(pid: str):
    d = _body()

    def _start_agent_call(payload: dict[str, Any]) -> dict[str, Any]:
        # Reuse the API server's own join route so the call gets a session: /api/status,
        # /api/stop and the one-call-per-line guard all work for calls started here.
        headers = {k: request.headers[k] for k in ("X-API-Key", "Authorization") if k in request.headers}
        resp = current_app.test_client().post("/api/join-meeting", json=payload, headers=headers)
        data = resp.get_json(silent=True) or {}
        if resp.status_code >= 400:
            raise RuntimeError(str(data.get("error") or data.get("message") or f"could not start the call (HTTP {resp.status_code})"))
        return data

    call = messaging.facetime(
        pid, str(d.get("role") or "tenant"), bool(d.get("video", True)),
        inspect_mode=str(d.get("inspect_mode") or ""), occupancy_id=str(d.get("occupancy_id") or ""),
        start_call=_start_agent_call,
    )
    if call.get("inspect_mode") and call.get("meeting_id"):
        from mechus.estates import checks as check_reports

        check_reports.notify_landlord_when_done(pid, call["meeting_id"], _find_check)
    return {"call": call}


@bp.post("/api/estates/properties/<pid>/walkthrough-link")
@api
def create_walkthrough_link(pid: str):
    """Create a private Android/browser walkthrough link (the agent starts when the resident opens it)."""
    return _issue_walkthrough_link(pid, _body())


def _issue_walkthrough_link(pid: str, d: dict[str, Any]) -> dict[str, Any]:
    import uuid

    from mechus.chert_client import ChertConfig, livekit_sdk_available_reason
    from mechus.estates import walkthrough_invites

    prop = store.get_property(pid)
    if prop is None:
        raise KeyError(pid)
    send_sms = bool(d.get("send_sms"))
    mode = str(d.get("inspect_mode") or "move_in").strip().lower().replace("-", "_")
    if mode not in ("move_in", "move_out"):
        raise ValueError("inspect_mode must be move_in or move_out")
    occupancy_id = str(d.get("occupancy_id") or "").strip()
    if not occupancy_id:
        active = store.list_occupancies(pid, active_only=True)
        if len(active) != 1:
            raise ValueError("occupancy_id is required unless the unit has exactly one current resident")
        occupancy_id = active[0]["id"]
    occupancy = store.get_occupancy(occupancy_id)
    if occupancy is None or occupancy.get("property_id") != pid:
        raise ValueError("occupancy_id must belong to this property")
    resident = store.get_resident(str(occupancy.get("resident_id") or "")) or {}
    sms_phone = ""
    if send_sms:
        if not sms.configured():
            raise RuntimeError(
                "Android text delivery is not configured: set TWILIO_ACCOUNT_SID, "
                "TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID"
            )
        sms_phone = sms.normalize_phone(str(resident.get("phone") or ""))

    cfg = ChertConfig.from_env()
    livekit_missing = [
        name
        for name, value in (
            ("LIVEKIT_URL", cfg.livekit_url),
            ("LIVEKIT_API_KEY", cfg.livekit_api_key),
            ("LIVEKIT_API_SECRET", cfg.livekit_api_secret),
        )
        if not value
    ]
    if livekit_missing:
        raise RuntimeError("Browser walkthroughs are not configured: set " + ", ".join(livekit_missing))
    lk_ok, lk_reason = livekit_sdk_available_reason()
    if not lk_ok:
        raise RuntimeError(f"LiveKit SDK is unavailable: {lk_reason}")

    meeting_id = "walk-" + uuid.uuid4().hex
    ttl_s = int(d.get("ttl_s") or walkthrough_invites.DEFAULT_TTL_S)
    token, invite = walkthrough_invites.create(
        property_id=pid,
        occupancy_id=occupancy_id,
        meeting_id=meeting_id,
        mode=mode,
        resident_name=str(resident.get("name") or "Resident"),
        ttl_s=ttl_s,
    )
    store.append_event(pid, {
        "kind": "walkthrough_invite",
        "direction": "out",
        "actor": "Tally",
        "text": f"Created private browser {mode.replace('_', '-')} walkthrough link",
        "meeting_id": meeting_id,
        "inspect_mode": mode,
        "occupancy_id": occupancy_id,
        "expires_at": invite["expires_at"],
    })
    public_base = (os.getenv("MECHUS_PUBLIC_BASE_URL") or "").rstrip("/")
    if not public_base and request.headers.get("X-Mechus-Vercel-Bridge") == "1":
        forwarded_host = (request.headers.get("X-Forwarded-Host") or "").split(",", 1)[0].strip()
        if re.fullmatch(r"[A-Za-z0-9.-]+(?::\d{1,5})?", forwarded_host):
            public_base = "https://" + forwarded_host
    public_base = public_base or request.url_root.rstrip("/")
    walkthrough = {
        "url": public_base + "/walkthrough/" + token,
        "meeting_id": meeting_id,
        "occupancy_id": occupancy_id,
        "inspect_mode": mode,
        "expires_at": invite["expires_at"],
        "status_url": f"/api/status?meeting_id={meeting_id}",
    }
    result: dict[str, Any] = {"walkthrough": walkthrough}
    if send_sms:
        first_name = str(resident.get("name") or "there").strip().split()[0]
        message = (
            f"Hi {first_name}, Tally is ready for your {mode.replace('_', '-')} walkthrough. "
            f"Open this private link within 30 minutes: {walkthrough['url']}"
        )
        try:
            delivery = sms.send(sms_phone, message)
            store.append_event(pid, {
                "kind": "walkthrough_invite_sms", "direction": "out", "actor": "Tally",
                "text": f"Texted private {mode.replace('_', '-')} walkthrough link",
                "meeting_id": meeting_id, "occupancy_id": occupancy_id, "inspect_mode": mode,
                "message_id": delivery["message_id"], "delivery": delivery["status"],
            })
            result["delivery"] = delivery
        except sms.SmsDeliveryError as exc:
            log.warning("walkthrough SMS failed for %s: %s", meeting_id, exc)
            store.append_event(pid, {
                "kind": "walkthrough_invite_sms", "direction": "out", "actor": "Tally",
                "text": f"Could not text private {mode.replace('_', '-')} walkthrough link",
                "meeting_id": meeting_id, "occupancy_id": occupancy_id, "inspect_mode": mode,
                "delivery": "failed", "error": str(exc),
            })
            result["delivery"] = {"provider": "twilio", "status": "failed", "error": str(exc)}
    return result


_bulk_lock = threading.Lock()
_SKIP_REASONS = {
    "not_current": "This resident's occupancy has ended",
    "already_recorded": "This walkthrough is already recorded",
    "recently_sent": "A link was already texted in the last 30 minutes",
}


@bp.post("/api/estates/walkthrough-links/bulk")
@api
def bulk_walkthrough_links():
    """Text private walkthrough links to many residents at once (reminders until done).

    Skips residents whose walkthrough is already recorded or in progress, and anyone
    texted a link for the same walkthrough within the link's lifetime, so a double
    click or a second staff member never texts a resident twice. ``force`` sends anyway.
    """
    from mechus.estates import walkthrough_invites

    d = _body()
    ids = d.get("occupancy_ids")
    if not isinstance(ids, list) or not ids or len(ids) > 500 or not all(isinstance(x, str) for x in ids):
        raise ValueError("occupancy_ids must be a list of 1-500 occupancy ids")
    mode = str(d.get("inspect_mode") or "move_in").strip().lower().replace("-", "_")
    if mode not in ("move_in", "move_out"):
        raise ValueError("inspect_mode must be move_in or move_out")
    send_sms = bool(d.get("send_sms", True))
    force = bool(d.get("force"))
    if send_sms and not sms.configured():
        raise RuntimeError("Text delivery is not configured: set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, "
                           "and TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID")
    window = walkthrough_invites.DEFAULT_TTL_S
    per_unit: dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]] = {}
    results: list[dict[str, Any]] = []

    def skip(base: dict[str, Any], reason: str) -> None:
        results.append({**base, "status": "skipped", "code": reason, "reason": _SKIP_REASONS[reason]})

    with _bulk_lock:
        for oid in dict.fromkeys(ids):
            occupancy = store.get_occupancy(oid)
            if occupancy is None:
                results.append({"occupancy_id": oid, "status": "failed", "error": "Resident not found"})
                continue
            pid = str(occupancy.get("property_id") or "")
            resident = store.get_resident(str(occupancy.get("resident_id") or "")) or {}
            base = {"occupancy_id": oid, "property_id": pid, "resident_name": resident.get("name") or ""}
            if occupancy.get("status") not in ("active", "notice"):
                skip(base, "not_current")
                continue
            if pid not in per_unit:
                events = store.list_events(pid, limit=500)
                per_unit[pid] = (events, _walkthrough_checks(pid, events), store.list_inspections(pid))
            events, checks, inspections = per_unit[pid]
            if not force:
                check = next((c for c in checks if c["mode"] == mode and c.get("occupancy_id") in ("", oid)), None)
                mine = [i for i in inspections if str(i.get("occupancy_id") or "") in ("", oid)]
                if _walk_state(mode, check, mine) in ("done", "needs_review", "in_progress"):
                    skip(base, "already_recorded")
                    continue
                cutoff = time.time() - window
                if send_sms and any(
                    e.get("kind") == "walkthrough_invite_sms" and e.get("occupancy_id") == oid and e.get("delivery") != "failed"
                    and e.get("inspect_mode", mode) == mode and (e.get("ts") or 0) >= cutoff for e in events
                ):
                    skip(base, "recently_sent")
                    continue
            try:
                made = _issue_walkthrough_link(pid, {"inspect_mode": mode, "occupancy_id": oid, "send_sms": send_sms})
            except (KeyError, ValueError, RuntimeError) as exc:
                results.append({**base, "status": "failed", "error": str(exc) or "Could not create the link"})
                continue
            delivery = made.get("delivery") or {}
            if send_sms and delivery.get("status") == "failed":
                results.append({**base, "status": "failed", "error": delivery.get("error") or "The text could not be sent"})
            else:
                results.append({**base, "status": "sent" if send_sms else "created", "url": made["walkthrough"]["url"]})
            # Later ids in this unit should see the text we just sent.
            per_unit.pop(pid, None)

    count = lambda status: sum(1 for r in results if r["status"] == status)  # noqa: E731
    return {"results": results, "sent": count("sent") + count("created"), "skipped": count("skipped"), "failed": count("failed")}


_roster_lock = threading.Lock()


@bp.post("/api/estates/roster/import")
@api
def roster_import():
    """Import residents from a roster CSV. ``?dry_run=1`` previews without writing."""
    from mechus.estates import roster

    csv_text = _body().get("csv")
    dry_run = request.args.get("dry_run") in ("1", "true", "yes")
    with _roster_lock:
        result = roster.plan(csv_text, _snapshot())
        if not dry_run:
            if not result["summary"]["ok"]:
                raise ValueError("No rows to import: fix the errors shown in the preview")
            roster.apply(result)
    return {**result, "dry_run": dry_run}


@bp.post("/api/estates/walkthrough/<token>/join")
@api
def join_walkthrough(token: str):
    """Exchange a one-time invite for a short-lived, room-only LiveKit JWT."""
    from mechus.chert_client import ChertConfig, mint_livekit_token, room_name_for_meeting
    from mechus.estates import walkthrough_invites

    cfg = ChertConfig.from_env()
    if not cfg.livekit_url or not cfg.livekit_api_key or not cfg.livekit_api_secret:
        raise RuntimeError("Browser walkthroughs are temporarily unavailable")
    invite = walkthrough_invites.consume(token)
    occupancy = store.get_occupancy(str(invite.get("occupancy_id") or ""))
    if occupancy is None or occupancy.get("property_id") != invite.get("property_id"):
        raise ValueError("This walkthrough is no longer available")
    meeting_id = str(invite["meeting_id"])
    payload = {
        "meeting_link": f"livekit://{meeting_id}",
        "meeting_id": meeting_id,
        "join_backend": "livekit_guest",
        "user_id": f"property-{invite['property_id']}",
        "display_name": "Tally",
        "video": True,
        "inspect_mode": str(invite["mode"]),
        "inspect_unit": str(invite["occupancy_id"]),
    }
    internal_headers = {}
    api_key = (os.getenv("MECHUS_API_KEY") or "").strip()
    if api_key:
        internal_headers["X-API-Key"] = api_key
    try:
        started = current_app.test_client().post("/api/join-meeting", json=payload, headers=internal_headers)
    except Exception as exc:
        walkthrough_invites.release(token, consumed_at=float(invite["consumed_at"]))
        log.exception("walkthrough join crashed for %s", invite.get("property_id"))
        raise RuntimeError("We couldn't start your walkthrough just now. Please try again in a minute.") from exc
    started_data = started.get_json(silent=True) or {}
    if started.status_code >= 400:
        # Transient worker startup failures are retryable.  Do not burn the
        # one-time invite when no worker was actually created.
        walkthrough_invites.release(token, consumed_at=float(invite["consumed_at"]))
        # Residents see a plain retry message; the operator detail goes to the server log.
        log.warning("walkthrough join failed for %s (%s): %s", invite.get("property_id"), started.status_code, started_data.get("error"))
        raise RuntimeError("We couldn't start your walkthrough just now. Please try again in a minute.")
    store.append_event(str(invite["property_id"]), {
        "kind": "livekit_walkthrough",
        "direction": "in",
        "actor": str(invite.get("resident_name") or "Resident"),
        "text": f"Opened private browser {str(invite['mode']).replace('_', '-')} walkthrough",
        "meeting_id": meeting_id,
        "inspect_mode": invite["mode"],
        "occupancy_id": invite["occupancy_id"],
    })
    identity = "resident-guest"
    access_token = mint_livekit_token(
        api_key=cfg.livekit_api_key,
        api_secret=cfg.livekit_api_secret,
        identity=identity,
        room=room_name_for_meeting(meeting_id),
        ttl_s=20 * 60,
        name=str(invite.get("resident_name") or "Resident"),
        can_publish=True,
        can_subscribe=True,
    )
    response = jsonify({
        "success": True,
        "connection": {
            "url": cfg.livekit_url,
            "token": access_token,
            "meeting_id": invite["meeting_id"],
            "mode": invite["mode"],
        }
    })
    response.headers["Cache-Control"] = "no-store, private"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@bp.post("/api/estates/test-send")
@api
def test_send():
    d = _body()
    phone = str(d.get("phone") or "").strip()
    if not messaging.valid_handle(phone):
        raise ValueError("Enter a full number like +15551234567")
    res = messaging.client().send(phone, str(d.get("text") or "Mechus is connected ✅"), effect=str(d.get("effect") or ""))
    return {"result": res}


# ---------------------------------------------------------------------------
# Webhook
# ---------------------------------------------------------------------------

def _deduper() -> EventDeduper:
    return EventDeduper(store.base_dir() / "chert-events")


@bp.post("/webhooks/chert")
def chert_webhook():
    # The global media-upload ceiling is intentionally large; webhook JSON is not.
    # Check both declared and actual sizes because Content-Length is optional.
    max_webhook_bytes = 1024 * 1024
    if request.content_length is not None and request.content_length > max_webhook_bytes:
        return _err("webhook payload too large", 413, "payload_too_large")
    raw = request.get_data(cache=False)
    if len(raw) > max_webhook_bytes:
        return _err("webhook payload too large", 413, "payload_too_large")
    secret = (os.getenv("MECHUS_CHERT_WEBHOOK_SECRET") or "").strip()
    insecure_requested = (os.getenv("MECHUS_CHERT_WEBHOOK_INSECURE") or "").strip() == "1"
    production = ((os.getenv("MECHUS_ENV") or "").strip().lower() in ("prod", "production")
                  or (os.getenv("MECHUS_STRICT_READINESS") or "").strip() == "1")
    insecure = insecure_requested and not production
    if not (insecure or verify_signature(secret, raw, dict(request.headers))):
        return _err("invalid signature", 401)
    try:
        payload = json.loads(raw.decode("utf-8") or "{}")
    except ValueError:
        return _err("invalid JSON", 400)
    event = parse_event(payload if isinstance(payload, dict) else {})
    event_id = str(event.event_id or (payload or {}).get("event_id") or (payload or {}).get("id") or request.headers.get("X-Webhook-Event-Id") or "") if event else ""
    if event is None:
        return jsonify({"success": True, "ignored": True})
    if not event_id or len(event_id) > 200:
        return _err("webhook event id is required", 400, "invalid_event_id")
    if not _deduper().first_time(event_id):
        return jsonify({"success": True, "duplicate": True})
    messaging.note_webhook(type(event).__name__)

    def work() -> None:
        try:
            if isinstance(event, InboundMessage):
                messaging.handle_message(event)
            elif isinstance(event, InboundReaction):
                messaging.handle_reaction(event)
        except Exception:  # noqa: BLE001
            log.exception("chert webhook handling failed")

    _WEBHOOK_WORKERS.submit(work)
    return jsonify({"success": True})


def register(app) -> None:
    app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES
    app.register_blueprint(bp)
    from mechus.estates.auth_routes import bp as auth_bp

    app.register_blueprint(auth_bp)
    try:
        outbox.start()  # resume sends that were pending when the server stopped
    except Exception:  # noqa: BLE001
        log.exception("couldn't resume the Chert outbox")
