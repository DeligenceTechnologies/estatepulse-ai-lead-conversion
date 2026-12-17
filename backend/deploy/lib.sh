# Shared by deploy.sh and rollback.sh. Sourced, not run.
#
# Layout on EC2 (APP_ROOT, default /var/www/estatepulse):
#   releases/<YYYYmmddHHMMSS>-<sha>/   one unpacked build each: dist/, prisma/, deploy/, node_modules/
#   shared/.env                        production environment, never shipped, linked into every release
#   current -> releases/<id>           the release PM2 runs
#   incoming/                          uploads waiting to be unpacked
#   .deploy.lock                       one deploy or rollback at a time

APP_ROOT="${APP_ROOT:-/var/www/estatepulse}"
PM2_APP="${PM2_APP:-realty-va}"
RELEASES_DIR="$APP_ROOT/releases"
SHARED_DIR="$APP_ROOT/shared"
CURRENT_LINK="$APP_ROOT/current"
export APP_ROOT PM2_APP RELEASES_DIR SHARED_DIR CURRENT_LINK

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

# Node and PM2 are installed with nvm for ec2-user. A non-interactive SSH session
# does not read ~/.bashrc, so nvm has to be loaded here.
load_node() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh"
    nvm use --silent default >/dev/null
  fi
  command -v node >/dev/null || die "node not found (nvm default alias not set?)"
  command -v pm2 >/dev/null || die "pm2 not found for $(node -v)"
}

# Fails when this box's Node major differs from the one the release was built and
# tested with (backend/.nvmrc, shipped in the release).
check_node_version() {
  local release="$1" want have
  [[ -f "$release/.nvmrc" ]] || return 0
  want="$(tr -d ' v\n\r' <"$release/.nvmrc")"
  have="$(node -v | tr -d 'v')"
  if [[ "${want%%.*}" != "${have%%.*}" ]]; then
    die "release needs Node ${want} but this server runs ${have}; see docs/CICD_SETUP.md (Node upgrade)"
  fi
}

lock() {
  exec 9>"$APP_ROOT/.deploy.lock"
  flock -n 9 || die "another deploy or rollback is running"
}

# Prints the release `current` points at, or nothing before the first deploy.
current_release() {
  [[ -L "$CURRENT_LINK" ]] && readlink -f "$CURRENT_LINK" 2>/dev/null || true
}

# Points `current` at a release in one rename, so nothing ever sees a half-switched link.
switch_to() {
  local target="$1"
  [[ -d "$target" ]] || die "no such release: $target"
  ln -sfn "$target" "$APP_ROOT/current.tmp"
  mv -Tf "$APP_ROOT/current.tmp" "$CURRENT_LINK"
  log "current -> ${target##*/}"
}

# Prints "<cwd>|<script>" of the running PM2 app, or nothing when it is not running.
pm2_app_paths() {
  # shellcheck disable=SC2016  # JavaScript, not shell: the template literal is meant literally
  pm2 jlist 2>/dev/null | node -e '
    let raw = "";
    process.stdin.on("data", (c) => (raw += c)).on("end", () => {
      const app = JSON.parse(raw || "[]").find((p) => p.name === process.argv[1]);
      if (app) process.stdout.write(`${app.pm2_env.pm_cwd}|${app.pm2_env.pm_exec_path}`);
    });
  ' "$PM2_APP"
}

# True when the running PM2 app is managed from $CURRENT_LINK (set up by ecosystem.config.cjs).
pm2_app_is_ours() {
  local paths
  paths="$(pm2_app_paths)"
  [[ -n "$paths" && ( "$paths" == "$CURRENT_LINK"* || "$paths" == "$RELEASES_DIR"* ) ]]
}

pm2_app_pid() {
  pm2 pid "$PM2_APP" 2>/dev/null | tail -1 | tr -d '[:space:]'
}

# Reloads the app from whatever `current` points at now, then proves the new process
# really runs from that release (its working directory, resolved by the kernel).
pm2_reload_current() {
  local want pid have
  pm2 startOrReload "$CURRENT_LINK/deploy/ecosystem.config.cjs" --only "$PM2_APP" --update-env >/dev/null
  want="$(current_release)"
  for _ in $(seq 1 15); do
    pid="$(pm2_app_pid)"
    if [[ -n "$pid" && "$pid" != "0" ]]; then
      have="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
      [[ "$have" == "$want" ]] && { log "pm2 ${PM2_APP} pid ${pid} runs ${want##*/}"; return 0; }
    fi
    sleep 1
  done
  log "pm2 ${PM2_APP} is not running from ${want##*/} (pid=${pid:-none} cwd=${have:-unknown})"
  return 1
}

run_healthcheck() {
  bash "$CURRENT_LINK/deploy/healthcheck.sh"
}
