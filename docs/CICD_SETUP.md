# RealtyVA backend CI/CD (GitHub Actions → EC2 + PM2)

This explains how the backend gets from a push on `master` to production on EC2, how to
set it up once, and what to do when something goes wrong. The frontend is not part of
this; Render deploys it.

Where to run each command is marked:

- 💻 **Local**: your own machine
- 🌐 **GitHub**: the repository's web pages
- ☁️ **EC2**: the production server, as `ec2-user`

---

## 1. Architecture

```
git push origin master  (anything under backend/ changed)
        │
        ▼
Backend Deploy workflow (.github/workflows/backend-deploy.yml)
 ├─ job "CI"  → runs backend-ci.yml on a GitHub runner (Node 24.21, npm)
 │     npm ci → prisma generate → tsc (lint) → vitest → nest build
 │     → migrations-vs-schema check on a throwaway Postgres
 │     → release.tgz (dist, prisma, prisma.config.ts, package*.json, .nvmrc, deploy/)
 │     → smoke test: install the tarball with production deps only, migrate a fresh DB
 │
 └─ job "Deploy to EC2"  (environment: production → waits for your Approve)
       scp release.tgz → EC2, then ssh: backend/deploy/deploy.sh
         1. unpack to /var/www/estatepulse/releases/<YYYYmmddHHMMSS>-<sha>/
         2. link .env → /var/www/estatepulse/shared/.env
         3. npm ci --omit=dev ; prisma generate          (no TypeScript build on EC2)
         4. prisma migrate deploy                         (old release still serving)
         5. current → new release (atomic symlink swap) ; pm2 reload realty-va
         6. health check: PM2 online + GET http://127.0.0.1:3001/health = 200 with "database":"ok"
         7. fail after go-live → current back to the previous release, reload, re-check, job fails
         8. pm2 save ; keep the newest 5 releases
```

Layout on EC2:

```
/var/www/estatepulse/
├── current -> releases/20261217093000-1a2b3c4d5e6f   what PM2 runs
├── releases/
│   ├── 20261216120000-.../   dist/ prisma/ deploy/ node_modules/ .env -> ../../shared/.env
│   └── 20261217093000-.../
├── shared/
│   ├── .env                  production config. Never shipped, never overwritten by a deploy
│   └── pm2-dump.pre-cutover  PM2's process list from before the first deploy (safety copy)
└── incoming/                 uploads being installed (emptied after each deploy)
```

Why it is built this way:

| Choice | Reason |
|---|---|
| Build on GitHub, not EC2 | No `nest build` / `tsc` on the server; EC2 only installs and restarts. |
| `npm ci` from `backend/package-lock.json` | Exact versions. EC2 already uses npm; its pnpm (7) cannot read the repo's pnpm lockfile. |
| `npm ci --omit=dev` + `prisma generate` **on EC2** | The Prisma query engine must be built for Amazon Linux, not for the Ubuntu runner. |
| `prisma` is a regular dependency | `prisma migrate deploy` needs the CLI on EC2, where dev dependencies are not installed. |
| `/health`, not `/api/health` | `/health` is kept outside the `/api` prefix (`src/root-routes.ts`). It answers 200 even when the DB is down (`"status":"degraded"`), so the check also requires `"database":"ok"`. |
| PM2 `cwd` = `current` | The app reads `.env` from its working directory (`ConfigModule`, `ai-keys.ts`, `oauth-env.ts`, `prisma.config.ts`). |
| Fork mode, 1 instance | BullMQ workers and crons run in the same process; two instances would run every cron twice. A reload is therefore a restart: a few seconds of downtime. |
| Deploy calls CI with `workflow_call` | `workflow_run` would only fire from the default branch (`main`), never from `master`. |

## 2. How the workflows behave

| Workflow | Runs when | Does |
|---|---|---|
| `backend-ci.yml` | PR touching `backend/**`; push to `master-staging`; called by the deploy | Type check, tests, build, migration drift check. Packages the release only when the deploy calls it. |
| `backend-deploy.yml` | Push to `master` touching `backend/**` or the two backend workflows; or **Run workflow** by hand | CI, then deploy (after approval). |
| `ci.yml` | Every PR; pushes to `master`/`master-staging` | Frontend only now. |

Guards:

- Only `master` deploys. A manual run from another branch skips both jobs.
- `concurrency: production-backend-deploy`: one deploy at a time. A newer push waits; it does not cancel a running deploy.
- The `production` environment holds the SSH secrets and needs a reviewer's approval (step 4 below).
- Workflow tokens are read-only (`permissions: contents: read` / `actions: read`). Actions are pinned to commit SHAs.
- SSH uses `StrictHostKeyChecking yes` with a pinned `known_hosts`. `DATABASE_URL` never leaves EC2: Prisma reads it from `shared/.env` there.

---

## 3. One-time setup

Do these in order. Steps 3.4 to 3.6 touch production. Do them in a quiet hour.

### 3.1 Create the deploy SSH key 💻 Local

A key used only by GitHub Actions. It is not your personal key.

```bash
ssh-keygen -t ed25519 -C "github-actions-deploy-realtyva" -f ~/.ssh/realtyva_deploy -N ""
cat ~/.ssh/realtyva_deploy.pub     # public key: goes on EC2 (3.2)
cat ~/.ssh/realtyva_deploy         # private key: goes into GitHub (3.3). Never commit or share it.
```

### 3.2 Allow the key on EC2 ☁️ EC2

This **adds** one line to `~/.ssh/authorized_keys`. Your existing keys keep working.
The options in front stop the key from being used for port forwarding or an interactive terminal.

```bash
echo 'no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 AAAA...paste-the-whole-public-key... github-actions-deploy-realtyva' >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

Check from 💻 Local (it should print `ok`):

```bash
ssh -i ~/.ssh/realtyva_deploy ec2-user@<EC2_HOST> 'echo ok'
```

**Security group:** GitHub's runners connect from changing addresses. If port 22 is only open to your
office IP today, the deploy cannot connect. Options:

1. Allow port 22 from anywhere. Amazon Linux 2023 already refuses password logins, so only keys work.
   Check this on ☁️ EC2: `sudo sshd -T | grep -E 'passwordauthentication|permitrootlogin'` should print `no` / `no` (or `without-password`).
2. Keep 22 closed and run a self-hosted GitHub runner on the box. This is more work to maintain.

Nothing else needs to be opened: the health check runs on EC2 against `127.0.0.1:3001`.

### 3.3 Find the host key for `known_hosts` 💻 Local + ☁️ EC2

💻 Local:

```bash
ssh-keyscan -t ed25519 <EC2_HOST> 2>/dev/null | tee /tmp/ec2_known_hosts
ssh-keygen -lf /tmp/ec2_known_hosts
```

☁️ EC2: the fingerprint must be the same as the one above:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

If they match, the content of `/tmp/ec2_known_hosts` is the `EC2_KNOWN_HOSTS` secret.

### 3.4 GitHub settings 🌐 GitHub

1. **Default branch.** Settings → General → Default branch → `master` (it is `main` today).
   GitHub only shows the **Run workflow** button for workflows that exist on the default branch.
   If you keep `main` as default, merge these workflow files into `main` too.
2. **Environment.** Settings → Environments → New environment → `production`.
   - Required reviewers: yourself (and anyone else who may approve a production deploy).
   - Deployment branches and tags → Selected branches → add `master`.
3. **Secrets** (in the `production` environment → Environment secrets):

   | Secret | Value |
   |---|---|
   | `EC2_HOST` | The EC2 public IP or DNS name you SSH to |
   | `EC2_USER` | `ec2-user` |
   | `EC2_SSH_KEY` | The whole content of `~/.ssh/realtyva_deploy`, including the `BEGIN`/`END` lines |
   | `EC2_KNOWN_HOSTS` | The line(s) from `/tmp/ec2_known_hosts` (3.3) |

4. Settings → Actions → General → Workflow permissions → **Read repository contents**.
5. Settings → Branches: protect `master` (require a PR and the "Backend CI / Backend" check), so nothing reaches production without CI.

### 3.5 Prepare EC2 ☁️ EC2

**a) Node 24.** The repo needs Node ≥ 24.21 (`backend/.nvmrc`). The server runs 22.23.3 today. A deploy refuses to
run on the wrong major version, so this has to be done first:

```bash
nvm install 24.21.0
nvm alias default 24.21.0
npm install -g pm2@latest
pm2 update        # restarts the PM2 daemon under Node 24. The app restarts too (a few seconds)
pm2 list          # realty-va should be "online"
curl -s http://127.0.0.1:3001/health
```

**b) PM2 at boot.** This is not set up today, so a reboot would leave the API down:

```bash
pm2 startup systemd -u ec2-user --hp /home/ec2-user
# run the `sudo env PATH=... pm2 startup ...` line it prints, then:
pm2 save
systemctl is-enabled pm2-ec2-user    # → enabled
```

**c) Directories and `.env`.** This copies the `.env` and leaves the original where it is:

```bash
sudo mkdir -p /var/www/estatepulse/{releases,shared,incoming}
sudo chown -R ec2-user:ec2-user /var/www/estatepulse
cp -p ~/estatepulse-ai-lead-conversion/backend/.env /var/www/estatepulse/shared/.env
chmod 600 /var/www/estatepulse/shared/.env
grep -E '^(PORT|NODE_ENV)=' /var/www/estatepulse/shared/.env     # PORT=3001, NODE_ENV=production
```

From now on, change production config in `/var/www/estatepulse/shared/.env`, then run `pm2 reload realty-va --update-env`.

### 3.6 Baseline the migration history ☁️ EC2 (once, before the first deploy)

Production was built with `prisma db push`, so its `_prisma_migrations` table is empty:
`prisma migrate status` lists all 94 migrations as "not yet applied". `migrate deploy` would then try to run
`0_init` against tables that already exist, and fail.

Baselining records those 94 migrations as already applied. **It does not touch any table or row.**
Do it from the current checkout, **before** pulling newer code:

```bash
cd ~/estatepulse-ai-lead-conversion/backend
git log -1 --oneline

# 1) The live DB must match the schema exactly. Must print "-- This is an empty migration."
npx prisma migrate diff --from-schema-datasource prisma/schema --to-schema-datamodel prisma/schema --script

# 2) Only if (1) was empty: mark every migration in this checkout as applied (~2 s each)
for m in $(find prisma/migrations -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort); do
  npx prisma migrate resolve --applied "$m" || break
done

# 3) Must say: "Database schema is up to date!"
npx prisma migrate status
```

If (1) prints SQL, stop. Do not baseline. Send the output for review first.

The first CI/CD deploy then applies only the migrations added after this checkout. Today that is
`20261217000001_demo_scenarios_updated_at_no_default`, which is a no-op on production: it drops a column default
that production never had.

**From now on, never run `prisma db push` against production.** Schema changes go through migrations (section 12).

---

## 4. Enabling the workflows 🌐 GitHub

The workflow files live in the repo, so they turn on as soon as they are on `master` (and on the default branch, for
the Run workflow button). Check the Actions tab: "Backend CI" and "Backend Deploy" appear in the left sidebar.

## 5. First deployment (the cutover)

PM2 runs `realty-va` from `~/estatepulse-ai-lead-conversion/backend` today. `pm2 reload` cannot move a process to a
new directory, so the first deploy has to replace it. This happens once, with a brief outage (a few seconds).

1. ☁️ EC2: sections 3.5 and 3.6 are done (`pm2 list` online on Node 24, `migrate status` up to date).
2. 💻 Local: merge the CI/CD branch into `master` and push.
3. 🌐 GitHub → Actions → **Backend Deploy**. The push started a run, and it waits for approval.
   **Reject it**. Without the cutover flag it would stop on purpose anyway.
4. 🌐 GitHub → Actions → Backend Deploy → **Run workflow** → branch `master` → tick **cutover** → Run → Approve.
5. What deploy.sh does with `cutover`:
   - saves PM2's current process list to `shared/pm2-dump.pre-cutover`
   - `pm2 delete realty-va`, then starts it from `/var/www/estatepulse/current` using `deploy/ecosystem.config.cjs`
   - if the health check fails, it restores the old process exactly as it was (`pm2 resurrect` from that dump) and the job fails
6. ☁️ EC2: check:
   ```bash
   pm2 describe realty-va | grep -E 'status|exec cwd|script path'   # online, /var/www/estatepulse/current
   readlink -f /var/www/estatepulse/current
   curl -s http://127.0.0.1:3001/health
   ```

Keep `~/estatepulse-ai-lead-conversion` for a couple of weeks as a fallback, but stop deploying from it.

## 6. Everyday flow

💻 Local:

```bash
git add .
git commit -m "Update backend"
git push origin master        # or merge a PR into master
```

🌐 GitHub: Actions → Backend Deploy → the run → **Review deployments** → Approve. About 4–6 minutes later it is live.
A push that only changes `frontend/` does not start a backend deploy.

## 7. Monitoring a deployment 🌐 GitHub

- Actions → **Backend Deploy** → the run. Two jobs: **CI** (from backend-ci.yml) and **Deploy to EC2**.
- Each run's summary page shows the release id, the commit and the outcome.
- The CI job's **Package release** step lists what went into the archive. **Smoke test the release archive** proves it installs and migrates with production dependencies only.
- The **Deploy on EC2** step is the server's own log: npm install, Prisma output, the symlink switch, every health-check attempt, and a rollback if one happened.

## 8. Reading the logs

- 🌐 **GitHub**: click a failed step to expand it; the top-right gear → **Download log archive** for the whole run.
- ☁️ **EC2 (PM2)**:
  ```bash
  pm2 status
  pm2 logs realty-va --lines 200         # live tail; Ctrl+C to stop
  pm2 logs realty-va --err --lines 200   # errors only
  pm2 describe realty-va                 # cwd, script, restarts, Node version
  ls -l /var/www/estatepulse/current     # which release is live
  curl -s http://127.0.0.1:3001/health
  ```

## 9. Manual deployment, when GitHub Actions is down

Option A: 🌐 re-run the failed workflow (Re-run jobs), or Run workflow on `master`.

Option B: build locally and use the same script on the server.

💻 Local (needs Node 24.21; run from the repo root):

```bash
cd backend
npm ci && npx prisma generate && npm run lint && npm test && npm run build
ID="$(date -u +%Y%m%d%H%M%S)-$(git rev-parse --short=12 HEAD)"
tar -czf /tmp/release.tgz dist prisma prisma.config.ts package.json package-lock.json .nvmrc deploy
ssh ec2-user@<EC2_HOST> "mkdir -p /var/www/estatepulse/incoming/$ID"
scp /tmp/release.tgz deploy/deploy.sh deploy/lib.sh ec2-user@<EC2_HOST>:/var/www/estatepulse/incoming/$ID/
ssh ec2-user@<EC2_HOST> "bash /var/www/estatepulse/incoming/$ID/deploy.sh $ID /var/www/estatepulse/incoming/$ID/release.tgz && rm -rf /var/www/estatepulse/incoming/$ID"
```

(Your personal key works here. The deploy key's `no-pty` does not matter for these commands.)

Do not go back to `git pull` + `npm run build` on EC2: that bypasses the release layout and its rollback.

## 10. Rolling back

**Code (fast, no rebuild)** ☁️ EC2:

```bash
/var/www/estatepulse/current/deploy/rollback.sh --list     # releases on disk, live one marked
/var/www/estatepulse/current/deploy/rollback.sh            # to the release before the live one
/var/www/estatepulse/current/deploy/rollback.sh 20261216120000-1a2b3c4d5e6f   # to a specific one
```

It switches the symlink, reloads PM2, and runs the health check. If the older release is unhealthy too, it switches
back. The next push to `master` deploys forward again, so fix or `git revert` the bad commit and push.

**Automatic:** when a new release fails its health check after going live, deploy.sh already switched back to the
previous release. The job is red, and the log says `rolled back to ...`.

**The database is never rolled back automatically.** Prisma has no down-migrations. If a deploy applied a migration,
then the code rolled back, the older code runs against the newer schema. That is fine when migrations only add
things (section 12). To undo a migration you must write a new migration that reverses it, or restore a database
backup (snapshot) if the schema change lost data. Take a snapshot before deploying risky migrations.

**A migration that failed half way:** `migrate deploy` stops, the deploy fails before go-live, and the live app keeps
running. Prisma records the migration as failed and refuses further deploys until it is resolved. ☁️ EC2, inside the
live release:

```bash
cd /var/www/estatepulse/current
npx prisma migrate status
# after fixing the database by hand so the migration is either fully applied or fully undone:
npx prisma migrate resolve --applied <migration_name>      # or --rolled-back <migration_name>
```

## 11. Common errors

| Symptom (where) | Cause | Fix |
|---|---|---|
| `secret EC2_... is not set` (Configure SSH) | Secret missing, or added to the repo instead of the `production` environment | 3.4 step 3 |
| `Host key verification failed` | `EC2_KNOWN_HOSTS` wrong, or the instance was replaced or its IP changed | Redo 3.3, update the secret |
| `Permission denied (publickey)` | Public key not in `authorized_keys`, wrong `EC2_USER`, or the private key was pasted without its BEGIN/END lines | 3.1–3.2 |
| `Connection timed out` | Security group blocks GitHub on port 22 | 3.2, security group |
| `release needs Node 24.21.0 but this server runs 22...` | Node not upgraded | 3.5a |
| `this is the one-time cutover` | PM2 still runs the old checkout | Section 5, with **cutover** ticked |
| `missing /var/www/estatepulse/shared/.env` | 3.5c not done | 3.5c |
| `P3005 The database schema is not empty` / `0_init` fails | Migration history not baselined | 3.6 |
| `P3009 migrate found failed migrations` | An earlier migration failed half way | Section 10, failed migration |
| `prisma/schema and prisma/migrations differ` (CI) | Schema changed without a migration | Section 12 |
| Health check `http=200 ... "database":"unreachable"` | App is up but cannot reach Postgres | Check `DATABASE_URL` in shared/.env and the DB security group; deploy.sh already rolled back |
| Health check `http=000` | App crashed on start | `pm2 logs realty-va --err`: usually a missing env var (Joi validation in `env.validation.ts`) |
| `another deploy or rollback is running` | Two at once on the server | Wait; the lock clears when the other finishes |
| No **Run workflow** button | Workflow not on the default branch | 3.4 step 1 |
| Disk filling up | Each release ≈ 480 MB (`node_modules`) | Lower `KEEP_RELEASES` (default 5) in the `ssh ... deploy.sh` line, or clean `~/.npm/_cacache` |

## 12. Changing the database schema

1. 💻 Local: edit `backend/prisma/schema/*.prisma`, then create the migration against your **dev** database:
   ```bash
   cd backend && npx prisma migrate dev --name add_lead_source_column
   ```
2. Commit the schema **and** the new `prisma/migrations/<timestamp>_<name>/` folder.
3. CI fails if the two do not match.

Migrations run while the previous release is still serving, and a code rollback leaves them applied, so make each one
work with the code before and after it:

- **Safe in one deploy:** new tables, new nullable columns, columns with a default, new indexes.
- **Two deploys (expand, then contract):** renaming or dropping a column, making a column NOT NULL. First add the new
  column and ship code that writes both. Then, in a later deploy, drop the old one.

Never: `prisma migrate dev`, `prisma migrate reset` or `prisma db push` against production.

## 13. Security notes

- Secrets live only in the GitHub `production` environment and in `shared/.env` on EC2 (mode 600).
  The archive is checked for `.env` files, and no `.env` is ever uploaded.
- To rotate the deploy key: generate a new key (3.1), add it on EC2, update `EC2_SSH_KEY`, then delete the old line from `authorized_keys`.
- The database answers on a public IP (`3.110.163.11:5432`). Make sure its security group allows 5432 only from this
  EC2 instance (and trusted admin IPs), not from `0.0.0.0/0`.
- Keep `master` protected (3.4 step 5) so production deploys only reviewed code.

## Files

| File | Purpose |
|---|---|
| `.github/workflows/backend-ci.yml` | Backend checks; builds and smoke-tests the release archive when called by the deploy |
| `.github/workflows/backend-deploy.yml` | Push to `master` → CI → approval → ship and activate on EC2 |
| `.github/workflows/ci.yml` | Frontend checks (the backend job moved to backend-ci.yml) |
| `backend/deploy/deploy.sh` | Installs a release on EC2, migrates, switches, checks health, rolls back on failure |
| `backend/deploy/rollback.sh` | Switches back to an earlier release by hand |
| `backend/deploy/healthcheck.sh` | PM2 online + `/health` 200 with `"database":"ok"`, with retries |
| `backend/deploy/lib.sh` | Shared helpers: nvm loading, lock, symlink switch, PM2 reload |
| `backend/deploy/ecosystem.config.cjs` | PM2 definition for `realty-va` (fork, 1 instance, cwd = current) |
