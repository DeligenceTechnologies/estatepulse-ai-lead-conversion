-- Moves every role saved with the old permission keys (lead.read, user.update, automation.read, ...)
-- to the new catalog (src/role/permissions.ts), so nobody loses access when the new keys go live.
--
--   1. Each old key becomes the new keys that open the same pages and actions it used to.
--      lead.read was "view all leads, calls and conversations", so it opens every whole-office view.
--   2. A role named Agent that is still on the old keys (lead assignment used to find agents by that
--      name, and their pages needed no permission) gets the default Agent permissions on top of what
--      it has, lead.receive included, so its members keep getting leads and keep their pages.
--   3. Any permission of a module brings that module's base (withBasePermissions), and keys that are
--      in neither catalog are dropped.
--
-- The Owner role (is_system, stored empty) and RealtyVA's platform.admin role are not touched.
-- Running it again changes nothing: a role already on the new keys maps onto itself.

WITH permission_map ("old_key", "new_key") AS (
  VALUES
  ('organization.read', 'organization.view'),
  ('organization.update', 'organization.view'),
  ('organization.update', 'organization.edit'),
  ('organization.update', 'organization.calendar'),
  ('organization.update', 'assistant.manage'),

  ('user.read', 'user.view'),
  ('user.update', 'user.edit'),

  ('role.read', 'role.view'),
  ('role.update', 'role.edit'),

  ('lead.read', 'lead.view'),
  ('lead.read', 'lead.view_all'),
  ('lead.read', 'dashboard.view'),
  ('lead.read', 'dashboard.view_all'),
  ('lead.read', 'call.view'),
  ('lead.read', 'call.view_all'),
  ('lead.read', 'conversation.view'),
  ('lead.read', 'conversation.view_all'),
  ('lead.read', 'appointment.view'),
  ('lead.read', 'appointment.view_all'),
  ('lead.read', 'duplicate.view'),
  ('lead.update', 'lead.create'),
  ('lead.update', 'lead.edit'),
  ('lead.update', 'lead.outreach'),
  ('lead.update', 'duplicate.merge'),
  ('lead.import', 'import.view'),
  ('lead.import', 'import.upload'),
  ('lead.import', 'import.approve'),

  ('integration.read', 'integration.view'),
  ('integration.update', 'integration.connect'),
  ('integration.update', 'integration.disconnect'),
  ('integration.update', 'integration.phone_numbers'),

  ('automation.read', 'call_assistant.view'),
  ('automation.read', 'followup.view'),
  ('automation.update', 'call_assistant.edit'),
  ('automation.update', 'followup.create'),
  ('automation.update', 'followup.edit'),
  ('automation.update', 'followup.delete'),

  ('billing.read', 'billing.view')
),
-- The new catalog, with each module's base permission (its first one).
permission_catalog ("key", "base") AS (
  VALUES
  ('assistant.use', 'assistant.use'), ('assistant.bulk', 'assistant.use'),
  ('assistant.crm_write', 'assistant.use'), ('assistant.manage', 'assistant.use'),
  ('dashboard.view', 'dashboard.view'), ('dashboard.view_all', 'dashboard.view'),
  ('call_assistant.view', 'call_assistant.view'), ('call_assistant.edit', 'call_assistant.view'),
  ('integration.view', 'integration.view'), ('integration.connect', 'integration.view'),
  ('integration.disconnect', 'integration.view'), ('integration.phone_numbers', 'integration.view'),
  ('lead.view', 'lead.view'), ('lead.view_all', 'lead.view'), ('lead.create', 'lead.view'),
  ('lead.edit', 'lead.view'), ('lead.assign', 'lead.view'), ('lead.outreach', 'lead.view'),
  ('lead.receive', 'lead.view'),
  ('followup.view', 'followup.view'), ('followup.create', 'followup.view'),
  ('followup.edit', 'followup.view'), ('followup.delete', 'followup.view'),
  ('import.view', 'import.view'), ('import.upload', 'import.view'), ('import.approve', 'import.view'),
  ('duplicate.view', 'duplicate.view'), ('duplicate.merge', 'duplicate.view'),
  ('call.view', 'call.view'), ('call.view_all', 'call.view'),
  ('conversation.view', 'conversation.view'), ('conversation.view_all', 'conversation.view'),
  ('conversation.takeover', 'conversation.view'),
  ('ai_usage.view', 'ai_usage.view'), ('ai_usage.view_all', 'ai_usage.view'),
  ('appointment.view', 'appointment.view'), ('appointment.view_all', 'appointment.view'),
  ('availability.view', 'availability.view'), ('availability.edit', 'availability.view'),
  ('billing.view', 'billing.view'), ('billing.manage', 'billing.view'),
  ('organization.view', 'organization.view'), ('organization.edit', 'organization.view'),
  ('organization.calendar', 'organization.view'), ('organization.delete', 'organization.view'),
  ('user.view', 'user.view'), ('user.create', 'user.view'), ('user.edit', 'user.view'), ('user.delete', 'user.view'),
  ('role.view', 'role.view'), ('role.create', 'role.view'), ('role.edit', 'role.view'), ('role.delete', 'role.view')
),
old_catalog ("key") AS (
  SELECT DISTINCT "old_key" FROM permission_map
  UNION VALUES ('assistant.use'), ('assistant.bulk'), ('assistant.crm_write'), ('billing.manage'),
               ('lead.assign'), ('user.create'), ('user.delete'), ('role.create'), ('role.delete')
),
editable AS (
  SELECT r."id", r."name", r."permissions",
         -- Still on the old catalog: every key it holds is an old one (or it holds none).
         NOT EXISTS (SELECT 1 FROM unnest(r."permissions") AS k("key") WHERE k."key" NOT IN (SELECT "key" FROM old_catalog)) AS "legacy"
  FROM "roles" r
  WHERE NOT r."is_system" AND NOT ('platform.admin' = ANY (r."permissions"))
),
wanted AS (
  -- Each held key, mapped when it is an old one, kept as it is otherwise.
  SELECT e."id", coalesce(m."new_key", k."key") AS "key"
  FROM editable e
  CROSS JOIN LATERAL unnest(e."permissions") AS k("key")
  LEFT JOIN permission_map m ON m."old_key" = k."key"
  UNION
  -- An Agent role still on the old keys: the default Agent permissions (DEFAULT_ROLES.AGENT) on top.
  SELECT e."id", d."key"
  FROM editable e
  CROSS JOIN unnest(ARRAY['assistant.use', 'dashboard.view', 'ai_usage.view', 'lead.view', 'lead.receive', 'call.view',
                          'conversation.view', 'conversation.takeover', 'appointment.view', 'availability.view',
                          'availability.edit']::text[]) AS d("key")
  WHERE e."legacy" AND lower(btrim(e."name")) = 'agent'
),
known AS (
  -- Known keys only, each with its module's base.
  SELECT w."id", c."key" FROM wanted w JOIN permission_catalog c ON c."key" = w."key"
  UNION
  SELECT w."id", c."base" FROM wanted w JOIN permission_catalog c ON c."key" = w."key"
),
result AS (
  SELECT e."id", coalesce(array_agg(k."key" ORDER BY k."key") FILTER (WHERE k."key" IS NOT NULL), ARRAY[]::text[]) AS "permissions"
  FROM editable e
  LEFT JOIN known k ON k."id" = e."id"
  GROUP BY e."id"
)
UPDATE "roles" r
SET "permissions" = res."permissions", "updated_at" = now()
FROM result res
WHERE r."id" = res."id"
  AND NOT (r."permissions" @> res."permissions" AND res."permissions" @> r."permissions");
