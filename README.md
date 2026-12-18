# Tally — student housing inspections and turns

Tally guides residents through move-in and move-out walkthroughs, compares the
same occupancy over time, and gives student housing teams evidence to review
before assigning responsibility or creating turn work.

## Current architecture

Tally is a transitional Python/Flask application. The production-facing API and
the legacy Mechus meeting assistant still share one process.

- `mechus/api_server.py` is the Flask entry point.
- `mechus/estates/` contains units, residents, occupancies, uploaded inspection
  processing, reports, Chert messaging, and the durable outbound outbox.
- `mechus/inspection.py` runs live FaceTime inspection analysis. It can persist
  live frames in MongoDB, with a local-file fallback.
- `mechus/static/` contains the Tally landing page, dashboard, and public report.
- `mechus/chert_worker.py` and the FaceTime/LiveKit modules run guided calls.
  FaceTime remains the primary iPhone transport; Android and other browsers join
  the same agent through a private LiveKit guest link.

The estates store is currently file-backed under `MECHUS_ESTATES_DIR`. It is a
development and migration implementation, not the final horizontally scalable
system of record. MongoDB is currently used only by the live-frame inspection
store when `MONGODB_URI` is configured.

## Student housing domain

Schema version 2 introduces explicit residents and time-bound occupancies while
keeping legacy property/tenant records readable:

```text
Organization
  └── Property / community
       └── Unit
            ├── Resident
            └── Occupancy (term, space, bed, dates, status)
                 └── Inspection
                      └── Finding + evidence + human responsibility review
```

Move-in and move-out baselines are scoped to `occupancy_id`. A unit with multiple
current residents must identify the occupancy before creating either inspection.
Live FaceTime calls use the occupancy ID as their storage key and only compare
against the latest move-in walkthrough for that key.

The resident roster can also create a 30-minute, one-time browser walkthrough
link. The URL token is stored only as a SHA-256 digest and exchanged once for a
20-minute JWT restricted to one random LiveKit room. The API secret never reaches
the resident device. This is a controlled fallback for Android, an unverified
FaceTime recipient, or a failed iPhone call—not an authentication bypass.

Residents have an `auto`, `apple`, or `android` mobile-delivery preference. Apple
ID contacts and residents marked `apple` use FaceTime; Android and unknown phone
numbers use a Twilio SMS link because the browser walkthrough preserves camera,
microphone, voice, and evidence capture on either platform. Configure
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and either `TWILIO_FROM_NUMBER` or
`TWILIO_MESSAGING_SERVICE_SID` to enable text delivery.

AI findings begin with responsibility `undetermined`. Pre-existing damage and
normal wear begin as `not_chargeable`. Assigning an individual resident, shared
responsibility, or property responsibility is an explicit human review action.

## Data layout

The current file repository stores:

```text
properties/<property_id>.json
residents/<resident_id>.json
occupancies/<occupancy_id>.json
inspections/<inspection_id>.json
media/<inspection_id>/...
frames/<inspection_id>/...
evidence/<inspection_id>/...
timeline/<property_id>.jsonl
outbox/<outbox_id>.json
walkthrough_invites/<token_digest>.json
```

Original uploads are preserved. Derived frames and annotated evidence are stored
separately. Public reports use unguessable share tokens and omit phone numbers.

## Reliability already implemented

- Atomic JSON replacement for file-backed records
- HMAC verification and replay-window checks for Chert webhooks
- Persist-before-send outbox with idempotency keys and retry backoff
- Human review states for AI findings
- Move-in/move-out evidence pairing
- Safe asset path validation
- One-time, expiring iMessage verification for resident disputes
- Expiring, immediately revocable resident report links

## Next production boundary

The next architectural milestone is to replace the file repository and in-process
jobs with:

1. PostgreSQL for organizations, memberships, units, residents, occupancies,
   inspections, findings, tasks, and audit events.
2. Object storage plus signed uploads for original and derived media.
3. A durable queue for inspection processing and inbound webhooks.
4. Mandatory organization-scoped authentication and role-based authorization.

The repository interfaces and API resources should remain stable while that
migration happens.

## Running and testing

Install the base requirements and optional call dependencies as needed:

```bash
python -m pip install -r requirements.txt
python -m pip install -r requirements-chert.txt
python -m pytest -q   # runs tests/ only (see pytest.ini)
```

Build the Vercel static bundle with:

```bash
node scripts/build-vercel.mjs
```

Configuration examples live in `.env.example`. Never expose the Flask API to the
internet without `MECHUS_API_KEY`; replacing the shared key with user sessions and
organization-scoped authorization is part of the production milestone above.
