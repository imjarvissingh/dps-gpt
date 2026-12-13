# Architecture

Next.js Pages Router serves a modular monolith. Public knowledge uses deterministic source-backed retrieval. Operations uses deterministic parsing, typed actions, confirmation and scoped PostgreSQL RPCs. Attendance uses a pure policy engine, effective-dated schedules, version locks and monthly finalization. Core administration uses explicit grants and append-only audit/history.

The flow is UI → same-origin API route → shared session and schema validation → server-derived actor and scope → `SECURITY DEFINER` RPC → synthetic PostgreSQL. Navigation is a hint; each route and RPC enforces its own authorization. The test adapter accepts only a disposable `_qa`/`_test` database and loopback requests, with a separate production-build acknowledgement. CSP stays strict.

The sanitized migration sequence is 001–008 and 010. Migration 006 was changed for this clean export to remove the visitor schema and functions; it must never be applied over an existing database carrying the source lineage. Use a fresh disposable database. The original migrations remain intact in the preserved local source history.
