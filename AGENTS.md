# Agent instructions

Read `PROJECT-STATE.md`, `ARCHITECTURE.md`, and the assigned task before editing. The application root is `staging/notice-calendar-desk/`; setup and validation are in `docs/DEVELOPMENT.md`.

Use fictional fixtures only. Never access real school systems, records, credentials, or vendor portals. The current assistant is deterministic and model-free. Attendance and core administration have tenant boundaries; Operations and public knowledge remain single-context. No visitor or campus-entry workflow is included in this export.

Keep strict CSP, same-origin checks, session revocation, server-side authorization, version history, and schedule concurrency locks. Assign exclusive file ownership when collaborating. Add focused tests for nontrivial logic; run the relevant Node, SQL, build, and browser checks. Use a disposable loopback PostgreSQL cluster. Report actual results and any skipped checks.

This branch is a local F7-B2 publication candidate, not a deployment approval. No remote push, PR, merge, tag, release, cloud-agent dispatch, or repository-setting change is authorized by these instructions. Review the entire outgoing history before a separately approved remote action.
