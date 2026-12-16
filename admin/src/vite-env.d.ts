/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The backend's origin in production, e.g. https://api.realtyva.ai. Unset in dev (Vite proxies /api). */
  readonly VITE_API_URL?: string;
  /** The RealtyVA website, where staff sign in. Dev default http://localhost:3000. */
  readonly VITE_APP_URL?: string;
}
