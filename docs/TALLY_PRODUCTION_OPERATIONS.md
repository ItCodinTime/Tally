# Tally production operations

This runbook covers the current single-node, file-backed deployment. Public multi-tenant deployment still requires the PostgreSQL, object-storage, durable-queue, and organization-authentication boundary described in the repository README.

## Required production controls

Set all of the following through a secret manager or deployment environment:

- `MECHUS_API_KEY`, `MECHUS_CORS_ORIGINS`, and `MECHUS_PUBLIC_BASE_URL`
- `MECHUS_REPORT_SIGNING_KEY` with at least 32 random bytes. When rotating, move the old key into `MECHUS_REPORT_SIGNING_PREVIOUS_KEYS` (comma separated) so earlier report versions still verify; each artifact records a `signing_key_id`
- `MECHUS_DISPUTE_VERIFICATION_KEY` with at least 32 random bytes, plus `MECHUS_CHERT_SIGNING_SECRET`, `MECHUS_CHERT_TENANT`, and `MECHUS_CHERT_WEBHOOK_SECRET`; strict readiness checks all four. The report-signing key is accepted as a migration fallback for dispute codes, but a separate key is preferred.
- `MECHUS_REPORT_LINK_TTL_DAYS` controls new and rotated resident links (90 days by default). Rotate or immediately revoke a link through `POST /api/estates/inspections/<id>/share` with `{"action":"rotate"}` or `{"action":"revoke"}`.
- `MECHUS_STRICT_READINESS=1`
- `MECHUS_METRICS_ENABLED=1` and `MECHUS_METRICS_TOKEN` (required: `/metrics` returns 503 without a token)
- Provider credentials for LiveKit, Chert, Twilio, the selected AI provider, and ElevenLabs
- A persistent, encrypted volume mounted at `MECHUS_ESTATES_DIR`

## Staff sign-in

Dashboard users sign in with their own email and password. Sign-in switches on as soon as one active staff account exists:

- Create the first admin with `python -m mechus.estates.auth create-admin --email you@example.com` (prompts for a password of 10+ characters), or set `MECHUS_ADMIN_EMAIL` and `MECHUS_ADMIN_PASSWORD` for the first start and remove them afterwards. Admins add, disable and reset staff from Settings.
- Accounts live in `MECHUS_ESTATES_DIR/auth/staff/` with scrypt password hashes. Sessions are server-side (`auth/sessions/`, stored as SHA-256 of the cookie value) and last 7 days, or 24 hours without use. Disabling an account or changing its password ends its sessions immediately.
- The `tally_session` cookie is HttpOnly and SameSite=Lax, and Secure over HTTPS. When `MECHUS_CORS_ORIGINS` is set (a dashboard on another origin) it is SameSite=None; Secure.
- Cookie-authenticated writes must send `X-Tally-Request: 1` (the dashboard does); cross-site forms cannot, which blocks CSRF.
- Five wrong passwords for one email (or twenty from one address) within 15 minutes block further attempts for the rest of the window.
- `MECHUS_API_KEY` keeps working for workers, scripts and the internal walkthrough join. Keep it set in production.
- Finding reviews record `reviewed_by`, and finalized reports record the signed-in account next to the custodian's attestation.

Terminate TLS at the ingress and forward requests to Gunicorn. Set `MECHUS_TRUST_PROXY=1` only when the application is exclusively behind a trusted proxy that replaces `X-Forwarded-For`.

## Health and monitoring

- `GET /health` is process liveness.
- `GET /ready` checks writable evidence storage, minimum free disk, and—under strict readiness—the security/report configuration.
- `GET /metrics` emits Prometheus text only when enabled. Use `Authorization: Bearer <MECHUS_METRICS_TOKEN>`; `/metrics` is exempt from `MECHUS_API_KEY` so a scraper needs only this one credential.
- Every response carries `X-Request-ID`. Supply the same header from the ingress to correlate application and provider logs.

Recommended alerts:

- readiness failing for two consecutive minutes
- any sustained 5xx rate above 1%
- public-route 429 rate spikes
- free disk below the configured threshold or 20%, whichever is higher
- any failed outbox item older than five minutes
- backup missing for 26 hours or a backup verification failure
- report finalization integrity failure

Do not log report bearer tokens, source media, transcripts, API keys, phone numbers, or resident response bodies.

## Backups and restore tests

The current store is file-backed, so use a volume snapshot for the strongest consistency. Otherwise pause report writes before running:

```bash
python scripts/backup_estates.py create \
  --source /var/lib/tally/estates \
  --destination /var/backups/tally \
  --retention 30
```

The command creates a compressed archive, an external SHA-256 checksum, and a per-file manifest, then immediately verifies both layers. Copy backups to a separate encrypted account or region.

Perform a monthly restore rehearsal into an empty staging directory:

1. Run `python scripts/backup_estates.py verify <archive.tar.gz>`.
2. Extract only into a newly created staging directory.
3. Start staging with `MECHUS_ESTATES_DIR` pointing to that directory.
4. Open at least one finalized report, verify its manifest, download its evidence package, and compare source-file hashes.
5. Record the restore time, operator, archive identifier, and result.

Never restore over the live directory. Stop writes, preserve the live directory as a rollback copy, restore to a new directory, verify it, and then switch the deployment mount.

## Evidence-report operations

Before finalizing a report, the property manager must review every finding. Finalization performs a fresh hash check, records the reviewer attestation, and freezes a versioned JSON manifest. Later edits do not overwrite that version; the interface marks the report as a newer draft until another version is finalized.

The evidence package contains:

- the frozen manifest and its verification result
- a human-readable PDF
- original uploaded media from the report and its baseline
- marked evidence images
- file and manifest SHA-256 identifiers

The signing control is an HMAC integrity seal operated by Tally. It is not a notarization, qualified electronic signature, or guarantee of admissibility. For a contested matter, preserve the package, original deployment logs, applicable retention policy, and a witness who can explain the capture and storage process. Obtain jurisdiction-specific legal review before relying on the report for deposit withholding, litigation, or regulatory submission.

## Incident response

For suspected evidence tampering or unauthorized access:

1. Stop report finalization and preserve the affected volume read-only.
2. Preserve ingress, application, provider, and storage audit logs with their hashes.
3. Rotate exposed API, metrics, provider, and report-signing secrets; do not delete the old signing key record.
4. Identify affected report IDs and versions; do not silently regenerate them.
5. Notify the incident owner and follow applicable contractual and legal notification timelines.
6. Restore into a separate environment and verify manifests before returning service.

Document the timeline, decisions, evidence preserved, notifications, and corrective actions.

## Public rate limits

Public share-link routes are limited per client IP **and** share token, so residents behind one campus NAT or proxy do not share a single window. A per-IP ceiling stops token cycling. All windows are per minute and per process (each worker counts separately).

| Variable | Default | Applies to |
| --- | --- | --- |
| `MECHUS_PUBLIC_REPORT_RPM` | 120 | report JSON per IP + token |
| `MECHUS_PUBLIC_ASSET_RPM` | 600 | report images/audio per IP + token |
| `MECHUS_PUBLIC_DOWNLOAD_RPM` | 20 | PDF and manifest generation per IP + token |
| `MECHUS_PUBLIC_WRITE_RPM` | 10 | resident responses per IP + token |
| `MECHUS_PUBLIC_WRITE_IP_RPM` | 60 | resident responses per IP, all tokens |
| `MECHUS_PUBLIC_IP_RPM` | 3000 | every public route per IP |
| `MECHUS_CHERT_WEBHOOK_RPM` | 300 | signed Chert webhook deliveries per IP |

Behind a reverse proxy set `MECHUS_TRUST_PROXY=1` (and make sure the proxy overwrites `X-Forwarded-For`), otherwise every visitor appears to come from the proxy address.

## Evidence record behaviour

- "Changed after finalization" is driven by a fingerprint of the attested content (findings, review decisions, totals, summary, rooms, source media). Resident responses and translated audio do not invalidate a finalized version.
- Resident responses received after finalization appear in the PDF as a separate, clearly labelled addendum and as `responses-after-finalization.json` in the evidence package. They are not part of the signed manifest.
- The public report page reuses file hashes while size and modification time are unchanged. Finalization and the evidence package always re-read every byte; `verification.json` includes `files_at_packaging`.
- Deleting an inspection (or its property) deletes its finalized report versions too.
