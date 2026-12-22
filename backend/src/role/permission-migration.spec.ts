import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, DEFAULT_ROLES, EVERYONE_PERMISSIONS, OWNER_ONLY_PERMISSIONS, PERMISSIONS as P } from './permissions';

/**
 * The migration that moves roles from the old permission keys to the new ones carries its own copy of
 * the catalog (SQL cannot import permissions.ts). It keeps only keys it knows, so a copy that drifts
 * from the catalog would quietly drop permissions from roles.
 */
const sql = readFileSync(
  path.join(__dirname, '../../prisma/migrations/20261218000004_roles_to_new_permission_keys/migration.sql'),
  'utf8',
);

const section = (from: string, to: string) => sql.slice(sql.indexOf(from), sql.indexOf(to));
const pairs = (text: string) => [...text.matchAll(/\('([a-z_.]+)', '([a-z_.]+)'\)/g)].map((m) => [m[1], m[2]] as const);

describe('roles_to_new_permission_keys migration', () => {
  const catalog = pairs(section('permission_catalog ("key", "base") AS', 'old_catalog'));
  const map = pairs(section('permission_map ("old_key", "new_key") AS', 'permission_catalog ("key", "base") AS'));

  // The catalog has moved on since (everyone_permissions_off_roles): this migration must still know
  // every permission there is, or it would have dropped one from roles.
  it('knows every permission of the catalog', () => {
    expect(new Set(catalog.map(([key]) => key))).toEqual(new Set(ALL_PERMISSIONS));
  });

  it('maps old keys only onto permissions that exist', () => {
    expect(map.length).toBeGreaterThan(0);
    for (const [, to] of map) expect(ALL_PERMISSIONS).toContain(to);
  });

  it('gives an old Agent role the default Agent permissions', () => {
    const agent = section("CROSS JOIN unnest(ARRAY['assistant.use'", ']::text[]) AS d("key")');
    const keys = [...agent.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);
    // Agents could change their own hours then, and got leads through lead.receive; both have moved on
    // (the Owner's alone, and every member but the Owner gets leads).
    expect(new Set(keys)).toEqual(new Set([...EVERYONE_PERMISSIONS, ...DEFAULT_ROLES.AGENT.permissions, P.AVAILABILITY_EDIT, P.LEAD_RECEIVE]));
  });
});

/** The migration that takes what every member has off the roles carries its own copy of EVERYONE_PERMISSIONS. */
describe('everyone_permissions_off_roles migration', () => {
  const offSql = readFileSync(
    path.join(__dirname, '../../prisma/migrations/20261221000001_everyone_permissions_off_roles/migration.sql'),
    'utf8',
  );
  const lists = [...offSql.matchAll(/\('assistant\.use'[^)]*\)|ARRAY\['assistant\.use'[^\]]*\]/g)].map((m) => [...m[0].matchAll(/'([a-z_.]+)'/g)].map((k) => k[1]));

  it('takes off exactly what every member has, and changing one\'s own hours, in both of its lists', () => {
    expect(lists).toHaveLength(2);
    for (const keys of lists) expect(new Set(keys)).toEqual(new Set([...EVERYONE_PERMISSIONS, P.AVAILABILITY_EDIT]));
  });
});

/** The migration that takes the Owner-only permissions and the retired lead.receive off every role. */
describe('owner_only_permissions_off_roles migration', () => {
  const sql = readFileSync(
    path.join(__dirname, '../../prisma/migrations/20261221000002_owner_only_permissions_off_roles/migration.sql'),
    'utf8',
  );
  const lists = [...sql.matchAll(/\('assistant\.bulk'[^)]*\)|ARRAY\['assistant\.bulk'[^\]]*\]/g)].map((m) => [...m[0].matchAll(/'([a-z_.]+)'/g)].map((k) => k[1]));

  it('takes off exactly those, in both of its lists', () => {
    expect(lists).toHaveLength(2);
    // availability.edit already came off with what every member has (everyone_permissions_off_roles).
    const expected = new Set([...OWNER_ONLY_PERMISSIONS.filter((p) => p !== P.AVAILABILITY_EDIT), P.LEAD_RECEIVE]);
    for (const keys of lists) expect(new Set(keys)).toEqual(expected);
  });

  it('leaves the Owner role and RealtyVA staff alone', () => {
    expect(sql).toContain('NOT r."is_system"');
    expect(sql).toContain("NOT ('platform.admin' = ANY (r.\"permissions\"))");
  });
});
