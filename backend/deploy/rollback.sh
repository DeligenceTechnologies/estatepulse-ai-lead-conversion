#!/usr/bin/env bash
# Points production back at an earlier release that is still on disk, reloads PM2 and
# checks health. Code only: database migrations are not undone (docs/CICD_SETUP.md, "Rollback").
#
#   rollback.sh                 # the release just before the live one
#   rollback.sh <release-id>    # a specific one; `rollback.sh --list` shows them
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

live="$(current_release)"
mapfile -t releases < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d | sort)

if [[ "${1:-}" == "--list" ]]; then
  for dir in "${releases[@]}"; do
    [[ "$dir" == "$live" ]] && echo "${dir##*/}  <- live" || echo "${dir##*/}"
  done
  exit 0
fi

if [[ -n "${1:-}" ]]; then
  [[ "$1" =~ ^[0-9]{14}-[0-9a-f]{7,40}$ ]] || die "bad release id '$1'"
  target="$RELEASES_DIR/$1"
else
  target=""
  for dir in "${releases[@]}"; do
    [[ "$dir" == "$live" ]] && break
    target="$dir"
  done
fi

[[ -n "$target" && -d "$target" ]] || die "no earlier release to roll back to (see: rollback.sh --list)"
[[ "$target" != "$live" ]] || die "${target##*/} is already live"
[[ -f "$target/dist/server.js" && -d "$target/node_modules" ]] || die "${target##*/} is incomplete"

lock
load_node

log "rolling back: ${live##*/} -> ${target##*/}"
switch_to "$target"
if pm2_reload_current && run_healthcheck; then
  pm2 save >/dev/null
  log "ROLLED BACK to ${target##*/}. Database migrations were not changed."
else
  log "${target##*/} is unhealthy too. Switching back to ${live##*/}."
  switch_to "$live"
  pm2_reload_current || true
  die "rollback failed; check 'pm2 logs ${PM2_APP}'"
fi
