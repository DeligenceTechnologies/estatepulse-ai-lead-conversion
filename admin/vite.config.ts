import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig({
  // Served at realtyva.ai/admin/ (the website's build puts it in its dist/admin), never its own domain.
  base: '/admin/',
  plugins: [react(), tailwindcss()],
  resolve: {alias: {'@': path.resolve(__dirname, 'src')}},
  server: {
    // Same as the website: /api goes to the backend, so the session's refresh cookie reaches it.
    proxy: {'/api': {target: 'http://localhost:4000', changeOrigin: true}},
  },
});
