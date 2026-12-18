"""Versioned, tamper-evident evidence records for inspection reports.

The JSON manifest is the machine-verifiable record.  The PDF is a readable
rendering of a frozen manifest.  HMAC signing is an integrity control for the
operator; it is deliberately not described as a court or notarial signature.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import tempfile
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from mechus.estates import media, store

SCHEMA = "tally.evidence-manifest.v1"
ARTIFACT_SCHEMA = "tally.evidence-artifact.v1"
ATTESTATION_TEXT = (
    "I reviewed this inspection report and its referenced evidence. To the best "
    "of my knowledge, the report accurately reflects the condition evidence and "
    "review decisions recorded by Tally at the time of finalization."
)


def _iso(ts: Any) -> str:
    try:
        return datetime.fromtimestamp(float(ts), UTC).isoformat().replace("+00:00", "Z")
    except (TypeError, ValueError, OSError):
        return ""


def _canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _digest(value: Any) -> str:
    return hashlib.sha256(_canonical(value)).hexdigest()


def manifest_digest(manifest: dict[str, Any]) -> str:
    return _digest(manifest)


def _reports_dir(iid: str, *, create: bool = False) -> Path:
    path = store.base_dir() / "reports" / iid
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


# Hashing multi-GB originals on every public page view is slow and lets anyone
# with a share link make the server do heavy I/O.  Display paths reuse a hash
# while the file's size and mtime are unchanged; finalization and evidence
# packages always re-read the bytes.
_hash_cache: dict[str, tuple[int, int, str]] = {}
_hash_lock = threading.Lock()
_HASH_CACHE_MAX = 5000


def _file_sha256(path: Path, *, cached: bool) -> str:
    st = path.stat()
    key = str(path)
    if cached:
        with _hash_lock:
            hit = _hash_cache.get(key)
        if hit and hit[0] == st.st_size and hit[1] == st.st_mtime_ns:
            return hit[2]
    digest = media.sha256_file(path)
    with _hash_lock:
        if len(_hash_cache) >= _HASH_CACHE_MAX:
            _hash_cache.clear()
        _hash_cache[key] = (st.st_size, st.st_mtime_ns, digest)
    return digest


def _safe_copy(value: Any) -> Any:
    """Round-trip JSON data so a manifest cannot retain mutable store objects."""
    return json.loads(json.dumps(value, ensure_ascii=False))


def _file_record(path: Path, *, name: str, kind: str, recorded_sha256: str = "", cached: bool = False) -> dict[str, Any]:
    exists = path.is_file()
    current = _file_sha256(path, cached=cached) if exists else ""
    recorded = str(recorded_sha256 or "")
    if not exists:
        status = "missing"
    elif recorded and not hmac.compare_digest(recorded, current):
        status = "mismatch"
    else:
        status = "verified"
    return {
        "name": name,
        "kind": kind,
        "size_bytes": path.stat().st_size if exists else None,
        "recorded_sha256": recorded,
        "sha256": current,
        "status": status,
    }


def _inspection_sources(insp: dict[str, Any], *, cached: bool = False) -> list[dict[str, Any]]:
    ids = {str(insp.get("id") or "")}
    if insp.get("compare_to"):
        ids.add(str(insp["compare_to"]))
    for finding in insp.get("findings") or []:
        for side in ("before", "after"):
            ref = finding.get(side) if isinstance(finding, dict) else None
            if isinstance(ref, dict) and ref.get("inspection_id"):
                ids.add(str(ref["inspection_id"]))
    sources = []
    for iid in sorted(x for x in ids if store.valid_id(x, "i")):
        source = store.get_inspection(iid)
        if not source:
            sources.append({"inspection_id": iid, "status": "missing", "media": []})
            continue
        originals = []
        for item in source.get("media") or []:
            if not isinstance(item, dict):
                continue
            record = _file_record(
                store.media_dir(iid) / str(item.get("path") or ""),
                name=str(item.get("filename") or item.get("path") or "source"),
                kind=str(item.get("kind") or "file"),
                recorded_sha256=str(item.get("sha256") or ""),
                cached=cached,
            )
            record.update({
                "media_id": item.get("id"),
                "captured_at": item.get("captured_at") or "",
                "uploaded_at": item.get("uploaded_at") or "",
                "source": item.get("source") or "",
                "duration_s": item.get("duration_s"),
            })
            originals.append(record)
        sources.append({
            "inspection_id": iid,
            "kind": source.get("kind"),
            "created_at": _iso(source.get("created_at")),
            "processed_at": _iso(source.get("processed_at")),
            "status": "verified" if all(x["status"] == "verified" for x in originals) else "failed",
            "media": originals,
        })
    return sources


def _evidence_files(insp: dict[str, Any], *, cached: bool = False) -> list[dict[str, Any]]:
    names: set[str] = set()
    for finding in insp.get("findings") or []:
        if not isinstance(finding, dict):
            continue
        for side in ("before", "after"):
            ref = finding.get(side)
            if isinstance(ref, dict) and ref.get("image"):
                names.add(str(ref["image"]))
    return [
        _file_record(store.evidence_dir(insp["id"]) / name, name=name, kind="annotated_evidence", cached=cached)
        for name in sorted(names)
    ]


# Fields a records custodian attests to.  Resident responses, translated audio,
# progress counters and timestamps are excluded so they do not make a signed
# record look "changed after finalization".
_ATTESTED_FIELDS = ("kind", "status", "property_id", "occupancy_id", "compare_to", "summary_text",
                    "rooms", "findings", "totals", "warnings", "label", "scope")


def content_fingerprint(insp: dict[str, Any]) -> str:
    content = {k: insp.get(k) for k in _ATTESTED_FIELDS}
    content["media"] = sorted(
        (str(m.get("id") or ""), str(m.get("sha256") or ""))
        for m in insp.get("media") or [] if isinstance(m, dict)
    )
    return _digest(_safe_copy(content))


def build_manifest(insp: dict[str, Any], *, generated_at: float | None = None,
                   attestation: dict[str, Any] | None = None, cached: bool = False) -> dict[str, Any]:
    prop = store.get_property(str(insp.get("property_id") or "")) or {}
    occupancy = store.get_occupancy(str(insp.get("occupancy_id") or "")) or {}
    resident = store.get_resident(str(occupancy.get("resident_id") or "")) or {}
    baseline = store.get_inspection(str(insp.get("compare_to") or "")) if insp.get("compare_to") else None
    sources = _inspection_sources(insp, cached=cached)
    evidence_files = _evidence_files(insp, cached=cached)
    events = [
        _safe_copy(event) for event in store.list_events(str(insp.get("property_id") or ""), limit=10000)
        if str(event.get("inspection_id") or "") == str(insp.get("id") or "")
    ]
    # Network/provider identifiers can be useful, but message contents unrelated
    # to the inspection are intentionally excluded from the evidence package.
    return {
        "schema": SCHEMA,
        "generated_at": _iso(generated_at if generated_at is not None else store.now()),
        "record": {
            "inspection_id": insp.get("id"),
            "record_revision": int(insp.get("record_revision") or 1),
            "content_sha256": content_fingerprint(insp),
            "kind": insp.get("kind"),
            "label": insp.get("label") or "",
            "status": insp.get("status"),
            "created_at": _iso(insp.get("created_at")),
            "processed_at": _iso(insp.get("processed_at")),
            "reviewed": bool(insp.get("reviewed")),
        },
        "property": {
            "property_id": prop.get("id"),
            "organization_id": prop.get("organization_id"),
            "name": prop.get("name") or "",
            "address": prop.get("address") or "",
            "community": prop.get("community") or "",
            "building": prop.get("building") or "",
            "unit": prop.get("unit") or "",
        },
        "occupancy": {
            "occupancy_id": occupancy.get("id"),
            "resident_id": resident.get("id"),
            "resident_name": resident.get("name") or (prop.get("tenant") or {}).get("name") or "",
            "academic_term": occupancy.get("academic_term") or "",
            "space_label": occupancy.get("space_label") or "",
            "bed_label": occupancy.get("bed_label") or "",
            "start_date": occupancy.get("start_date") or "",
            "end_date": occupancy.get("end_date") or "",
        },
        "baseline": {
            "inspection_id": (baseline or {}).get("id"),
            "processed_at": _iso((baseline or {}).get("processed_at")),
        } if baseline else None,
        "summary": str(insp.get("summary_text") or ""),
        "coverage": _safe_copy(insp.get("rooms") or []),
        "findings": _safe_copy([
            finding for finding in (insp.get("findings") or [])
            if isinstance(finding, dict) and finding.get("review") != "dismissed"
        ]),
        "dismissed_findings": _safe_copy([
            finding for finding in (insp.get("findings") or [])
            if isinstance(finding, dict) and finding.get("review") == "dismissed"
        ]),
        "totals": _safe_copy(insp.get("totals") or {}),
        "resident_responses": _safe_copy(insp.get("responses") or {}),
        "warnings": _safe_copy(insp.get("warnings") or []),
        "source_records": sources,
        "evidence_files": evidence_files,
        "audit_events": events,
        "method": {
            "description": (
                "Tally preserves uploaded source files without modification, computes SHA-256 identifiers, "
                "extracts review frames, and uses automated analysis to propose findings. A human reviewer "
                "must confirm or dismiss every proposed finding before finalization."
            ),
            "automated_findings_are_opinions": True,
            "costs_are_estimates": True,
            "sha256_process": "SHA-256 calculated over the exact stored bytes of each listed file.",
        },
        "attestation": _safe_copy(attestation) if attestation else None,
    }


def integrity_summary(manifest: dict[str, Any]) -> dict[str, Any]:
    originals = [m for src in manifest.get("source_records") or [] for m in src.get("media") or []]
    derivatives = list(manifest.get("evidence_files") or [])
    files = originals + derivatives
    failures = [f for f in files if f.get("status") != "verified"]
    return {
        "status": "verified" if files and not failures else ("no_files" if not files else "failed"),
        "files_checked": len(files),
        "originals_checked": len(originals),
        "failures": [{"name": f.get("name"), "status": f.get("status")} for f in failures],
    }


def _key_id(key: bytes) -> str:
    return hashlib.sha256(b"tally-report-key:" + key).hexdigest()[:16]


def _signing_keys() -> list[bytes]:
    """Current key first, then MECHUS_REPORT_SIGNING_PREVIOUS_KEYS (comma separated) for rotation."""
    keys = [(os.getenv("MECHUS_REPORT_SIGNING_KEY") or "").strip()]
    keys += [k.strip() for k in (os.getenv("MECHUS_REPORT_SIGNING_PREVIOUS_KEYS") or "").split(",")]
    return [k.encode("utf-8") for k in keys if k]


def _sign(digest: str) -> tuple[str, str, str]:
    key = (os.getenv("MECHUS_REPORT_SIGNING_KEY") or "").strip().encode("utf-8")
    if not key:
        return "", "unsigned", ""
    return hmac.new(key, digest.encode("ascii"), hashlib.sha256).hexdigest(), "hmac-sha256", _key_id(key)


_finalize_lock = threading.Lock()


def _write_new_version(iid: str, artifact: dict[str, Any]) -> int:
    """Write the next vNNNN.json without ever overwriting an existing version.

    os.link fails if the target exists, so two concurrent finalizations (even
    in different worker processes) get distinct version numbers.
    """
    folder = _reports_dir(iid, create=True)
    with _finalize_lock:
        for _ in range(100):
            versions = list_versions(iid)
            version = (versions[-1] if versions else 0) + 1
            artifact["version"] = version
            fd, tmp = tempfile.mkstemp(dir=folder, prefix=".v", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(artifact, fh, ensure_ascii=False, indent=2)
                    fh.flush()
                    os.fsync(fh.fileno())
                try:
                    os.link(tmp, folder / f"v{version:04d}.json")
                    return version
                except FileExistsError:
                    continue
            finally:
                Path(tmp).unlink(missing_ok=True)
    raise RuntimeError("Could not allocate a report version")


def finalize(iid: str, data: dict[str, Any], *, remote_addr: str = "", user_agent: str = "",
             account: dict[str, Any] | None = None) -> dict[str, Any]:
    insp = store.get_inspection(iid)
    if insp is None:
        raise KeyError(iid)
    if insp.get("status") != "ready":
        raise ValueError("Only a finished report can be finalized")
    if int((insp.get("totals") or {}).get("pending_review") or 0) or not insp.get("reviewed"):
        raise ValueError("Review every finding before finalizing the report")
    name = re.sub(r"\s+", " ", str(data.get("custodian_name") or "").strip())[:120]
    title = re.sub(r"\s+", " ", str(data.get("custodian_title") or "").strip())[:120]
    if len(name) < 2:
        raise ValueError("Custodian name is required")
    if len(title) < 2:
        raise ValueError("Custodian title or role is required")
    if data.get("accepted") is not True:
        raise ValueError("The reviewer must accept the attestation")
    at = store.now()
    attestation = {
        "statement": ATTESTATION_TEXT,
        "custodian_name": name,
        "custodian_title": title,
        "notes": str(data.get("notes") or "").strip()[:1000],
        "attested_at": _iso(at),
        # Raw network identifiers are deliberately not placed in resident-facing
        # evidence artifacts. Request IDs remain available in operational logs.
        "network_context_recorded": bool(remote_addr or user_agent),
    }
    if account and account.get("actor_id"):
        # The staff account that was signed in when the custodian attested.
        attestation["signed_in_account"] = {"id": account["actor_id"], "email": account.get("actor_email") or ""}
    manifest = build_manifest(insp, generated_at=at, attestation=attestation)
    verification = integrity_summary(manifest)
    if verification["status"] != "verified":
        failed = ", ".join(str(x.get("name")) for x in verification["failures"][:5]) or "source files"
        raise ValueError(f"Evidence integrity check failed: {failed}")
    digest = _digest(manifest)
    signature, algorithm, key_id = _sign(digest)
    artifact = {
        "schema": ARTIFACT_SCHEMA,
        "version": 0,
        "manifest": manifest,
        "integrity": {
            **verification,
            "manifest_sha256": digest,
            "signature": signature,
            "signature_algorithm": algorithm,
            "signing_key_id": key_id,
        },
    }
    version = _write_new_version(iid, artifact)
    store.append_event(str(insp.get("property_id") or ""), {
        "kind": "system", "direction": "internal", "actor": name, "role": "records_custodian",
        "text": f"Finalized evidence report version {version} ({digest[:12]}…)",
        "inspection_id": iid, "report_version": version, "manifest_sha256": digest,
    })
    return artifact


def list_versions(iid: str) -> list[int]:
    if not store.valid_id(iid, "i"):
        return []
    folder = _reports_dir(iid)
    if not folder.is_dir():
        return []
    out = []
    for path in folder.glob("v*.json"):
        match = re.fullmatch(r"v(\d{4})\.json", path.name)
        if match:
            out.append(int(match.group(1)))
    return sorted(out)


def get_artifact(iid: str, version: int | None = None) -> dict[str, Any] | None:
    versions = list_versions(iid)
    if not versions:
        return None
    wanted = version if version is not None else versions[-1]
    if wanted not in versions:
        return None
    value = store._read_json(_reports_dir(iid) / f"v{wanted:04d}.json")
    return value if isinstance(value, dict) else None


def public_status(insp: dict[str, Any], *, verify_files: bool = False) -> dict[str, Any]:
    artifact = get_artifact(str(insp.get("id") or ""))
    current_integrity = (integrity_summary(build_manifest(insp, cached=True)) if verify_files
                         else {"status": "not_checked"})
    if not artifact:
        return {
            "state": "draft",
            "version": None,
            "current_revision": int(insp.get("record_revision") or 1),
            "integrity": current_integrity,
            "signing": "not_finalized",
        }
    frozen_record = (artifact.get("manifest") or {}).get("record") or {}
    frozen_revision = int(frozen_record.get("record_revision") or 1)
    current_revision = int(insp.get("record_revision") or 1)
    frozen_content = str(frozen_record.get("content_sha256") or "")
    if frozen_content:
        unchanged = hmac.compare_digest(frozen_content, content_fingerprint(insp))
    else:  # artifacts written before content fingerprints existed
        unchanged = frozen_revision == current_revision
    integ = artifact.get("integrity") or {}
    return {
        "state": "finalized" if unchanged else "newer_draft",
        "version": artifact.get("version"),
        "finalized_at": ((artifact.get("manifest") or {}).get("attestation") or {}).get("attested_at"),
        "custodian_name": ((artifact.get("manifest") or {}).get("attestation") or {}).get("custodian_name"),
        "manifest_sha256": integ.get("manifest_sha256"),
        "signature_algorithm": integ.get("signature_algorithm"),
        "frozen_revision": frozen_revision,
        "current_revision": current_revision,
        "integrity": current_integrity,
        "signing": "signed" if integ.get("signature") else "unsigned",
        "responses_after_finalization": len(responses_after_finalization(artifact, insp)),
    }


def responses_after_finalization(artifact: dict[str, Any], insp: dict[str, Any]) -> dict[str, Any]:
    """Resident responses that are new or changed since the frozen manifest.

    They are shown as a clearly separated addendum so a resident's dispute is
    never missing from the document they download, without altering the
    signed manifest.
    """
    frozen = (artifact.get("manifest") or {}).get("resident_responses") or {}
    out = {}
    for fid, response in (insp.get("responses") or {}).items():
        if not isinstance(response, dict):
            continue
        before = frozen.get(fid)
        if not isinstance(before, dict) or before.get("at") != response.get("at") or before.get("response") != response.get("response"):
            out[fid] = _safe_copy({k: v for k, v in response.items() if k != "history"})
    return out


def verify_artifact(artifact: dict[str, Any]) -> dict[str, Any]:
    manifest = artifact.get("manifest") or {}
    stored = str((artifact.get("integrity") or {}).get("manifest_sha256") or "")
    actual = _digest(manifest)
    integ = artifact.get("integrity") or {}
    signature = str(integ.get("signature") or "")
    wanted_key = str(integ.get("signing_key_id") or "")
    signature_ok: bool | None = None
    key_available = False
    if signature:
        signature_ok = False
        for key in _signing_keys():
            if wanted_key and _key_id(key) != wanted_key:
                continue
            key_available = True
            expected = hmac.new(key, actual.encode("ascii"), hashlib.sha256).hexdigest()
            if hmac.compare_digest(signature, expected):
                signature_ok = True
                break
    return {
        "manifest_matches": bool(stored) and hmac.compare_digest(stored, actual),
        "signature_valid": signature_ok,
        "signature_algorithm": "hmac-sha256" if signature else "unsigned",
        "signing_key_id": wanted_key,
        "signing_key_available": key_available if signature else None,
        "manifest_sha256": actual,
    }
