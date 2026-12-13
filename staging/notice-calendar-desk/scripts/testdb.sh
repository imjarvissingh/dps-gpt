#!/bin/bash
# Disposable synthetic PostgreSQL cluster. Never point this at a shared or real database.
#   scripts/testdb.sh up|reset|down
# Env: DPS_TESTDB_DIR (default $TMPDIR/dps-testdb), DPS_TESTDB_PORT (default 55471)
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="${DPS_TESTDB_DIR:-${TMPDIR:-/tmp}/dps-testdb}"
PORT="${DPS_TESTDB_PORT:-55471}"
DB=dps_f2a_qa
q() { psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" "$@"; }

up() {
  if [ ! -d "$DIR" ]; then initdb -D "$DIR" --auth=trust --locale=C --encoding=UTF8 >/dev/null; fi
  if ! pg_ctl -D "$DIR" status >/dev/null 2>&1; then
    pg_ctl -D "$DIR" -l "$DIR/server.log" -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -w start >/dev/null
  fi
}
reset() {
  up
  q -d postgres -c "drop database if exists $DB (force)" -c "create database $DB"
  q -d postgres -c "do \$\$ begin
    if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    -- Supabase has a postgres superuser; tests/idempotency.sql switches to it.
    if not exists (select 1 from pg_roles where rolname='postgres') then create role postgres superuser nologin; end if;
  end \$\$"
  q -d $DB -f tests/bootstrap.sql
  for f in migrations/*.sql; do q -d $DB -f "$f" >/dev/null; done
  if [ -f scripts/seed_synthetic.sql ]; then q -d $DB -f scripts/seed_synthetic.sql >/dev/null; fi
  if [ -f scripts/seed_synthetic_f6.sql ]; then q -d $DB -f scripts/seed_synthetic_f6.sql >/dev/null; fi
  echo "ready: PGHOST=127.0.0.1 PGPORT=$PORT PGDATABASE=$DB"
}
case "${1:-reset}" in
  up) up ;;
  reset) reset ;;
  down) pg_ctl -D "$DIR" -m fast stop >/dev/null 2>&1 || true; rm -rf "$DIR" ;;
  *) echo "usage: $0 up|reset|down" >&2; exit 2 ;;
esac
