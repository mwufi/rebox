#!/usr/bin/env bash
# End-to-end test of a self-hosted server, with the real images and nothing mocked:
# install, first owner, backup, restore over live data and onto an empty machine, HTTPS,
# an upgrade that is interrupted or breaks and its rollback, and data saved by an older version.
# Needs Docker and Node. Everything it makes is named rebox-e2e-* and removed at the end.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
export REBOX_PROJECT

ok() { echo "ok   $*" | tee -a "$work/passed"; }
fail() { echo "FAIL $*" >&2; exit 1; }
same() { [ "$2" = "$3" ] || fail "$1: expected '$2', got '$3'"; ok "$1"; }
has() { case "$2" in *"$3"*) ok "$1" ;; *) fail "$1: no '$3' in: $2" ;; esac; }

cleanup() {
  local p
  for p in rebox-e2e-a rebox-e2e-b; do
    docker ps -aq --filter "label=com.docker.compose.project=$p" | xargs -r docker rm -f >/dev/null
    docker volume ls -q --filter "label=com.docker.compose.project=$p" | xargs -r docker volume rm >/dev/null
    docker network ls -q --filter "label=com.docker.compose.project=$p" | xargs -r docker network rm >/dev/null
  done
  docker image rm ghcr.io/mwufi/rebox-api:e2e-one ghcr.io/mwufi/rebox-api:e2e-two ghcr.io/mwufi/rebox-api:e2e-three >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

# Lays this checkout out the way install.sh does. $1 = home, $2 = version name
place() {
  mkdir -p "$1/versions/$2"
  (cd "$repo" && git ls-files -z --cached --others --exclude-standard | tar --null -T - -c) | tar -x -C "$1/versions/$2"
  echo "$2" >"$1/versions/$2/VERSION"
  [ -L "$1/current" ] || ln -s "versions/$2" "$1/current"
  [ -L "$1/rebox" ] || ln -s current/rebox "$1/rebox"
}

json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];console.log(v===undefined?"":typeof v==="object"?JSON.stringify(v):v)})' "$1"; }
call() { # METHOD PATH TOKEN [JSON] → body
  curl -sS -X "$1" "http://localhost:$port$2" ${3:+-H "authorization: Bearer $3"} ${4:+-H 'content-type: application/json' -d "$4"}
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
secret() { sed -n "s/^$1=//p" "$home/rebox.env"; }
name_of() { call GET "/v0/entities/$1" "${2:-}" | json name; }
card() { call GET /v0/server '' | json "$1"; }
container() { docker ps -q --filter "label=com.docker.compose.project=$REBOX_PROJECT" --filter "label=com.docker.compose.service=$1"; }

fact() { # id name
  call POST /internal/claims "$(secret INGEST_TOKEN)" "{\"layer\":\"public/manual\",\"worker\":\"$worker\",\"claims\":[{\"subject\":{\"mint\":{\"id\":\"$1\",\"kind\":\"person\"}},\"predicate\":\"name\",\"value\":\"$2\",\"source_ref\":\"e2e:$1\"}]}"
}

install() {
  echo "── install"
  place "$home" e2e-one
  local start up admin owner user
  start=$(date +%s)
  up="$("$home/rebox" up --name "Reading room" --port "$port")"
  echo "$up"
  ok "installed in $(($(date +%s) - start)) seconds"
  same "the name is on the card" "Reading room" "$(card name)"
  same "the version is on the card" e2e-one "$(card version)"
  has "rebox.env is private" "$(ls -l "$home/rebox.env")" "-rw------- "
  same "only the API has a published port, and only on this machine" "127.0.0.1:$port->3000/tcp" \
    "$(docker ps --filter "label=com.docker.compose.project=$REBOX_PROJECT" --format '{{.Ports}}' | grep -- '->')"
  same "no bots run" "" "$(container scheduler)$(container worker)"
  same "development tokens are refused" 401 "$(status -H 'authorization: Bearer dev-admin-token' "http://localhost:$port/v0/stats")"

  echo "── first owner"
  admin="$(secret ADMIN_TOKEN)"
  same "a new server waits for its owner" true "$(card setup)"
  has "up prints the setup link" "$up" "/setup#$(secret REBOX_SETUP_TOKEN)"
  local setup=(-X POST "http://localhost:$port/v0/setup" -H 'content-type: application/json' -d)
  has "a wrong setup token is refused" " 401 403 " " $(status "${setup[@]}" '{"token":"00000000000000000000000000000000","name":"Mallory"}') "
  has "the setup link makes the owner" " 200 201 " " $(status "${setup[@]}" "{\"token\":\"$(secret REBOX_SETUP_TOKEN)\",\"name\":\"Ada\"}") "
  same "the link works once" 409 "$(status "${setup[@]}" "{\"token\":\"$(secret REBOX_SETUP_TOKEN)\",\"name\":\"Mallory\"}")"
  owner="$(call GET /v0/admin/users "$admin" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log((v.users??v).find(u=>u.role==="owner").id)})')"
  has "sign-in-link lists the accounts" "$("$home/rebox" sign-in-link)" "$owner  owner  Ada"
  has "sign-in-link lets a locked-out owner back in" "$("$home/rebox" sign-in-link "$owner")" "  http://localhost:$port/"
  has "the security log says how the owner got in" "$("$home/rebox" security-log)" ",account.made,$owner,Ada,$owner,"
  has "setup-link has nothing more to give" "$("$home/rebox" setup-link)" "already has an owner"
  same "a new graph asks for a template" true "$(card needs_template)"
  if "$home/rebox" bots on hn >/dev/null 2>&1; then fail "bots started without a vocabulary"; else ok "bots wait for a template"; fi
  "$home/rebox" template people --sample
  has "the template is there" "$(call GET /v0/server "$admin" | json kinds)" '"company"'
  same "a firm's graph starts closed to strangers" 401 "$(status "http://localhost:$port/v0/entities/rbx:company:sample-quillwork")"
  same "the sample is there" Quillwork "$(name_of rbx:company:sample-quillwork "$admin")"
  has "the sample can go" "$("$home/rebox" template --remove-sample)" "Kept because somebody added to them: 0"
  same "and is gone" "" "$(name_of rbx:company:sample-quillwork "$admin")"
  call PATCH /v0/settings "$admin" '{"access":"public"}' >/dev/null
  same "its owner can open it" public "$(card access)"
  user="$(call POST /v0/admin/users "$admin" '{"id":"grace","name":"Grace"}')"
  token="$(printf '%s' "$user" | json token)"
  list="local:list:$(call GET /v0/server "$token" | json you.local_ids)shelf"
  worker="$(call POST /internal/workers "$(secret INGEST_TOKEN)" '{"name":"manual","kind":"connector","source":"manual","layers":["public/manual"]}' | json id)"
  has "a fact can be added" "$(fact rbx:person:e2e-austen "Jane Austen")" '"written":1'
  has "a personal list can be added" "$(call POST /v0/me/claims "$token" "{\"layer\":\"user/grace/lists\",\"claims\":[{\"subject\":{\"mint\":{\"id\":\"$list\",\"kind\":\"list\"}},\"predicate\":\"name\",\"value\":\"Shelf\",\"source_ref\":\"list\"}]}")" '"written":1'
  same "nobody else sees it" "" "$(name_of "$list")"
  same "its owner does" Shelf "$(name_of "$list" "$token")"
}

restore_over_live_data() {
  echo "── restore over live data"
  fact rbx:person:e2e-later "Added later" >/dev/null
  same "a later fact is there" "Added later" "$(name_of rbx:person:e2e-later)"
  if "$home/rebox" restore "$file" </dev/null >/dev/null 2>&1; then fail "restore did not ask first"; else ok "restore asks before it replaces data"; fi
  "$home/rebox" restore "$file" --yes
  same "the later fact is gone" "" "$(name_of rbx:person:e2e-later)"
  same "facts are back" "Jane Austen" "$(name_of rbx:person:e2e-austen)"
  same "the same sign-in works and its list is back" Shelf "$(name_of "$list" "$token")"
  head -c 20000 "$file" >"$work/cut.tar"
  if "$home/rebox" restore "$work/cut.tar" --yes >/dev/null 2>&1; then fail "a broken backup was accepted"; fi
  head -c "$(($(wc -c <"$sealed") - 20000))" "$sealed" >"$work/cut.tar"
  if "$home/rebox" restore "$work/cut.tar" --yes >/dev/null 2>&1; then fail "a broken encrypted backup was accepted"; fi
  same "a broken backup changes nothing" "Jane Austen" "$(name_of rbx:person:e2e-austen)"
}

upgrade_that_stops() {
  echo "── an upgrade whose backup fails, or that somebody interrupts"
  local out script="$home/versions/e2e-one/deploy/backup.sh" upgrade
  place "$home" e2e-two
  echo 'select no_such_function();' >"$home/versions/e2e-two/db/migrations/9999_broken.sql"
  mv "$script" "$work/backup.sh"
  echo 'echo "no space left" >&2; exit 1' >"$script"
  if out="$("$home/rebox" upgrade e2e-two 2>&1)"; then fail "an upgrade went on without its backup"; fi
  has "an upgrade says the server is offline" "$out" "The server is offline until the upgrade is done"
  has "without a backup it stops, and starts the server again" "$out" "the server is running again"
  same "which is still the old version" e2e-one "$(card version)"

  rm "$script"
  echo 'trap "exit 1" TERM INT; sleep 300 & wait' >"$script"
  set -m # a process group of its own, as in a terminal
  "$home/rebox" upgrade e2e-two >"$work/stopped" 2>&1 &
  upgrade=$!
  set +m
  for _ in $(seq 120); do
    if docker ps --format '{{.Names}}' | grep -q "^$REBOX_PROJECT-backup-run-"; then break; fi
    sleep 0.5
  done
  same "no change is accepted during the backup" 000 "$(status "http://localhost:$port/health")"
  kill -TERM -- "-$upgrade"
  if wait "$upgrade"; then fail "an interrupted upgrade reported success"; fi
  has "an interrupted upgrade starts the server again" "$(cat "$work/stopped")" "the server is running again"
  same "and the old version answers, with its data" Shelf "$(name_of "$list" "$token")"
  rm "$script"
  mv "$work/backup.sh" "$script"
}

upgrade_and_rollback() {
  echo "── an upgrade that breaks, and its rollback"
  local out
  if out="$("$home/rebox" upgrade e2e-two 2>&1)"; then fail "a broken upgrade reported success"; fi
  has "a broken upgrade says how to go back" "$out" './rebox rollback'
  if out="$("$home/rebox" upgrade e2e-two 2>&1)"; then fail "a broken upgrade reported success the second time"; fi
  has "the same upgrade can be tried again" "$out" "Trying again"
  "$home/rebox" rollback --yes
  same "rollback brings the old version back" e2e-one "$(card version)"
  same "and its data" Shelf "$(name_of "$list" "$token")"

  if "$home/rebox" upgrade e2e-two >/dev/null 2>&1; then fail "a broken upgrade reported success"; fi
  place "$home" e2e-three
  echo "insert into predicate (id, subject_kinds, cardinality, meta) values ('brand_new', '{person}', 'one', '{}') on conflict do nothing;" >>"$home/versions/e2e-three/db/seed/0001_vocabulary.sql"
  "$home/rebox" upgrade e2e-three
  same "a good version starts after a broken one" e2e-three "$(card version)"
  same "and keeps the data" Shelf "$(name_of "$list" "$token")"
  has "an upgrade adds what is new in the graph's template" "$(call GET /v0/predicates "" )" '"brand_new"'
  has "an upgrade that worked is not done again" "$("$home/rebox" upgrade e2e-three)" "Already on e2e-three"
  "$home/rebox" rollback --yes
  same "rollback leads to the last version that worked, not to the broken one" e2e-one "$(card version)"
  same "with its data" Shelf "$(name_of "$list" "$token")"
}

empty_machine() {
  echo "── restore onto an empty machine, behind HTTPS"
  local up nonce https_port=$((port + 100)) http_port=$((port + 101))
  # The code and the settings can live apart, and the folder for the settings need not exist yet.
  place "$work/code" e2e-one
  export REBOX_HOME="$home"
  if REBOX_BACKUP_KEY=wrong "$work/code/rebox" restore "$sealed" --yes >/dev/null 2>&1; then fail "a wrong key opened a backup"; fi
  if [ -e "$home" ]; then fail "a wrong key left something behind"; else ok "a wrong key opens nothing and changes nothing"; fi
  REBOX_BACKUP_KEY="$key" "$work/code/rebox" restore "$sealed" --yes
  ln -s "$work/code/rebox" "$home/rebox"
  same "facts are there" "Jane Austen" "$(name_of rbx:person:e2e-austen)"
  same "all of a larger table is there" 100000 "$(docker exec "$(container db)" psql -U postgres -At rebox -c 'select count(*) from e2e_bulk')"
  same "accounts and personal lists are there" Shelf "$(name_of "$list" "$token")"
  same "it is still the same server to everyone who connected" "$id" "$(card id)"
  "$home/rebox" set REBOX_HTTP_PORT=$http_port REBOX_HTTPS_PORT=$https_port >/dev/null
  up="$("$home/rebox" up --domain rebox.test --private-tls --template books --sample)"
  has "up prints the HTTPS address" "$up" "https://rebox.test:$https_port"
  docker cp "$(container https):/data/caddy/pki/authorities/local/root.crt" "$work/ca.crt" >/dev/null
  https() { curl -sS --noproxy '*' --retry 5 --retry-all-errors --cacert "$work/ca.crt" --resolve "rebox.test:$https_port:127.0.0.1" --resolve "rebox.test:$http_port:127.0.0.1" "$@"; }
  same "a second template leaves the switches alone" public "$(card access)"
  same "and its sample is there" Frankenstein "$(name_of rbx:book:sample-frankenstein)"
  same "HTTPS serves the same server" "$id" "$(https "https://rebox.test:$https_port/v0/server" | json id)"
  nonce="$(printf 'ab%.0s' {1..16})"
  same "it proves its identity at the new address" "https://rebox.test:$https_port" \
    "$(https "https://rebox.test:$https_port/v0/server/proof?nonce=$nonce&origin=https%3A%2F%2Frebox.test%3A$https_port" | json origin)"
  has "a visitor who searches without pause is slowed down" "$(https -o /dev/null -w '%{http_code} ' --retry 0 "https://rebox.test:$https_port/v0/search?q=ada&n=[1-200]")" "200 429"
  same "and somebody at another address is not" 200 "$(docker exec "$(container api)" node -e \
    'fetch("http://127.0.0.1:3000/v0/search?q=ada", { headers: { "x-forwarded-for": "203.0.113.5" } }).then((r) => console.log(r.status))')"
  same "HTTP sends people to HTTPS" 308 "$(https -o /dev/null -w '%{http_code}' "http://rebox.test:$http_port/")"

  echo "── data saved by an older version"
  local old="$repo/fixtures/selfhost/before-0011"
  "$home/rebox" restore "$old.tar" --yes
  same "its facts are there" "Mary Shelley" "$(name_of rbx:person:e2e-shelley)"
  same "its accounts and lists are there" "Gothic novels" "$(name_of "$(sed -n 's/^LIST=//p' "$old.txt")" "$(sed -n 's/^ACCOUNT_TOKEN=//p' "$old.txt")")"
}

home="$work/a" port=3900 REBOX_PROJECT=rebox-e2e-a
install
id="$(card id)"
has "status finds no problems on a healthy server" "$("$home/rebox" status)" "no problems found"
# More data than fits in a pipe, as every real graph has.
docker exec "$(container db)" psql -q -U postgres rebox -c "create table e2e_bulk as select md5(g::text) as v from generate_series(1, 100000) g"
docker exec "$(container db)" psql -q -U postgres rebox -c "insert into backup_run (ok, error) values (false, 'no space left on device')"
if "$home/rebox" status >"$work/status"; then fail "status reported a broken backup as fine"; fi
has "status says what is wrong" "$(cat "$work/status")" "The last backup failed: no space left on device"
file="$("$home/rebox" backup)"
has "and that it is over" "$("$home/rebox" status)" "no problems found"
has "the backup is private" "$(ls -l "$file")" "-rw------- "
key="$("$home/rebox" backup-key | sed -n 's/^  //p')"
same "the key is kept for the nightly backup" "$key" "$(docker exec "$(container backup)" sed -n 's/^BACKUP_KEY=//p' /deploy/rebox.env)"
sealed="$("$home/rebox" backup)"
same "an encrypted backup shows only its first lines" "manifest rebox.env.gpg db.dump.gpg raw.tar.gpg" "$(tar -tf "$sealed" | xargs)"
if audit="$("$home/rebox" audit)"; then fail "an audit of a server without HTTPS found nothing"; fi
has "an audit says what is in order" "$audit" "ok   C1.1   The last backup is encrypted"
has "and what is to be fixed" "$audit" "FIX  CC6.7  There is no HTTPS"
has "status says it is encrypted" "$("$home/rebox" status)" "$(basename "$sealed"), encrypted"

# The restored server takes its settings, port included, from the backup.
port=3901
has "the port can be changed later" "$("$home/rebox" up --port $port)" "http://localhost:$port"
(home="$work/b" port=3900 REBOX_PROJECT=rebox-e2e-b && empty_machine) >"$work/b.log" 2>&1 &
other=$!
restore_over_live_data
upgrade_that_stops
upgrade_and_rollback
rc=0
wait "$other" || rc=1
cat "$work/b.log"
[ "$rc" = 0 ] || exit 1
echo "── $(wc -l <"$work/passed") checks passed"
