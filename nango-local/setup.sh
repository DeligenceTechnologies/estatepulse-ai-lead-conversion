#!/usr/bin/env bash
# Starts the local Nango and sets it up for the RealtyVA backend. Safe to run again.
#
#   ./setup.sh            start Nango, set callback + webhook, print the backend/.env lines
#   ./setup.sh --apply    the same, and write those lines into backend/.env
#   ./setup.sh trust      trust the https://localhost:3443 certificate on this Mac (once)
#
# BACKEND_PORT (default 4000) is where Nango sends its webhooks.
set -euo pipefail

cd "$(dirname "$0")"
HERE="$(pwd)"
BACKEND_ENV="$HERE/../backend/.env"
API="http://localhost:3003"
CALLBACK_URL="https://localhost:3443/oauth/callback"
WEBHOOK_URL="http://host.docker.internal:${BACKEND_PORT:-4000}/webhooks/nango"

if [[ "${1:-}" == "trust" ]]; then
  CERT_DIR="$(mktemp -d)"
  CERT="$CERT_DIR/nango-local-root.crt"
  docker cp realtyva-nango-https:/data/caddy/pki/authorities/local/root.crt "$CERT"
  echo "macOS will ask for your password to trust the local certificate."
  security add-trusted-cert -r trustRoot -k "$HOME/Library/Keychains/login.keychain-db" "$CERT"
  rm -rf "$CERT_DIR"
  echo "Done. Restart Chrome if it was open."
  exit 0
fi

command -v docker >/dev/null || { echo "Docker is not installed or not running."; exit 1; }
command -v python3 >/dev/null || { echo "python3 is needed."; exit 1; }

if [[ ! -f .env ]] || ! grep -q '^NANGO_ENCRYPTION_KEY=.\+' .env; then
  if docker volume inspect realtyva-nango_nango-db-data >/dev/null 2>&1; then
    echo "nango-local/.env has no NANGO_ENCRYPTION_KEY, but Nango already has data."
    echo "Put the old key back, or start over with: docker compose down -v"
    exit 1
  fi
  (umask 077; printf 'NANGO_ENCRYPTION_KEY=%s\n' "$(openssl rand -base64 32)" > .env)
  echo "Made nango-local/.env with a new encryption key. Keep it; never change it."
fi

docker compose up -d

printf "Waiting for Nango"
for _ in $(seq 1 60); do
  if curl -fsS -m 3 "$API/health" >/dev/null 2>&1; then break; fi
  printf "."; sleep 2
done
echo
curl -fsS -m 3 "$API/health" >/dev/null || { echo "Nango did not start. See: docker logs realtyva-nango-server"; exit 1; }

# The dashboard API needs no login here (FLAG_AUTH_ENABLED=false); it keeps a session cookie.
JAR="$(mktemp -t nango-local-cookies.XXXXXX)"
trap 'rm -f "$JAR"' EXIT
call() { curl -fsS -m 15 -c "$JAR" -b "$JAR" -H 'Content-Type: application/json' "$@"; }

call -X PATCH "$API/api/v1/environments/?env=dev" -d "{\"callback_url\":\"$CALLBACK_URL\"}" >/dev/null
call -X PATCH "$API/api/v1/environments/webhook?env=dev" \
  -d "{\"primary_url\":\"$WEBHOOK_URL\",\"secondary_url\":\"\",\"on_auth_creation\":true,\"on_auth_refresh_error\":true,\"on_connection_deletion\":true}" >/dev/null

SECRET_KEY="$(call "$API/api/v1/environment/api-keys?env=dev" | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"][0]["secret"])')"
SIGNING_KEY="$(call "$API/api/v1/environments/current?env=dev" | python3 -c 'import json,sys; print(json.load(sys.stdin)["environmentAndAccount"]["webhook_signing_key"])')"

LINES="NANGO_HOST=http://localhost:3003
NANGO_CONNECT_UI_URL=http://localhost:3009
NANGO_CALLBACK_URL=$CALLBACK_URL
NANGO_SECRET_KEY=$SECRET_KEY
NANGO_WEBHOOK_SIGNING_KEY=$SIGNING_KEY"

echo
echo "Local Nango is ready."
echo "  Dashboard:     http://localhost:3003"
echo "  OAuth callback (add it to each dev OAuth app): $CALLBACK_URL"
echo "  Webhooks go to: $WEBHOOK_URL"
echo

if [[ "${1:-}" == "--apply" ]]; then
  [[ -f "$BACKEND_ENV" ]] || { echo "No backend/.env found at $BACKEND_ENV"; exit 1; }
  # Keep the very first copy: a second run must not overwrite the original values.
  [[ -f "$BACKEND_ENV.before-nango-local" ]] || cp "$BACKEND_ENV" "$BACKEND_ENV.before-nango-local"
  LINES="$LINES" python3 - "$BACKEND_ENV" <<'PY'
import os, re, sys
path = sys.argv[1]
new = dict(l.split("=", 1) for l in os.environ["LINES"].splitlines())
out, seen = [], set()
for line in open(path).read().splitlines():
    m = re.match(r"^\s*([A-Z_]+)=", line)
    if m and m.group(1) in new:
        if m.group(1) not in seen:
            out.append(f"{m.group(1)}={new[m.group(1)]}")
            seen.add(m.group(1))
        continue
    out.append(line)
missing = [k for k in new if k not in seen]
if missing:
    out += ["", "# Local Nango (nango-local/setup.sh)"] + [f"{k}={new[k]}" for k in missing]
open(path, "w").write("\n".join(out) + "\n")
PY
  echo "Wrote these into backend/.env (old copy: backend/.env.before-nango-local):"
  echo "$LINES" | sed -E 's/^((NANGO_SECRET_KEY|NANGO_WEBHOOK_SIGNING_KEY)=).*/\1(set)/'
  echo "Restart the backend so it reads them."
else
  echo "Put these in backend/.env (or run ./setup.sh --apply), then restart the backend:"
  echo
  echo "$LINES"
fi
