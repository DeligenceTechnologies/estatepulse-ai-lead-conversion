-- Every organization has its two default roles, as sign-up makes them (DEFAULT_ROLES in src/role/permissions.ts):
--   Owner: the system role, every permission (stored as none: it simply has them all).
--   Agent: works the leads assigned to them: the same pages as the owner's, showing only their own leads.
-- An office that lost one (deleted before it was protected) gets it back. Nothing that exists is changed:
-- a role already named alike is left as it is (ON CONFLICT), and RealtyVA's own staff organization,
-- known by its platform.admin role, is skipped.

INSERT INTO "roles" ("id", "organization_id", "name", "description", "permissions", "is_system", "created_at", "updated_at")
SELECT gen_random_uuid(), o."id", 'Owner', 'Full access to everything in the organization.', ARRAY[]::text[], true, now(), now()
FROM "organizations" o
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."organization_id" = o."id" AND r."is_system")
  AND NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."organization_id" = o."id" AND 'platform.admin' = ANY (r."permissions"))
ON CONFLICT ("organization_id", "name") DO NOTHING;

INSERT INTO "roles" ("id", "organization_id", "name", "description", "permissions", "is_system", "created_at", "updated_at")
SELECT gen_random_uuid(), o."id", 'Agent', 'Works the leads assigned to them.',
       ARRAY['assistant.use', 'dashboard.view', 'ai_usage.view', 'lead.view', 'lead.receive', 'call.view', 'conversation.view',
             'conversation.takeover', 'appointment.view', 'availability.view', 'availability.edit']::text[], false, now(), now()
FROM "organizations" o
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."organization_id" = o."id" AND NOT r."is_system" AND lower(btrim(r."name")) = 'agent')
  AND NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."organization_id" = o."id" AND 'platform.admin' = ANY (r."permissions"))
ON CONFLICT ("organization_id", "name") DO NOTHING;
