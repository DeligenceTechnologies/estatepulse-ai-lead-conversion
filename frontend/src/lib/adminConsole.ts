/**
 * RealtyVA staff sign in on this website like anyone else. The server marks them with the
 * `platform.admin` permission (no customer role can hold it), and they are sent on to the admin
 * console, a separate app, instead of the office or agent shell.
 *
 * The console picks the session up by itself: it calls /api/auth/refresh with the same httpOnly
 * refresh cookie this site's sign-in set. No token passes through the URL.
 */

export const PLATFORM_ADMIN_PERMISSION = 'platform.admin';

/**
 * Where the admin console is served. In development it runs on this same dev server at /admin
 * (vite.admin-console.ts). Set VITE_ADMIN_URL in production.
 */
export const ADMIN_CONSOLE_URL: string = import.meta.env.VITE_ADMIN_URL || (import.meta.env.DEV ? '/admin/' : 'https://admin.realtyva.ai');

export const isPlatformAdmin = (permissions: readonly string[] | undefined): boolean =>
  !!permissions?.includes(PLATFORM_ADMIN_PERMISSION);

/** Leaves this app for the admin console; the current page is not kept in history. */
export function openAdminConsole(): void {
  window.location.replace(ADMIN_CONSOLE_URL);
}
