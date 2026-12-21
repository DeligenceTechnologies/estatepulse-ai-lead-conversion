import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, DEFAULT_ROLES, PERMISSION_GROUPS, basePermissionOf } from './permissions';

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

  it('knows every permission of the catalog, with its module base', () => {
    const expected = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => [p.key, basePermissionOf(g)!] as const));
    expect(new Map(catalog)).toEqual(new Map(expected));
  });

  it('maps old keys only onto permissions that exist', () => {
    expect(map.length).toBeGreaterThan(0);
    for (const [, to] of map) expect(ALL_PERMISSIONS).toContain(to);
  });

  it('gives an old Agent role the default Agent permissions', () => {
    const agent = section("CROSS JOIN unnest(ARRAY['assistant.use'", ']::text[]) AS d("key")');
    const keys = [...agent.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);
    expect(new Set(keys)).toEqual(new Set(DEFAULT_ROLES.AGENT.permissions));
  });
});
