#!/usr/bin/env bash
# Applies the pending migrations to a copy of prod and compares everyone's access before and after.
# Prints counts, table names and SQLSTATEs only: the logs are public. See cutover-rehearsal.yml.
set -euo pipefail
C=supabase_db_t3ckgroup-erp-local
LOCAL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
T="$RUNNER_TEMP"
step() { echo; echo "== $* ($(date +%H:%M:%S))"; }
db() { docker exec -i "$C" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q "$@"; }
one() { docker exec -i "$C" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -At -c "$1" 2>/dev/null; }
codes() { grep -oE "SQLSTATE [0-9A-Z]{5}|ERROR: +[0-9A-Z]{5}:|At statement: [0-9]+|[0-9]{14}_[a-z0-9_]+\.sql" "$1" | tail -4 || true; }

step "copy prod (read only)"
docker exec "$C" pg_dump "$PROD_DB_URL" -n public -n supabase_migrations -n archive_quota --no-owner --no-privileges --format=plain -f /tmp/prod.sql > "$T/dump.log" 2>&1 || { echo "dump failed"; exit 1; }
db -c "drop schema if exists public cascade; drop schema if exists supabase_migrations cascade; drop schema if exists archive_quota cascade;" > "$T/drop.log" 2>&1
db -c "create extension if not exists btree_gist with schema extensions;" > /dev/null 2>&1
db -v VERBOSITY=sqlstate -f /tmp/prod.sql > "$T/restore.log" 2>&1 || { echo "restore failed"; codes "$T/restore.log"; exit 1; }
db > /dev/null 2>&1 <<'SQL'
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;
SQL
echo "active people: $(one "select count(*) from public.employees where is_deleted is not true"), migrations on record: $(one "select count(*) from supabase_migrations.schema_migrations")"

step "everyone's access, before"
env -u PROD_DB_URL -u STAGING_DB_URL node scripts/access-check.mjs run local --url "$LOCAL" --connections 4 --out "$T/before.json" > "$T/before.log" 2>&1 || { echo "the before run failed"; exit 1; }
grep -E "^[0-9]+ (active people|tables with)" "$T/before.log"

step "commission, before"
{ echo "select set_config('reh.run','before',false);"; cat scripts/rehearse-commission.sql; } | db > "$T/com1.log" 2>&1 || { echo "commission before failed"; codes "$T/com1.log"; }

step "apply the pending migrations"
cp "$T"/pending/*.sql supabase/migrations/
S=$SECONDS
supabase db push --db-url "$LOCAL" --yes > "$T/push.log" 2>&1 || { echo "PUSH FAILED"; codes "$T/push.log"; exit 1; }
echo "applied in $((SECONDS - S)) s; on record now: $(one "select count(*) from supabase_migrations.schema_migrations")"

step "commission, after"
{ echo "select set_config('reh.run','after',false);"; cat scripts/rehearse-commission.sql; } | db > "$T/com2.log" 2>&1 || { echo "commission after failed"; codes "$T/com2.log"; }
db -At < scripts/rehearse-commission-compare.sql 2> "$T/com3.log" || { echo "commission compare failed"; codes "$T/com3.log"; }

step "everyone's access, after"
env -u PROD_DB_URL -u STAGING_DB_URL node scripts/access-check.mjs run local --url "$LOCAL" --connections 4 --out "$T/after.json" > "$T/after.log" 2>&1 || { echo "the after run failed"; exit 1; }
grep -E "^[0-9]+ (active people|tables with)" "$T/after.log"
echo "groups: $(one "select count(*) from public.access_groups"), memberships: $(one "select count(*) from public.access_group_members"), active people in a group: $(one "select count(distinct m.employee_id) from public.access_group_members m join public.employees e on e.id = m.employee_id where e.is_deleted is not true")"
node scripts/access-check.mjs compare "$T/before.json" "$T/after.json" --out "$T/compare.txt" > "$T/compare.log" 2>&1 || true
grep -E "^[0-9]+ differences\.|^  [a-z_. ]+[^@]*: [0-9]+ (person|people)$" "$T/compare.log" || echo "no summary written"

step "is the copy now the same as staging?"
PROD_DB_URL="$LOCAL" node scripts/function-diff.mjs > "$T/fn.log" 2>&1 || true
PROD_DB_URL="$LOCAL" node scripts/policy-diff.mjs > "$T/pol.log" 2>&1 || true
echo "functions that differ: $(grep -cE "^(differs|only on)" "$T/fn.log" || true)"
echo "access rules that differ: $(grep -cE "^(differs|only on)" "$T/pol.log" || true)"
grep -hoE "^(differs|only on [a-z]+): [A-Za-z_0-9.() ,]+" "$T/fn.log" "$T/pol.log" | head -30 || true
echo; echo "REHEARSAL FINISHED"
