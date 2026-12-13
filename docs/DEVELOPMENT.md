# Portable synthetic development

The app is in `staging/notice-calendar-desk/`. Use Node 24, `npm ci` from its lockfile, PostgreSQL 18 server/client binaries, Bash, and Chromium installed for the pinned `playwright-core`. No Docker, model service, Homebrew, global npm package or external QA directory is required. PostgreSQL 18 is the host-qualified version; the Linux CI workflow is authored but has not yet run remotely.

## Linux setup (Ubuntu 24.04 example)

Install Node 24 through an approved runtime manager or system package. Install PostgreSQL 18 from the [official PostgreSQL Ubuntu repository](https://www.postgresql.org/download/linux/ubuntu/), following its current signed-key instructions, then put `/usr/lib/postgresql/18/bin` on `PATH`. Install `lsof` for the existing release-check cleanup path. Do not use a shared PostgreSQL data directory.

```bash
cd staging/notice-calendar-desk
npm ci
node node_modules/playwright-core/cli.js install chromium
export PATH="/usr/lib/postgresql/18/bin:$PATH"
export DPS_TESTDB_ROOT="$(mktemp -d)"
export DPS_TESTDB_DIR="$DPS_TESTDB_ROOT/data"
export DPS_TESTDB_PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
export PGHOST=127.0.0.1 PGPORT="$DPS_TESTDB_PORT" PGDATABASE=dps_f2a_qa DPS_OPS_TEST_DATABASE=dps_f2a_qa
bash scripts/testdb.sh reset
```

The cluster binds only to loopback. Verify the directory and port belong to this test before any reset/down. `scripts/testdb.sh` creates the `*_qa` database, applies migrations 001–008 and 010 in filename order, and loads only synthetic fixtures. The example uses an absent `data` child because `initdb` creates it. Never point these commands at a shared or production database.

## Checks

```bash
npm test                           # lightweight; DB tests may skip without a test DB
npm run test:db                    # with the environment above; serial DB-backed Node tests
npm run test:sql                   # resets the owned DB for SQL and concurrency suites
bash scripts/testdb.sh reset
psql -X -q -v ON_ERROR_STOP=1 -f tests/att-x.sql
bash scripts/testdb.sh reset
bash tests/att-x_concurrency.sh
bash scripts/testdb.sh reset
bash tests/att-schedule-fix_concurrency.sh
npm run build                      # Webpack, never Turbopack for release evidence
node scripts/release-check.mjs --skip-build
node scripts/att-browser-check.mjs
node scripts/admin-browser-check.mjs
```

Run browser scripts one at a time. Each creates its own fresh disposable database, loopback server, random fictional password and Chromium instance, then cleans them up. They use the production Webpack bundle and restricted synthetic adapter. For a manual production-bundle rehearsal, see the next section.

## Local manual rehearsal and cleanup

Copy `staging/notice-calendar-desk/.env.example` only as a guide; leave its values blank in Git. Production Supabase variables are optional for a separately authorized environment and are **not** needed for local synthetic tests. The optional `DPS_AI_URL`/`DPS_AI_MODEL` gateway is not used for this demonstration. Keep a temporary fictional `DPS_OPS_TEST_PASSWORD` only in the local process environment, generated with `node -e 'process.stdout.write(require("crypto").randomBytes(18).toString("base64url"))'`. Do not echo it or store it in a log.

Manual production-bundle testing additionally requires `DPS_OPS_TEST_ADAPTER=1` and `DPS_OPS_TEST_ADAPTER_ALLOW_PRODUCTION_BUILD=loopback-synthetic-acceptance`, plus `DPS_OPS_TEST_DATABASE=dps_f2a_qa`. Serve with `npm run start -- -H 127.0.0.1 -p <free-port>` only on the local machine. The adapter rejects hosted requests, forwarded headers, non-loopback peers and non-synthetic database names; never expose it through a tunnel or public host. Use only fictional `@example.test` accounts and sign out between roles.

When finished, stop the owned Next.js server, verify its port is closed, then run `bash scripts/testdb.sh down` with the **same** `DPS_TESTDB_DIR` and `DPS_TESTDB_PORT`. Verify the listener and directory are gone; remove only the owned temporary parent. Do not delete a dependency target if a local worktree uses a symlink. No real-data migration or deployment is part of this procedure.

## CI status

`.github/workflows/synthetic-ci.yml` proposes read-only PR/manual checks. It installs PostgreSQL 18 on a disposable runner, runs the retained serial suites, builds once and runs the Operations, attendance and administration browser scripts serially. The excluded visitor suite no longer applies. Hosted Linux CI has not executed. Treat local Mac evidence and remote Linux CI as separate results.
