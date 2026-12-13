#!/bin/bash
# Runs every SQL suite against a disposable synthetic cluster (never a shared database).
#   DPS_TESTDB_DIR=/tmp/x DPS_TESTDB_PORT=55618 scripts/sql-tests.sh
# The rollback-only suites share one database; the two concurrency scripts commit rows and each get a fresh reset.
set -euo pipefail
cd "$(dirname "$0")/.."
export DPS_TESTDB_PORT="${DPS_TESTDB_PORT:-55471}"
export PGHOST=127.0.0.1 PGPORT="$DPS_TESTDB_PORT" PGDATABASE=dps_f2a_qa
run() { echo "== $1"; psql -X -q -At -v ON_ERROR_STOP=1 -f "tests/$1" | { grep -v '^$' || true; } | tail -3; }
bash scripts/testdb.sh reset >/dev/null
for f in database.sql lookup.sql idempotency.sql ops.sql att.sql tenant.sql conv.sql conv_retention.sql; do run "$f"; done
for f in ops_concurrency.sh idempotency_concurrency.sh att_concurrency.sh core_concurrency.sh conv_concurrency.sh; do
  bash scripts/testdb.sh reset >/dev/null; echo "== $f"; bash "tests/$f"
done
echo "ALL SQL SUITES PASSED"
