#!/usr/bin/env bash
# Runs the migration on a throwaway local Postgres database and tests every role.
# Usage: PGHOST=/tmp/pg PGUSER=postgres tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
P="psql -q -v ON_ERROR_STOP=1"
$P -c "drop database if exists mg_test" -c "create database mg_test"
$P -d mg_test -f tests/supabase_stub.sql
for f in supabase/migrations/*.sql; do $P -d mg_test -f "$f"; done
$P -d mg_test -f tests/test_permissions.sql -o /dev/null
$P -d mg_test -c "select n, case when ok then 'PASS' else 'FAIL' end result, name, detail from t.results where not ok" \
              -c "select count(*) filter (where ok) passed, count(*) filter (where not ok) failed from t.results"
