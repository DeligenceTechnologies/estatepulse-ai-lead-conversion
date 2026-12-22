-- Seeing the whole office, working leads (add, edit, assign, outreach) and Ask RealtyVA's bigger powers
-- are the Owner's alone now (OWNER_ONLY_PERMISSIONS), and every member but the Owner gets leads, so
-- lead.receive is retired: both come off every role. (The app already ignores them on a role.)
UPDATE "roles" r
SET "permissions" = ARRAY(
      SELECT k."key"
      FROM unnest(r."permissions") WITH ORDINALITY AS k("key", "n")
      WHERE k."key" NOT IN ('assistant.bulk', 'assistant.crm_write', 'assistant.manage', 'dashboard.view_all',
                            'lead.view_all', 'lead.create', 'lead.edit', 'lead.assign', 'lead.outreach',
                            'call.view_all', 'conversation.view_all', 'ai_usage.view_all',
                            'appointment.view_all', 'lead.receive')
      ORDER BY k."n"
    ),
    "updated_at" = now()
WHERE NOT r."is_system"
  AND NOT ('platform.admin' = ANY (r."permissions"))
  AND r."permissions" && ARRAY['assistant.bulk', 'assistant.crm_write', 'assistant.manage', 'dashboard.view_all',
                               'lead.view_all', 'lead.create', 'lead.edit', 'lead.assign', 'lead.outreach',
                               'call.view_all', 'conversation.view_all', 'ai_usage.view_all',
                               'appointment.view_all', 'lead.receive']::text[];
