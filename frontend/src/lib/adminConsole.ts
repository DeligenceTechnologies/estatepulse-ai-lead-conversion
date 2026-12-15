/**
 * RealtyVA staff sign in on this website like anyone else. The server marks them with the
 * `platform.admin` permission (no customer role can hold it), and they are sent on to the admin
 * console (the admin/ app, served at /admin on this same domain) instead of the office or agent shell.
 *
 * The console picks the session up by itself: it calls /api/auth/refresh with the same httpOnly
 * refresh cookie this site's sign-in set. No token passes through the URL.
 */

export const PLATFORM_ADMIN_PERMISSION = 'platform.admin';

/**
 * Where the admin console is served: /admin on this same domain, like the office and agent
 * routes. Dev: this dev server serves it (vite.admin-console.ts). Production: `npm run build`
 * builds it into dist/admin. VITE_ADMIN_URL overrides it.
 */
export const ADMIN_CONSOLE_URL: string = import.meta.env.VITE_ADMIN_URL || '/admin/';

export const isPlatformAdmin = (permissions: readonly string[] | undefined): boolean =>
  !!permissions?.includes(PLATFORM_ADMIN_PERMISSION);

/** Leaves this app for the admin console; the current page is not kept in history. */
export function openAdminConsole(): void {
  window.location.replace(ADMIN_CONSOLE_URL);
}
