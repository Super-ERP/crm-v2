#!/usr/bin/env bash
# Replace staging's data with a fresh copy of production, then redeploy staging
# with the standard deploy.sh. Run on Internal-Ops-DB as internalops.
# See docs/operations/crm-environments.md ("Refresh staging").
#
#   refresh-from-production.sh [staging-dir] [production-dir]
#
# Production is only read (pg_dump and a read-only mount of its uploads).
# Staging keeps its own licence (deployment_control_state); every sign-in is cleared.
set -euo pipefail
umask 077
STAGING=${1:-$HOME/crm-staging-app}
PROD=${2:-$HOME/quandatics-client}

val() { grep -m1 "^$2=" "$1/.env" | cut -d= -f2-; }
S_PROJECT=$(val "$STAGING" COMPOSE_PROJECT_NAME)
P_PROJECT=$(val "$PROD" COMPOSE_PROJECT_NAME)
DB=$(val "$STAGING" DB_NAME)
P_DB=$(val "$PROD" DB_NAME)
PG_IMAGE=$(val "$STAGING" POSTGRES_IMAGE)
[ "$(val "$STAGING" DEPLOYMENT_ENV)" = staging ] || { echo "refusing: $STAGING is not DEPLOYMENT_ENV=staging"; exit 1; }
[ -n "$S_PROJECT" ] && [ "$S_PROJECT" != "$P_PROJECT" ] || { echo "refusing: staging and production share a Compose project"; exit 1; }

S_DB="$S_PROJECT-db-1"
psql_s() { docker exec -i "$S_DB" psql -v ON_ERROR_STOP=1 -U postgres "$@"; }
health() { curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/api/health" || true; }
echo "production health before: $(health "$(val "$PROD" GATEWAY_HOST_PORT)")"

TS=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$STAGING/seed"
DUMP="$STAGING/seed/prod-$TS.dump"
docker exec "$P_PROJECT-db-1" pg_dump -U postgres -Fc "$P_DB" > "$DUMP"
echo "production copy: $(du -h --apparent-size "$DUMP" | cut -f1)"

# Keep staging's own licence across the refresh
LICENCE="$STAGING/seed/licence-$TS.sql"
psql_s -d "$DB" -Atc "select 1 from pg_tables where tablename = 'deployment_control_state'" | grep -q 1 &&
  docker exec "$S_DB" pg_dump -U postgres -a --disable-triggers -t public.deployment_control_state "$DB" > "$LICENCE" ||
  : > "$LICENCE"

docker compose -p "$S_PROJECT" --env-file "$STAGING/.env" -f "$STAGING/compose.yaml" stop web gateway agent backup 2>/dev/null || true
psql_s -d postgres -c "drop database if exists \"$DB\" with (force)" -c "create database \"$DB\""
docker exec -i "$S_DB" pg_restore -U postgres -d "$DB" --exit-on-error < "$DUMP"
psql_s -d "$DB" <<'SQL'
-- production's licence is bound to production; staging's own is put back below
delete from deployment_control_state;
-- nobody stays signed in from production
delete from session;
SQL
psql_s -d "$DB" < "$LICENCE"

# Uploaded files (quotation attachments, logos)
docker run --rm --entrypoint sh -v "${P_PROJECT}_appfiles:/from:ro" -v "${S_PROJECT}_appfiles:/to" "$PG_IMAGE" \
  -c 'find /to -mindepth 1 -delete && cp -a /from/. /to/'

# Keep the two newest copies
ls -1t "$STAGING"/seed/prod-*.dump | tail -n +3 | xargs -r rm -f
ls -1t "$STAGING"/seed/licence-*.sql | tail -n +3 | xargs -r rm -f

# Same deploy path as production; backup evidence is skipped because staging data is a copy
cd "$STAGING"
SKIP_BACKUP_PREFLIGHT=true ./deploy.sh .env
echo "production health after: $(health "$(val "$PROD" GATEWAY_HOST_PORT)")"
