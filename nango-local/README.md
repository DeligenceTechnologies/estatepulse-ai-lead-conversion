# Local Nango

Every developer runs their own Nango in Docker. nango.realtyva.ai is for production only.
Do not point a local backend at it again: each backend writes its own OAuth app keys into
Nango before every Connect, so dev and prod would overwrite each other.

## What runs

| Address | What it is |
| --- | --- |
| http://localhost:3003 | Nango API and dashboard (no login, only this computer can open it) |
| http://localhost:3009 | Nango Connect UI (the window that opens when you click Connect) |
| https://localhost:3443/oauth/callback | OAuth callback. Slack accepts only https, so a small Caddy server puts https in front of Nango |

Postgres runs inside Docker and is not opened on your computer, so it does not clash with
anything you already run.

## First time

You need Docker Desktop running.

1. From the repo root:

   ```
   ./nango-local/setup.sh --apply
   ```

   This starts Nango, sets its callback URL and its webhook (to your backend on port 4000),
   and writes these into `backend/.env`:
   NANGO_HOST, NANGO_CONNECT_UI_URL, NANGO_CALLBACK_URL, NANGO_SECRET_KEY, NANGO_WEBHOOK_SIGNING_KEY.
   Your old `backend/.env` is kept as `backend/.env.before-nango-local`.
   Run it without `--apply` to only print the lines.

   It also makes `nango-local/.env` with an encryption key. Keep that file. If the key
   changes, every connection stored in your Nango stops working.

2. Trust the local https certificate once, so the browser does not warn on the callback page:

   ```
   ./nango-local/setup.sh trust
   ```

   macOS asks for your password. Restart Chrome after it.

3. Restart the backend. On startup it adds every integration whose OAuth app is in
   `backend/.env` (`<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET`) to your Nango.

4. Accounts you connected before through nango.realtyva.ai are not in your new Nango.
   In RealtyVA → Integrations, click Disconnect on each, then Connect again.

## Redirect URL in the dev OAuth apps

Every developer uses the same callback, so each dev OAuth app needs it only once:

    https://localhost:3443/oauth/callback

Add it to the development app of each provider you test locally: Slack (RealtyVA Dev),
HubSpot (EstatePulse-Dev project), Google Cloud (the dev OAuth client), Calendly, Airtable.
Never add it to a production app.

## Every day

Nango starts again with Docker (`restart: unless-stopped`). To start or stop it by hand:

```
cd nango-local
docker compose up -d
docker compose stop
```

Logs: `docker logs -f realtyva-nango-server`

## Starting over

```
cd nango-local
docker compose down -v
rm .env
./setup.sh --apply
```

This deletes every connection in your local Nango. Reconnect them in RealtyVA afterwards.

## Updating Nango

The image tag in `docker-compose.yml` (`hosted-0.72.6`) matches `@nangohq/node` in
`backend/package.json`. When the backend's Nango package is upgraded, change the tag to the
same version and run `docker compose up -d`.
