#!/bin/sh
# Installs a Rebox server into ./rebox (or REBOX_DIR) and starts it:
#   curl -fsSL https://raw.githubusercontent.com/mwufi/rebox/main/install.sh | sh
# Options go to `rebox up` (./rebox help):
#   ... | sh -s -- --name "Reading room" --domain graph.example.org
# Or bring a server back from a backup file:
#   ... | sh -s -- --restore rebox-20260101-033000-daily.tar
# REBOX_VERSION picks a release; without it, the newest one (or main if there is none yet).
set -eu

die() { echo "rebox: $*" >&2; exit 1; }

main() {
  repo="${REBOX_REPO:-mwufi/rebox}"
  dir="${REBOX_DIR:-$PWD/rebox}"
  for tool in curl tar docker; do
    command -v "$tool" >/dev/null || die "$tool is needed$([ "$tool" = docker ] && echo ': https://docs.docker.com/engine/install/')"
  done
  [ ! -e "$dir/current" ] || die "$dir already has a Rebox server; use ./rebox up or ./rebox upgrade there"
  [ ! -d "$dir" ] || [ -z "$(ls -A "$dir")" ] || die "$dir is not empty; set REBOX_DIR to another folder"

  want="${REBOX_VERSION:-}"
  if [ -z "$want" ]; then
    want="$(curl -fsSL "https://api.github.com/repos/$repo/releases/latest" 2>/dev/null | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)" || true
  fi
  case "${want:-main}" in
    main)
      sha="$(curl -fsSL -H 'Accept: application/vnd.github.sha' "https://api.github.com/repos/$repo/commits/main")" || die "cannot reach GitHub"
      want="main-$(printf '%s' "$sha" | cut -c1-12)"
      url="https://github.com/$repo/archive/$sha.tar.gz"
      ;;
    *[!a-zA-Z0-9._-]*) die "not a version: $want" ;;
    *) url="https://github.com/$repo/archive/refs/tags/$want.tar.gz" ;;
  esac

  echo "Getting Rebox $want"
  mkdir -p "$dir/versions/$want"
  curl -fsSL "$url" | tar -xz --strip-components 1 -C "$dir/versions/$want"
  [ -x "$dir/versions/$want/rebox" ] || die "could not download $url"
  echo "$want" >"$dir/versions/$want/VERSION"
  ln -s "versions/$want" "$dir/current"
  ln -s current/rebox "$dir/rebox"

  cd "$dir"
  if [ "${1:-}" = --restore ]; then
    [ -n "${2:-}" ] || die "--restore needs a backup file"
    case "$2" in /*) file="$2" ;; *) file="$OLDPWD/$2" ;; esac
    ./rebox restore "$file" --yes
  else
    ./rebox up "$@"
  fi
  echo ""
  echo "Manage it from $dir with ./rebox (try ./rebox status)."
}

main "$@"
