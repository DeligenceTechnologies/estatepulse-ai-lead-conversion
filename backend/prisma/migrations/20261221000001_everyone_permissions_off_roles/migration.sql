-- Every member now has their own pages whatever their roles (EVERYONE_PERMISSIONS in
-- src/role/permissions.ts): Ask RealtyVA, the Dashboard, Leads, Call and Chat History, AI Usage,
-- Appointments and Availability, each showing only their own leads and data. They are no longer
-- given by roles, so they come off every role that holds them; nobody loses anything, since everyone
-- has them now. Whole-office access (the view_all permissions) and lead.receive stay on the roles.
--
-- The Owner role (is_system, stored empty) and RealtyVA's platform.admin role are not touched.
-- Running it again changes nothing.

UPDATE "roles" r
SET "permissions" = ARRAY(
      SELECT k."key"
      FROM unnest(r."permissions") WITH ORDINALITY AS k("key", "n")
      WHERE k."key" NOT IN ('assistant.use', 'dashboard.view', 'ai_usage.view', 'lead.view', 'call.view',
                            'conversation.view', 'conversation.takeover', 'appointment.view',
                            'availability.view', 'availability.edit')
      ORDER BY k."n"
    ),
    "updated_at" = now()
WHERE NOT r."is_system"
  AND NOT ('platform.admin' = ANY (r."permissions"))
  AND r."permissions" && ARRAY['assistant.use', 'dashboard.view', 'ai_usage.view', 'lead.view', 'call.view',
                               'conversation.view', 'conversation.takeover', 'appointment.view',
                               'availability.view', 'availability.edit']::text[];

-- The default Agent role's description, where it is still the one sign-up wrote.
UPDATE "roles"
SET "description" = 'Gets leads and works only the leads assigned to them.', "updated_at" = now()
WHERE NOT "is_system" AND "name" = 'Agent' AND "description" = 'Works the leads assigned to them.';
