#!/usr/bin/env bash
# Apply db/migrations/*.sql in order (each once, in a transaction), then db/seed/*.sql (idempotent).
# Usage: DATABASE_URL=postgres://... db/migrate.sh [--no-seed | --templates]
#   --no-seed    leave the vocabulary alone
#   --templates  add what is new in the starter templates this graph uses, and seed nothing else
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${DATABASE_URL:?DATABASE_URL is required}"
psql_() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -X "$@"; }

psql_ -c "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())"

for f in "$here"/migrations/*.sql; do
  v="$(basename "$f" .sql)"
  if [ -z "$(psql_ -tA -c "select 1 from schema_migrations where version = '$v'")" ]; then
    echo "migrate: applying $v"
    psql_ -1 -f "$f" -c "insert into schema_migrations (version) values ('$v')"
  fi
done

case "${1:-}" in
  --no-seed) ;;
  --templates)
    for id in $(psql_ -tA -c 'select id from template order by at'); do
      echo "migrate: template $id"
      psql_ -1 -f "$here/templates/$id.sql"
    done
    ;;
  *)
    for f in "$here"/seed/*.sql; do
      echo "migrate: seeding $(basename "$f")"
      psql_ -1 -f "$f"
    done
    psql_ -c "insert into template (id) values ('people') on conflict do nothing"
    ;;
esac
echo "migrate: done"
