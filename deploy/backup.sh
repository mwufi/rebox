#!/usr/bin/env bash
# Runs in the `backup` service (deploy/compose.yml), as the database owner.
#   backup.sh schedule        one backup a day at BACKUP_AT, keeping the newest BACKUP_KEEP
#   backup.sh now [label]     one backup now; prints the file name
#   backup.sh restore         load /restore.tar into this server
#   backup.sh settings        print the rebox.env in /restore.tar
#
# A backup is one tar: manifest, db.dump (facts, accounts, personal lists, settings and the
# server's identity key), rebox.env (its secrets) and raw/ (what the bots fetched).
# With BACKUP_KEY in rebox.env all but the manifest is encrypted: db.dump.gpg, rebox.env.gpg
# and raw.tar.gpg. Restoring takes the key from the environment, else from rebox.env.
set -euo pipefail
umask 077
out=/backups
export PGOPTIONS="-c client_min_messages=warning"
log() { echo "backup: $*" >&2; }
sql() { psql -X -q -A -t -v ON_ERROR_STOP=1 "$@"; }

key="${BACKUP_KEY:-$(sed -n 's/^BACKUP_KEY=//p' /deploy/rebox.env 2>/dev/null | tail -n 1)}"
# GnuPG checks what it decrypts, so a changed or cut file is refused and not restored in part.
crypt() { # --symmetric|--decrypt, from stdin to stdout
  mkdir -p /tmp/gnupg
  gpg --homedir /tmp/gnupg --batch --quiet --no-tty --pinentry-mode loopback --passphrase-fd 3 \
    --cipher-algo AES256 --compress-algo none "$1" 3<<<"$key"
}
encrypted() { tar -xOf /restore.tar manifest | grep -qx encrypted=yes; }
part() { # NAME: one file of /restore.tar, decrypted when it has to be
  if encrypted; then tar -xOf /restore.tar "$1.gpg" | crypt --decrypt; else tar -xOf /restore.tar "$1"; fi
}

counts_sql="select 'entries=' || (select count(*) from entity) || E'\nfacts=' || (select count(*) from claim)
  || E'\naccounts=' || (select count(*) from account) || E'\nserver_id=' || coalesce((select id from server_identity), '')"

# Tells the server how the backup went, so it can show it and raise an alert.
record() { # ok|failed file bytes error
  sql -v ok="$1" -v file="$2" -v bytes="${3:-0}" -v error="${4:-}" >/dev/null <<'SQL' || log "could not record this run in the database"
select to_regclass('public.backup_run') is not null as ready \gset
\if :ready
insert into backup_run (ok, file, bytes, error)
values (:'ok' = 'ok', nullif(:'file', ''), :'bytes', nullif(:'error', ''));
\endif
SQL
}

make() { # file
  local file="$1" snapshot rc=0
  work="$(mktemp -d "$out/.partial.XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  # One snapshot for the dump and the counts, so a restore can check them against each other.
  coproc HOLD { psql -X -q -A -t -v ON_ERROR_STOP=1; }
  local pid=$HOLD_PID
  echo "begin isolation level repeatable read read only; select pg_export_snapshot();" >&"${HOLD[1]}"
  read -r -t 60 snapshot <&"${HOLD[0]}" || { echo "the database did not answer" >&2; return 1; }
  pg_dump -Fc --snapshot="$snapshot" -f "$work/db.dump" || return 1
  pg_restore --list "$work/db.dump" >/dev/null || return 1
  {
    echo "format=1"
    echo "created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "version=$REBOX_VERSION"
    [ -z "$key" ] || echo "encrypted=yes"
    sql -c "begin isolation level repeatable read read only" -c "set transaction snapshot '$snapshot'" -c "$counts_sql" -c commit
    echo "migrations=$(sql -c "select string_agg(version, ' ' order by version) from schema_migrations")"
  } >"$work/manifest" || return 1
  echo '\q' >&"${HOLD[1]}"
  wait "$pid" || true
  # tar exits 1 when a bot writes a raw record meanwhile; the archive is still good.
  if [ -n "$key" ]; then
    crypt --symmetric </deploy/rebox.env >"$work/rebox.env.gpg" || return 1
    crypt --symmetric <"$work/db.dump" >"$work/db.dump.gpg" || return 1
    rm "$work/db.dump"
    { tar -cf - -C / raw || [ $? -eq 1 ]; } | crypt --symmetric >"$work/raw.tar.gpg" || return 1
    tar -cf "$work/out.tar" -C "$work" manifest rebox.env.gpg db.dump.gpg raw.tar.gpg || return 1
  else
    cp /deploy/rebox.env "$work/rebox.env"
    tar -cf "$work/out.tar" -C "$work" manifest rebox.env db.dump -C / raw || rc=$?
    [ "$rc" -le 1 ] || return 1
  fi
  tar -tf "$work/out.tar" >/dev/null || return 1
  chown --reference="$out" "$work/out.tar"
  mv "$work/out.tar" "$out/$file"
}

backup() { # label
  local file error
  file="rebox-$(date -u +%Y%m%d-%H%M%S)-$1.tar"
  if (make "$file") 2>/tmp/error; then
    record ok "$file" "$(stat -c %s "$out/$file")"
    log "wrote $file ($(du -h "$out/$file" | cut -f1))"
    echo "$file"
  else
    error="$(tail -c 500 /tmp/error)"
    log "FAILED: $error"
    record failed "" 0 "$error"
    return 1
  fi
}

prune() { # pattern keep
  find "$out" -maxdepth 1 -name "$1" | sort -r | tail -n "+$(($2 + 1))" | while read -r old; do
    rm -f "$old"
    log "removed $(basename "$old")"
  done
}

schedule() {
  trap 'exit 0' TERM INT
  log "daily at $BACKUP_AT UTC, keeping $BACKUP_KEEP"
  while true; do
    if [[ "$(date -u +%H:%M)" > "$BACKUP_AT" || "$(date -u +%H:%M)" == "$BACKUP_AT" ]] \
      && ! compgen -G "$out/rebox-$(date -u +%Y%m%d)-*-daily.tar" >/dev/null; then
      if backup daily >/dev/null; then
        prune 'rebox-*-daily.tar' "$BACKUP_KEEP"
        prune 'rebox-*-before-*.tar' 5
      else
        sleep 3600 & wait $!
      fi
    fi
    sleep 60 & wait $!
  done
}

restore() {
  local want got
  want="$(tar -xOf /restore.tar manifest | grep -E '^(entries|facts|accounts|server_id)=')"
  sql -d postgres -c "drop database if exists rebox_restore with (force)" -c "create database rebox_restore"
  # A dump names these roles but does not create them; migrate then sets their passwords.
  sql -d postgres <<'SQL'
do $$ declare r text; begin
  foreach r in array array['rebox_app', 'rebox_metrics'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin nosuperuser nobypassrls', r);
    end if;
  end loop;
end $$;
SQL
  log "loading the database"
  part db.dump | pg_restore --exit-on-error --no-owner -d rebox_restore
  got="$(sql -d rebox_restore -c "$counts_sql")"
  if [ "$want" != "$got" ]; then
    log "the restored copy does not match the backup; this server was not changed"
    diff <(echo "$want") <(echo "$got") >&2 || true
    return 1
  fi
  sql -d rebox_restore -c "analyze"
  if encrypted; then part raw.tar | tar -t >/dev/null; fi
  # Only now does the copy take the place of the old database.
  sql -d postgres -c "drop database if exists rebox with (force)" -c "alter database rebox_restore rename to rebox"
  find /raw -mindepth 1 -delete
  if encrypted; then part raw.tar | tar -x -C / raw; else tar -xf /restore.tar -C / raw; fi
  echo "$got"
}

case "${1:-}" in
  schedule) schedule ;;
  now) backup "${2:-manual}" ;;
  restore) restore ;;
  settings) part rebox.env ;;
  *) echo "usage: backup.sh schedule | now [label] | restore | settings" >&2; exit 2 ;;
esac
