import fs from 'fs';
import path from 'path';
import { createServer, type Plugin, type ViteDevServer } from 'vite';

/** Where the admin console opens on this dev server. */
export const ADMIN_PATH = '/admin';

/**
 * Development only: serves the admin console (../admin) at http://localhost:3000/admin from this
 * same dev server, so `npm run dev` here runs both apps on one port. The console keeps its own
 * Vite config, packages and hot reload; the website's /api proxy serves both, and being one origin
 * the sign-in cookie needs no extra setup.
 *
 * Skipped when ../admin has no node_modules (run `npm install` there once), or with ADMIN_CONSOLE=off.
 * Production builds are untouched: the console is built and deployed on its own.
 */
export function adminConsole(): Plugin {
  const root = path.resolve(__dirname, '../admin');
  let admin: ViteDevServer | null = null;
  return {
    name: 'realtyva-admin-console',
    apply: 'serve',
    async configureServer(server) {
      // Not under Vitest (it runs in serve mode too) or when switched off.
      if (process.env.VITEST || process.env.ADMIN_CONSOLE === 'off') return;
      if (!fs.existsSync(path.join(root, 'node_modules'))) {
        server.config.logger.warn(`[admin] Not started: run "npm install" in ${root} to serve the admin console at ${ADMIN_PATH}.`);
        return;
      }
      admin = await createServer({
        root,
        configFile: path.join(root, 'vite.config.ts'),
        base: `${ADMIN_PATH}/`,
        appType: 'spa',
        // Hot reload on this same port: Vite tells the two sockets apart by path (/ and /admin/).
        server: { middlewareMode: true, hmr: server.httpServer ? { server: server.httpServer } : true },
        clearScreen: false,
      });
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '/';
        if (url === ADMIN_PATH || url.startsWith(`${ADMIN_PATH}?`)) {
          res.statusCode = 302;
          res.setHeader('Location', `${ADMIN_PATH}/${url.slice(ADMIN_PATH.length)}`);
          res.end();
          return;
        }
        if (url.startsWith(`${ADMIN_PATH}/`)) return admin!.middlewares(req, res, next);
        next();
      });
      server.httpServer?.once('listening', () => {
        const address = server.httpServer?.address();
        const port = typeof address === 'object' && address ? address.port : server.config.server.port;
        setTimeout(() => server.config.logger.info(`  ➜  Admin:   http://localhost:${port}${ADMIN_PATH}/`), 50);
      });
      server.httpServer?.once('close', () => void admin?.close());
    },
  };
}
