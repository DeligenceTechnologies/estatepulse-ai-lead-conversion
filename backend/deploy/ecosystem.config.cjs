// PM2 definition for the production backend on EC2. deploy.sh runs it with
// `pm2 startOrReload <this file> --update-env` from the release it just activated.
//
// - name: the process already running in production is `realty-va`; keep it so
//   `pm2 logs realty-va` and the saved process list keep working.
// - cwd: the `current` symlink. The app reads `.env` from process.cwd()
//   (ConfigModule, ai-keys.ts, oauth-env.ts, prisma.config.ts), and every release
//   links `.env` to shared/.env, so a reload picks up the newly linked release.
// - PORT is not set here: it comes from shared/.env (3001), as it does today.
// - fork, one instance: the BullMQ workers and the crons run inside this process,
//   so a second instance would run every cron twice.
// - kill_timeout: server.ts gives shutdown hooks 10 s before it exits on its own.
const APP_ROOT = process.env.APP_ROOT || '/var/www/estatepulse';

module.exports = {
  apps: [
    {
      name: process.env.PM2_APP || 'realty-va',
      cwd: `${APP_ROOT}/current`,
      script: 'dist/server.js',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      kill_timeout: 12_000,
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
