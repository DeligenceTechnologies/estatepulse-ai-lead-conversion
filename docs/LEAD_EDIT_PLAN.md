# Lead Manual Edit — Plan

> Status: built since (`backend/src/lead/lead-edit.service.ts`). Kept for reference.
>
> When this was written there was no way to edit a lead by hand, in the backend or the frontend.
> `manual-lead.service.ts` says so on purpose: _"an imported one is corrected where it came from and synced again"_.
> This plan says **where** editing goes and **how** it should work.

---

## 1. What can be edited, and what cannot

| ✅ In the edit form | ❌ NOT in the edit form (they have their own flows) |
|---|---|
| First name, Last name | Status → `PATCH /portal/:id/status` |
| Phone, Email | Temperature, Score → AI scoring |
| Location, Timeline | Consent → Consent Review |
| Min / Max budget, Bedrooms | DNC → opt-out flow |
| Financing status | Assigned agent → `PUT /:id/assignment` |
| Notes (`motivation`) | Time zone → `PUT /:id/timezone` |
| | `aiSummary`, `memorySummary` |

Putting status, consent or DNC in the edit form would get around their audit and compliance checks.

---

## 2. Backend — `PATCH /v1/leads/:leadId`

**Files:**
- `backend/src/lead/dto/update-lead.dto.ts`: a new DTO. Take the fields of `CreateLeadDto`, make them all optional, drop `consent` and `startOutreach`, and add `financingStatus`. Sending `null` clears a field.
- `backend/src/lead/lead-edit.service.ts`: a new service.
- `backend/src/lead/leads.controller.ts`: add the route.

```ts
@Patch(':leadId')
@RequirePermissions(PERMISSIONS.LEAD_UPDATE)
update(@CurrentAuth() auth, @Param('leadId', ParseUUIDPipe) leadId, @Body() body: UpdateLeadDto) {
  return this.leadEdits.update(auth, leadId, body);
}
```

**What the service does:**

1. **Find the lead:** use `where: { id, ...visibleLeads(auth) }`, so an agent who sees only assigned leads can edit only their own. No lead → `NOT_FOUND`.
2. **Validate:**
   - at least one of phone or email is left
   - `minBudget <= maxBudget`, checked together with the values already saved
3. **If the phone changed:**
   - parse it with `parsePhoneNumberFromString`. If it is not valid, return an error ("Start with the country code…").
   - update `normalizedPhone` and `phoneValid`.
   - if `reviewReasons` has `PHONE_UNPARSED_REASON`, remove it.
4. **If the email changed:** update `normalizedEmail` and `emailValid`.
5. **Run the DNC check again:** if the new phone is in `ContactSuppression`, or is the phone or email of a DNC lead, set `dncStatus=true` and `automationPaused=true`.
6. **In one transaction:**
   - `lead.update(...)`
   - `audit.record({ action: 'lead.updated', payload: { changed: { field: [old, new] } } })`
7. **After the transaction:**
   - `LeadStateService.quietly({ type: 'lead_edited', source: 'agent', … })` so it shows in the Activity timeline
   - if the phone changed, wake the calls and texts waiting in the queue, because the time zone comes from the phone. Make `LeadTimezoneService.wake()` reusable and call it.
   - `events.publish({ type: 'lead.updated' })` so the list refreshes
8. **Return:** the updated row, in the same shape `toLeadRow` gives.

**Clashes with sync:**
- **HubSpot:** `crm-sync.service.ts` does a three-way merge, so it treats a manual edit as a local change and flags a conflict instead of quietly overwriting it. That is fine.
- **Google Sheets / file import:** not checked yet. Before building, check whether syncing again overwrites the edit.
- **Webhook:** every submission makes a new lead, so there is no clash.
- **AI calls:** they only read the budget and location columns, never overwrite them.

---

## 3. Frontend — where the Edit buttons go

| # | Place | File | What to add | Priority |
|---|---|---|---|---|
| 1 | Lead detail header, Quick Actions (next to Assign) | `components/modals/LeadDetailModal.tsx` (~line 340) | an **"Edit lead"** button that opens the full form | P0 |
| 2 | Review banner, when the reason is a bad phone | `LeadDetailModal.tsx` (~line 487) | a **"Fix phone"** button, next to "Approve" | P0 |
| 3 | Time zone card, when it shows "No phone number" | `LeadDetailModal.tsx` (~line 530) | an **"Add phone"** link. The UI says "Add a phone number first", but there is nowhere to add one | P0 |
| 4 | Overview field cards (Budget, Location, Timeline, Bedrooms, Financing) | `LeadDetailModal.tsx` (~line 469) | a ✏️ pencil on each card, edited in place | P1 |
| 5 | Leads table, row actions (next to Call) | `components/views/LeadsView.tsx` (~line 797) | a ✏️ icon that opens the edit form | P1 |
| 6 | The agent's lead modal | `components/agent/AgentLeads.tsx` | a button like #1, for assigned leads only | P1 |
| 7 | Built-in qualification answers | `components/leads/LeadQualificationMemory.tsx` | edit them like custom answers, for the built-in questions (budget/timeline/location) too, through the same PATCH | P2 |

**Form:** instead of a new form, reuse `NewLeadModal.tsx` with `mode="edit"` and `initial={lead}`:
- hide the consent and start-outreach checkboxes in edit mode
- title "Edit lead", button "Save changes"
- send only the fields that changed
- after saving, refresh both the modal and the list

**API helper:** add `updateLead(leadId, patch)` in the same file as `createLead`.

---

## 4. Order of work

1. Backend PATCH: DTO, service, route
2. Frontend: `NewLeadModal` edit mode + header button (#1)
3. Phone fix buttons (#2, #3)
4. Inline pencil, table action, agent modal (#4, #5, #6)
5. Built-in qualification edit (#7)

## 5. What to check (manual testing)

- [ ] Change the phone to a DNC number → the lead becomes DNC and paused
- [ ] Fix a bad phone → the "phone unparsed" review reason goes away
- [ ] Clear both phone and email → an error
- [ ] An assigned-only agent edits someone else's lead → 404
- [ ] After an edit, the Activity timeline shows a `lead_edited` event with the old and new values
- [ ] Edit a HubSpot lead and sync → a conflict is flagged, nothing is overwritten
- [ ] Edit a Google Sheet lead and sync again → see whether the edit stays or is overwritten
