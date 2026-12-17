#!/usr/bin/env bash
# Checks the backend on this box: the PM2 process is online and /health answers 200
# with the database reachable. Exit 0 healthy, 1 not.
#
# /health is at the root, outside the /api prefix (src/root-routes.ts), and it answers
# 200 even when the database or Redis is down (status "degraded"), so the body is checked too.
#
#   healthcheck.sh                  # defaults below
#   HEALTH_RETRIES=5 healthcheck.sh
set -Eeuo pipefail

PM2_APP="${PM2_APP:-realty-va}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3001/health}"
HEALTH_RETRIES="${HEALTH_RETRIES:-30}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-2}"

log() { printf '[health] %s\n' "$*"; }

pm2_status() {
  # Prints the PM2 status of $PM2_APP (online, stopped, errored, ...) or "missing".
  pm2 jlist 2>/dev/null | node -e '
    let raw = "";
    process.stdin.on("data", (c) => (raw += c)).on("end", () => {
      const list = JSON.parse(raw || "[]");
      const app = list.find((p) => p.name === process.argv[1]);
      process.stdout.write(app ? app.pm2_env.status : "missing");
    });
  ' "$PM2_APP"
}

for attempt in $(seq 1 "$HEALTH_RETRIES"); do
  status="$(pm2_status || echo unknown)"
  body="$(curl -sS --max-time 5 -w '\n%{http_code}' "$HEALTH_URL" 2>/dev/null || true)"
  code="${body##*$'\n'}"
  body="${body%$'\n'*}"

  if [[ "$status" == "online" && "$code" == "200" && "$body" == *'"database":"ok"'* ]]; then
    log "healthy after ${attempt} attempt(s): pm2=${status} http=${code} ${body}"
    exit 0
  fi

  log "attempt ${attempt}/${HEALTH_RETRIES}: pm2=${status} http=${code:-none} ${body:0:200}"
  sleep "$HEALTH_INTERVAL"
done

log "UNHEALTHY: ${PM2_APP} did not pass the health check at ${HEALTH_URL}"
exit 1
