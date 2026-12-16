/**
 * RealtyVA staff ("platform admins") who sign in to the admin console.
 *
 * No new table or column: an admin is an ordinary user of one internal organization, holding a role
 * named "Admin" whose only permission is `platform.admin`.
 *
 * Why this is safe:
 *  - `platform.admin` is deliberately NOT in PERMISSIONS / ALL_PERMISSIONS. So the Owner role (which
 *    grants ALL_PERMISSIONS) never includes it, and the role DTOs (@IsIn(ALL_PERMISSIONS)) refuse it:
 *    no customer can give it to a role of their own.
 *  - The Admin role is not a system role and grants nothing in the customer app, so an admin has no
 *    access to any brokerage's data through the normal routes.
 *  - Only an existing admin (POST /admin/admins) or someone with database access
 *    (scripts/create-admin.mjs) can create one.
 */
export const PLATFORM_ADMIN_PERMISSION = 'platform.admin';

/** The internal organization admins belong to. Found by its Admin role, never by this name. */
export const PLATFORM_ORG_NAME = 'RealtyVA Staff';

export const PLATFORM_ADMIN_ROLE = {
  name: 'Admin',
  description: 'RealtyVA staff: signs in to the admin console.',
  isSystem: false,
  permissions: [PLATFORM_ADMIN_PERMISSION],
} as const;

export const isPlatformAdmin = (permissions: readonly string[] | undefined): boolean =>
  !!permissions?.includes(PLATFORM_ADMIN_PERMISSION);
