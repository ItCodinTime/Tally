# Tally documentation

Tally runs guided move-in and move-out walkthroughs for student housing, matches
each move-out to that resident's move-in baseline, and gives staff evidence to
review before anything is charged or sent. Start with the repository
[README](../README.md).

## Product and data

- [PROPERTIES.md](PROPERTIES.md): units, residents, occupancies, inspections and reports
- [DATA_PRIVACY.md](DATA_PRIVACY.md): what is stored and for how long

## Running Tally

- [DEV_LOCAL_SETUP.md](DEV_LOCAL_SETUP.md): local development
- [DEMO_READINESS.md](DEMO_READINESS.md): preparing a live demo
- [TALLY_PRODUCTION_OPERATIONS.md](TALLY_PRODUCTION_OPERATIONS.md): production runbook (backups, outbox, secrets)
- [PRODUCTION.md](PRODUCTION.md) and [RUN_MECHUS_DOCKER.md](RUN_MECHUS_DOCKER.md): Docker deployment
- [VERCEL.md](VERCEL.md): hosting the dashboard on Vercel
- [VULTR.md](VULTR.md): Vultr servers

## Walkthrough calls

- [CHERT_FACETIME.md](CHERT_FACETIME.md): FaceTime calls through Chert
- [FACETIME_CAMERA_RUNBOOK.md](FACETIME_CAMERA_RUNBOOK.md) and
  [FACETIME_CAMERA_IMPLEMENTATION_PLAN.md](FACETIME_CAMERA_IMPLEMENTATION_PLAN.md): the call worker's camera

## Archive

[archive/mechus/](archive/mechus/) holds the documentation for the earlier Mechus
meeting assistant (Zoom, RTMS, meeting Q&A). That code is still in the repository
but is not part of Tally's interface.
