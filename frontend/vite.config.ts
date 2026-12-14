import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {adminConsole} from './vite.admin-console';

export default defineConfig(() => {
  return {
    // adminConsole: the admin console at /admin on this dev server (development only).
    plugins: [react(), tailwindcss(), adminConsole()],
    server: {
      // Keeps the API same-origin in dev, so the frontend calls relative /api
      // paths and CORS stays a production-only concern.
      proxy: {
        // Forwarded unchanged: the backend serves the app's routes under /api
        // (/api/auth/login) in development and production alike.
        '/api': {
          target: 'http://localhost:4000',
          changeOrigin: true,
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
  };
});
