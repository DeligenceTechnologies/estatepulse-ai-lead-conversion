#!/usr/bin/env bash
# Installs one backend release on EC2 and makes it live. Run by .github/workflows/backend-deploy.yml
# over SSH, or by hand (docs/CICD_SETUP.md, "Manual deployment").
#
#   deploy.sh <release-id> <path-to-release.tgz>
#
# Order, and what a failure at each step leaves behind:
#   1. unpack into releases/<id>, link shared/.env      fail -> release removed, live app untouched
#   2. npm ci --omit=dev, prisma generate               fail -> release removed, live app untouched
#   3. prisma migrate deploy                            fail -> release removed, live app untouched
#                                                       (a migration that failed half way is recorded
#                                                       as failed by Prisma; see the docs before retrying)
#   4. switch `current`, pm2 reload, health check       fail -> previous release switched back, reloaded
#                                                       and checked; exit 1. Migrations from step 3 stay
#                                                       applied: they are never rolled back here.
#   5. pm2 save, remove old releases (KEEP_RELEASES)
#
# Env: APP_ROOT (/var/www/estatepulse), PM2_APP (realty-va), KEEP_RELEASES (5),
#      CUTOVER=1 only for the first deploy, while PM2 still runs the old git checkout.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

RELEASE_ID="${1:-}"
TARBALL="${2:-}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
CUTOVER="${CUTOVER:-0}"
PM2_DUMP="${PM2_HOME:-$HOME/.pm2}/dump.pm2"
PRE_CUTOVER_DUMP="$APP_ROOT/shared/pm2-dump.pre-cutover"

[[ "$RELEASE_ID" =~ ^[0-9]{14}-[0-9a-f]{7,40}$ ]] || die "bad release id '${RELEASE_ID}' (want YYYYmmddHHMMSS-<sha>)"
[[ -f "$TARBALL" ]] || die "no release archive at '${TARBALL}'"
[[ "$KEEP_RELEASES" =~ ^[0-9]+$ && "$KEEP_RELEASES" -ge 2 ]] || die "KEEP_RELEASES must be 2 or more"
[[ -f "$SHARED_DIR/.env" ]] || die "missing $SHARED_DIR/.env (first-time setup in docs/CICD_SETUP.md)"

mkdir -p "$RELEASES_DIR"
lock
load_node

RELEASE="$RELEASES_DIR/$RELEASE_ID"
[[ ! -e "$RELEASE" ]] || die "release $RELEASE_ID already exists"
PREVIOUS="$(current_release)"

# STAGE says what a failure has to undo: build (remove the release), live (roll back), finished.
STAGE=build
on_exit() {
  local code=$?
  trap - EXIT ERR
  [[ $code -eq 0 ]] && return
  case "$STAGE" in
    build)
      log "deploy failed before going live; removing ${RELEASE_ID}. The live app was not touched."
      rm -rf "$RELEASE"
      ;;
    live) roll_back ;;
  esac
  exit "$code"
}
trap on_exit EXIT

roll_back() {
  log "new release failed after going live; rolling back"
  if [[ -n "$PREVIOUS" && -d "$PREVIOUS" ]]; then
    switch_to "$PREVIOUS"
    if pm2_reload_current && run_healthcheck; then
      log "rolled back to ${PREVIOUS##*/}; it is healthy"
    else
      log "ROLLBACK ALSO UNHEALTHY: check 'pm2 logs ${PM2_APP}' now"
    fi
  elif [[ -f "$PRE_CUTOVER_DUMP" ]]; then
    # First deploy: put back the old git-checkout process exactly as PM2 had saved it.
    log "restoring the pre-cutover PM2 process"
    pm2 delete "$PM2_APP" >/dev/null 2>&1 || true
    rm -f "$CURRENT_LINK"
    cp "$PRE_CUTOVER_DUMP" "$PM2_DUMP"
    pm2 resurrect >/dev/null
    pm2 save >/dev/null
    if bash "$RELEASE/deploy/healthcheck.sh"; then log "old process restored; it is healthy"; else log "OLD PROCESS UNHEALTHY: check 'pm2 logs ${PM2_APP}' now"; fi
  else
    log "no previous release to return to"
  fi
  # The failed release is not live any more; removing it keeps it from becoming a rollback target.
  [[ "$(current_release)" == "$RELEASE" ]] || { rm -rf "$RELEASE"; log "removed failed release ${RELEASE_ID}"; }
  log "database migrations from this deploy were NOT rolled back"
}

log "release ${RELEASE_ID} (live now: ${PREVIOUS:-none, first deploy})"
log "node $(node -v), npm $(npm -v), pm2 $(pm2 -v)"

# 1. Unpack.
mkdir "$RELEASE"
tar -xzf "$TARBALL" -C "$RELEASE"
[[ -f "$RELEASE/dist/server.js" ]] || die "archive has no dist/server.js"
check_node_version "$RELEASE"
ln -s "$SHARED_DIR/.env" "$RELEASE/.env"
chmod -R go-w "$RELEASE"

# 2. Runtime dependencies, installed here so Prisma's engine matches Amazon Linux.
cd "$RELEASE"
log "npm ci --omit=dev"
npm ci --omit=dev --no-audit --no-fund --loglevel=error
log "prisma generate"
./node_modules/.bin/prisma generate >/dev/null

# 3. Migrations. The previous release keeps serving while they run, so each one must
#    work with the code that is live now (add columns and tables; drop them a release later).
log "prisma migrate deploy"
./node_modules/.bin/prisma migrate deploy

# 4. Go live.
running="$(pm2_app_paths)"
if [[ -n "$running" ]] && ! pm2_app_is_ours; then
  if [[ "$CUTOVER" != "1" ]]; then
    log "pm2 '${PM2_APP}' runs '${running#*|}' from '${running%%|*}', not from ${CURRENT_LINK}."
    die "this is the one-time cutover: run the deploy workflow by hand with 'cutover' ticked (docs/CICD_SETUP.md)"
  fi
  log "cutover: saving the old PM2 process, then replacing it"
  pm2 save >/dev/null
  cp "$PM2_DUMP" "$PRE_CUTOVER_DUMP"
  STAGE=live
  switch_to "$RELEASE"
  pm2 delete "$PM2_APP"
else
  STAGE=live
  switch_to "$RELEASE"
fi

pm2_reload_current
run_healthcheck
STAGE=finished

# 5. Keep it across reboots, and keep only the newest releases (never the live one).
pm2 save >/dev/null
log "pm2 process list saved"

live="$(current_release)"
mapfile -t old < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d | sort | head -n -"$KEEP_RELEASES")
for dir in "${old[@]}"; do
  [[ "$dir" == "$live" ]] && continue
  rm -rf "$dir"
  log "removed old release ${dir##*/}"
done
rm -f "$TARBALL"

log "DEPLOYED ${RELEASE_ID}"
