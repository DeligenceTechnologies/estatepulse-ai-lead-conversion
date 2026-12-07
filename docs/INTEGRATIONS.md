# Integration Marketplace (Nango)

The **Integrations** page lists every provider in Nango's catalog. Each card
shows what the organization has connected and whether that provider can be
connected right now. Nango runs the consent screens, stores the credentials and
refreshes tokens. RealtyVA stores the Nango connection id and safe account
details only: no access token, refresh token or API key is ever written to our
database, logged, or sent to the browser.

## What "available" means

A provider is in one of four states. The backend works this out on every
request; the frontend has no list of its own.

| State | Meaning | Card shows |
|---|---|---|
| In Nango's catalog | `GET /providers` (Nango) lists it | Listed, "Not yet supported" |
| Configured in Nango | An integration exists for it in **our** Nango environment (`GET /integrations`), with `missing_fields` empty | — |
| Implemented by RealtyVA | An adapter exists in `backend/src/integrations/adapters/` | "Configuration required" until it is also configured |
| Connectable | Implemented **and** configured | "Ready to connect" |

The organization's accounts are counted on top: **Connected**, **N accounts**
or **Needs attention**.

### Current status (2026-11-26)

| Provider | Catalog | RealtyVA | What it does |
|---|---|---|---|
| Airtable | ✓ | **Fully supported, two-way** | You pick a base and a table, check the field mapping, and the table's rows are imported as leads. Lead changes made in RealtyVA are written back to the row. |
| HubSpot | ✓ | **Supported: contacts, two-way** | Contacts are imported as leads, and lead changes go back to the contact. Budget, bedrooms, timeline etc. can be mapped to your own contact properties. Companies and deals are not implemented yet. |
| Tally (`tally`) | ✓ | **Supported: form submissions, one-way** | The customer pastes a Tally API key in Nango's Connect UI, picks a form, and checks which question holds the name, email, phone, budget etc. Completed submissions are imported as leads; answers to other questions become custom fields. Read-only: nothing is written back to Tally. |
| Typeform (`typeform`) | ✓ | **Supported: form responses, one-way** | The customer signs in with Typeform (OAuth through Nango), picks a form, and checks which field holds the name, email, phone, budget etc. Contact-info blocks and hidden fields can be mapped too. Completed responses are imported as leads; other answers become custom fields. Read-only: nothing is written back to Typeform. |
| Google Sheets (`google-sheet`) | ✓ | **Supported: sheet rows, one-way** | The customer signs in with Google (OAuth through Nango), pastes the sheet link, picks the tab, and checks which column holds the name, email, phone, budget etc. Rows with an email or phone are imported as leads; other columns become custom fields. Read-only: nothing is written back to the sheet. |
| Google Forms (`google-forms`) | ✓ | **Supported: form responses, one-way** | The customer signs in with Google (OAuth through Nango), pastes the form's editor link, and checks which question holds the name, email, phone, budget etc. The email Google collects can be mapped too. Responses are imported as leads; other answers become custom fields. Read-only: nothing is written back to the form. |
| Jotform (`jotform`) | ✓ | **Supported: form submissions, one-way** | The customer connects with their Jotform API key (Nango Connect UI), picks a form, and checks which field holds the name, email, phone, budget etc. Full Name, Phone and Address blocks are understood. US, EU and HIPAA accounts are detected automatically. Read-only: nothing is written back to Jotform. |
| Cal.com (`cal-com-v2`) | ✓ | **Supported: scheduling calendar** | The customer enters their Cal.com API key in Nango's Connect UI, then picks their own calendar or a team. That account becomes the organization's calendar: availability, booking links, the AI assistant booking on live calls, and meeting sync all use it. |
| Calendly (`calendly`) | ✓ | **Supported: scheduling calendar** | The customer signs in with Calendly (OAuth through Nango) and confirms their Calendly organization. They must be an owner or admin of it. It then works exactly like Cal.com: availability, booking links, AI booking on live calls, and meeting sync. Nango refreshes the 2-hour tokens. |
| Cal.com (v1 / OAuth) | ✓ | Not supported | Use **Cal.com (v2)**. |
| Everything else | ✓ | Not supported | Listed so customers can see what is possible; cannot be connected. |

Whether a provider is **configured** depends on your Nango environment; the
page shows it live.

## Nango dashboard setup

1. **Create an environment** (production, plus one per developer or staging).
2. **API key → `NANGO_SECRET_KEY`.** Environment Settings → API Keys.
3. **Webhooks.**
   - In Environment Settings → Webhooks, set the URL to `${PUBLIC_API_URL}/webhooks/nango`.
   - Enable the *auth* webhooks: creation, override, refresh and deletion.
   - Enable *sync* webhooks too, if you use Nango syncs.
   - Copy the **signing key** to `NANGO_WEBHOOK_SIGNING_KEY`. It is not the API key: environments created after 2026-04-20 have a separate one. Without it every webhook is refused (HTTP 503).
4. **Integrations.** Add one integration per provider you want connectable.
   - The integration key can be anything. Using the provider name (`airtable`, `hubspot`) is simplest.
   - If one provider has several integrations, RealtyVA prefers the one whose key equals the provider name and has no missing fields.

   | Provider | Auth | Scopes the integration must request |
   |---|---|---|
   | Airtable | OAuth 2 | `schema.bases:read schema.bases:write data.records:read data.records:write user.email:read`. The write scopes are for two-way sync, adding columns from the mapping screen and filling them. They must all be enabled in the Airtable OAuth app; RealtyVA adds any missing one to the Nango integration before each connect. |
   | HubSpot | OAuth 2 | `oauth crm.objects.contacts.read`, plus **`crm.objects.contacts.write`** for two-way sync and **`crm.schemas.contacts.read`** for the optional field mapping |
   | Calendly | OAuth 2 (template **"Calendly"**, provider `calendly`) | No Nango scopes. Register an OAuth app in Calendly's developer portal with Nango's callback as its redirect URL, then paste its client id and secret into Nango. Webhooks for booking updates need a paid Calendly plan; without one, meetings sync every 5 minutes. |
   | Tally | API key (template **"Tally"**, provider `tally`) | None. Each customer creates a key at tally.so → Settings → API keys (`tly-…`) and pastes it into Connect UI. The key can see what its Tally user can see. Tally allows 100 requests/minute per key; a sync reads 500 submissions per request. |
   | Typeform | OAuth 2 (template **"Typeform"**, provider `typeform`) | `accounts:read forms:read responses:read offline`. Register an app at admin.typeform.com → Developer apps with Nango's callback as its redirect URL. `offline` is required: without it Typeform issues no refresh token, so Nango cannot renew the access token. Typeform allows 2 requests/second per account; a sync reads 1000 responses per request. |
   | Google Sheets | OAuth 2 (template **"Google Sheets"**, provider `google-sheet`) | `https://www.googleapis.com/auth/spreadsheets.readonly openid email`. Create an OAuth client (Web application) in Google Cloud Console with Nango's callback as its redirect URL, and enable the **Google Sheets API** on the project. `spreadsheets.readonly` is a *sensitive* scope: Google's app verification is needed before customers outside your organization can connect. No Drive scope is requested (the owner pastes the link instead of browsing files). Google allows 60 reads/minute per user; a sync reads 2000 rows per request. |
   | Google Forms | OAuth 2 (template **"Google Forms"**, provider `google-forms`) | `https://www.googleapis.com/auth/forms.body.readonly https://www.googleapis.com/auth/forms.responses.readonly openid email`. Use a Google Cloud OAuth client (Web application) with Nango's callback as its redirect URL (it can be the same client as Google Sheets), and enable the **Google Forms API** on the project: without it every call is a 403. Both Forms scopes are *sensitive*: Google's app verification is needed before customers outside your organization can connect. No Drive scope is requested (the owner pastes the link instead of browsing forms). |
   | Gmail | OAuth 2 (template **"Gmail"**, provider `google-mail`) | `https://www.googleapis.com/auth/gmail.modify` (read and send; never a permanent delete). Use the Google Cloud OAuth client (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` cover it), enable the **Gmail API** on its project, and add the scope on the consent screen. *Restricted* scope: customers outside your Workspace need Google app verification and a yearly security assessment (CASA); until then only listed test users can connect. Ask RealtyVA uses the mailbox (`email_search`, `email_read`, `email_send`; every send is approved on a card) for the person who connected it and for users with `integration.update`. Lead import is optional: pick a label (plus a Gmail search) and each email there becomes a lead (body Name/Email/Phone lines, else Reply-To, else sender). First run reads 7–90 days, later runs only new mail, a full re-read daily. A mailbox connected before the scope change must reconnect to send. |
   | Jotform | API key (template **"Jotform"**, provider `jotform`) | Nothing to register: no OAuth app. Add the integration (Manage Nango or the dashboard); each customer pastes their own key from jotform.com → Settings → API (a **Read Access** key is enough). Jotform limits API calls per account per **day** by plan (1,000 on Starter): a sync run costs 2 calls + 1 per 1,000 submissions, so keep `INTEGRATION_SYNC_INTERVAL_SECONDS` at 600 or more for free accounts. |
| Cal.com | API key (template **"Cal.com (v2)"**, provider `cal-com-v2`) | None. No OAuth app: each customer pastes their own Cal.com API key into Connect UI. To book for a team, the key's owner must be an owner or admin of that team. |

   For each OAuth provider, create an OAuth app in that provider's developer
   console. Set its redirect URL to Nango's callback (`https://api.nango.dev/oauth/callback`,
   or `<NANGO_HOST>/oauth/callback` for a self-hosted Nango, e.g. `https://nango.realtyva.ai/oauth/callback`).
   Then paste the client id and secret into the Nango integration.

### Self-hosted Nango

RealtyVA runs its own Nango: API `https://nango.realtyva.ai`, Connect UI
`https://connect.nango.realtyva.ai`. Set `NANGO_HOST` and `NANGO_CONNECT_UI_URL` to those,
and take `NANGO_SECRET_KEY` and `NANGO_WEBHOOK_SIGNING_KEY` from the **self-hosted** dashboard:
Nango Cloud keys are refused there (`unknown_account`). Every OAuth app's redirect URL must be
`https://nango.realtyva.ai/oauth/callback`. Connections made on Nango Cloud do not exist on the
self-hosted instance: their owners are asked to reconnect.

## Environment variables (backend)

| Variable | Required | Purpose |
|---|---|---|
| `NANGO_SECRET_KEY` | for connecting | Nango environment API key. Unset: the page lists the supported integrations as "configuration required" and nothing connects. |
| `NANGO_WEBHOOK_SIGNING_KEY` | for webhooks | Verifies `X-Nango-Hmac-Sha256`. |
| `NANGO_HOST` | self-hosted only | Nango API URL. It is also sent to the browser for Connect UI; it is not a secret. |
| `NANGO_CONNECT_UI_URL` | self-hosted only | Connect UI URL. |
| `INTEGRATION_WORKER_ENABLED` | no (true) | Runs the import worker on this instance. |
| `INTEGRATION_WORKER_CONCURRENCY` | no (2) | Imports processed at once. |
| `INTEGRATION_SYNC_MAX_RECORDS` | no (20000) | Records read per sync at most. The run is marked truncated if the limit is hit. |
| `INTEGRATION_ENCRYPTION_KEY` | for custom email | 32 bytes, base64 (`openssl rand -base64 32`). Seals custom-email logins. Changing it makes every stored login unreadable: those accounts ask for "Update login". |
| `CUSTOM_EMAIL_ALLOW_PRIVATE_HOSTS` | no (false) | **Development only.** Allows mail servers on private/loopback addresses and any port (a local GreenMail or Mailpit). Never set it in production: it would let users probe the internal network. |

The browser receives a Nango **connect session token** only. It is short-lived
and limited to one integration.

## Database

The migration is `backend/prisma/migrations/20261126000002_integration_connections`.
It is **additive**: three tables, three enums, and a partial unique index. Nothing
existing is changed.

- `integration_connections` holds one row per connected account.
  - `nango_connection_id` is unique.
  - Nothing is unique on (organization, provider), so an organization can connect any number of accounts of one provider.
  - It also stores the account name, email and id, safe metadata, provider settings (e.g. the Airtable base, table and field map), the lead source, the last sync, and the last error.
- `integration_sync_runs` holds one row per sync (status, counts, error).
  - `integration_sync_runs_one_active` allows one queued or running sync per connection.
- `integration_records` maps each external record id to the lead it became, plus a content hash. This makes re-syncs idempotent.

Apply it with:

```bash
cd backend
npx prisma migrate deploy   # production / any DB tracked by _prisma_migrations
npx prisma generate
```

It applies cleanly after `20261126000001_remove_integrations`.

Two-way sync adds `20261126000003_integration_two_way_sync`, also **additive**:
`write_back_enabled` / `write_back_error(_at)` on `integration_connections`, and
`sync_state`, `local_checked_at`, `pushed_at`, `push_error(_at)` (plus one index)
on `integration_records`. Existing accounts keep write-back **off** until an
owner switches it on; accounts connected after it is applied start with it on.

## How connecting works

1. **Connect.** The person clicks Connect.
   - The browser calls `POST /api/integrations/:providerId/connect`.
   - The server checks the provider is connectable.
   - It then creates a Nango connect session, limited to that integration and tagged with `organization_id` and `end_user_id` taken from the session. Nothing comes from the request body.
2. **Authorize.** The browser opens Nango's Connect UI with the session token, and the person authorizes.
3. **Confirm.** On Connect UI's `connect` event, the browser sends `POST /api/integrations/connections/confirm { providerConfigKey, connectionId }`. The server:
   - reads the connection from Nango;
   - refuses it unless its tags name the caller's organization (a connection id from the browser is never trusted on its own);
   - reads the account identity;
   - creates the row and a lead source;
   - writes an audit entry.
4. **Webhook backup.** Nango's `creation` webhook does the same linking. If the tab closed before step 3, the connection still appears. Both paths are idempotent.
5. **Import.**
   - HubSpot starts importing right away.
   - Airtable waits for the base, table and field-map setup, then imports.
   - Tally waits for the form and question-map setup, then imports.
   - Typeform waits for the form and field-map setup, then imports.
   - Google Sheets waits for the sheet, tab and column-map setup, then imports.
   - Google Forms waits for the form link and question-map setup, then imports.
   - Jotform waits for the form and field-map setup, then imports.

Connecting another account repeats this flow and never touches the existing accounts.

**Reconnect.** `POST /connections/:id/reconnect` gives a Nango reconnect session for the same connection id. Confirming it restores the row to `connected`.

**Disconnect.**
- `POST /connections/:id/disconnect` deletes the connection in Nango first. If Nango cannot be reached, nothing changes locally.
- On success the row is marked `disconnected`, queued syncs are cancelled and the lead source is archived.
- **Imported leads stay.**

### Connection states

| State | Meaning |
|---|---|
| `connected` | Working. |
| `reauth_required` | Nango failed to refresh the grant (webhook), the provider rejected the token, or the connection was deleted in Nango. Shows **Reconnect**. |
| `error` | Our side is misconfigured for it. |
| `disconnected` | Removed by the organization. |

The UI also shows **Setup needed**, **Sync queued**, **Syncing**, the last sync
result, and the provider-level states listed above.

## API

All of these are under `/api`. They need a session plus `integration.read` (GET)
or `integration.update` (everything else), and they are always scoped to the
session's organization.

| Method | Path | |
|---|---|---|
| GET | `/integrations/providers?search=&category=&status=all\|connected\|not_connected\|supported&limit=&offset=` | Catalog with readiness, category facets and counts |
| GET | `/integrations/providers/:providerId` | Details, features, required scopes, missing Nango fields, the org's accounts |
| POST | `/integrations/:providerId/connect` | Connect session `{ sessionToken, expiresAt, providerConfigKey, apiURL, baseURL }` |
| POST | `/integrations/connections/confirm` | Link the connection Connect UI reported (verified with Nango) |
| GET | `/integrations/connections?provider=&status=&includeDisconnected=` | The org's accounts |
| GET | `/integrations/connections/:id` | One account |
| POST | `/integrations/connections/:id/reconnect` | Reconnect session |
| POST | `/integrations/connections/:id/disconnect` | Disconnect |
| GET | `/integrations/connections/:id/resources?kind=&parentId=` | Setup choices (Airtable: `bases`, `tables`) |
| POST | `/integrations/connections/:id/resources` | Creates something in the provider from setup. Airtable: `{ kind: "columns", input: { baseId, tableId, columns: [{ target, name, type?, defaultValue?, currencySymbol? }] } }` adds columns and returns the refreshed table. `{ kind: "export_columns", input: { baseId, tableId, keys } }` adds columns for extra lead fields (see below) |
| PATCH | `/integrations/connections/:id/settings` | Save setup `{ settings }`, validated against the provider |
| POST | `/integrations/connections/:id/sync` | Queue a sync (202). Returns the active run if one is already queued or running. |
| GET | `/integrations/connections/:id/sync-runs` | Recent runs |
| PATCH | `/integrations/connections/:id/write-back` | Two-way sync on or off `{ enabled }`. Turning it on queues a sync so every linked record gets its base. |
| POST | `/webhooks/nango` (root, public, HMAC) | Nango webhooks |

## Syncs

- **Queue.** Syncs run on the `integration-sync` BullMQ queue. It is registered in `QueueModule` and uses the shared Redis and `QUEUE_PREFIX`. An HTTP request never waits on a provider.
- **Duplicate prevention.** The partial unique index allows one active run per connection. The job id is the run id. The worker skips a run that is no longer queued or running.
- **Retries.** 5 attempts with exponential backoff starting at 1 minute.
  - **Rate limited:** the job is delayed by `Retry-After` without spending an attempt. Nango's proxy also retries 429s and 5xx three times first.
  - **Revoked grant:** the connection becomes `reauth_required` and the run fails at once.
  - **Setup problem** (table deleted, bad mapping): the run fails at once with the reason.
- **Idempotency.**
  - An unchanged record (same content hash) costs no writes.
  - A new or changed record goes through `LeadIntakeService`, so a person already in RealtyVA is attached to that lead: blanks are filled and nothing is overwritten. They are never duplicated.
  - One bad record is counted as failed; it never sinks the run.
- **Lead safety.** A new imported lead is created `consent pending`, **paused**, and held for review ("Imported from <Provider> — awaiting owner approval"). The provider gives no consent for RealtyVA to call or text anyone, so an owner approves before outreach.
- **Automatic sync.** `INTEGRATION_SYNC_INTERVAL_SECONDS` (0 or unset = off) queues a sync of every connected, set-up account whose last sync ended at least that many seconds ago.
  - Accounts with a sync already running are skipped.
  - A failed account waits at least 5 minutes before the timer tries again.
  - Timer runs that find nothing new are not kept as run rows, not audited and not logged.
- **Stuck runs.** A run left `running` for 2 hours is released when the next sync is requested.

## Two-way sync

Airtable and HubSpot sync both ways. It is controlled per account by the **Two-way sync** switch on the Integrations page.

- **Base per field.** Every linked record keeps the last agreed value of each synced field, separately for each side (`integration_records.sync_state`). A side has changed a field when its value differs from its own base. The rules are pure functions in `backend/src/integrations/sync/two-way.ts`:
  - Changed only in the provider: the lead takes the new value.
  - Changed only in RealtyVA: the value is written to the provider.
  - Changed on both sides: **RealtyVA wins**, and its value is written back.
  - Emptied in the provider (cells cleared, rows wiped): **ignored**. A blank there never erases a lead's value; a value typed in later is taken as usual.
  - First time a record is linked: nothing is overwritten on either side. Only blanks on the lead are filled, as one-way import always did.
  - Formatting-only differences are not changes: email case, phone punctuation, and money below a cent.
- **Fields.**
  - Airtable: every mapped column. Formula, lookup, rollup, date and other read-only column types are never written. A full-name column is rebuilt from first + last name.
  - **Send leads to Airtable** (`sync/lead-mirror.service.ts`): every RealtyVA lead, from any source or the sources picked, becomes a row in a chosen table (the mapped one or another), and the row follows the lead. Set up per account under "Send leads": where, which leads (all or picked sources, with or without existing leads), and which fields (core fields + extra fields; missing columns are added on save). Links are `integration_records` with object type `airtable-out:<table>`. Leads that came from that same table are never sent back. A job per connection (`IntegrationSyncJob.Mirror`) is queued by lead events and by a sweep every minute. It creates rows in batches of 10 (never retried blindly, so no duplicate rows) and rewrites rows whose lead changed. A refused row is marked and retried after an hour; no write access pauses sending with the reason. API: `GET/PATCH /integrations/connections/:id/lead-push`.
  - Airtable can also receive **extra lead fields** one way (status, temperature, score, AI summary, agent, source, dates, UTM, RealtyVA link; `sync/lead-export.ts`). "More lead fields" on the mapping screen adds their columns in one click. Every sync compares each linked row with its lead and writes only the cells that differ (`sync/lead-export.service.ts`, batches of 10). These columns are never imported back.
  - Airtable columns added from the mapping screen start empty. After the save, the next sync ends by filling them once (`settings.pendingFill`, `sync/column-fill.service.ts`): each empty cell gets the linked lead's value, else the column's default value. Cells that hold something are never touched. Rows linked later count an empty cell there as "not set yet", so two-way sync fills it from the lead.
  - HubSpot: first and last name, email, phone (written to `mobilephone` if the number came from there, otherwise `phone`), and Message as motivation. Optionally, budget, bedrooms, timeline, location and motivation can be mapped to the portal's own writable properties ("Map fields").
- **When RealtyVA writes.** Writes are push jobs on the `integration-sync` queue. Each record has one pending job at a time, and edits within 5 s are coalesced. Jobs are queued two ways:
  - A `lead.updated` event (an edit in the app, a merge) queues within seconds.
  - A sweep every 2 minutes catches every other change, such as the AI assistant updating a lead during a call. It compares `leads.updated_at` with `local_checked_at`.

  An unchanged lead costs one database read, never an API call.
- **Never reverting.** A page read before our own write reached the provider is not merged (`pushed_at` is newer than the page read). Merges and writes lock the record row.
- **Failures never lose a change.** The base moves only after the provider accepted the write.
  - 403, no write access: write-back pauses for that account. The account shows which scope to add. Reconnecting, or switching it on again, resumes it.
  - 404 (record deleted) or 422 (value refused): shown on the record. The change stays in RealtyVA and is retried when the lead changes again, or after an hour.
  - Revoked grant: the account becomes `reauth_required`.
  - Rate limits and outages: retried by the queue.
- **Existing connections must reconnect** once the write scopes are added in Nango, because a grant only holds the scopes it was approved with. Until then, the first write pauses write-back with that message.

## Webhooks

- **Verification.** Each delivery is checked with `Nango#verifyIncomingWebhookRequest`: HMAC-SHA256 of the raw body, keyed with the signing key.
- **Deduplication.** A delivery is remembered in Redis by its body hash for 48 hours, so redeliveries are processed once. A processing failure forgets it, so Nango's retry is processed.
- **Organization.** For an existing connection, the organization always comes from our row, looked up by Nango connection id. For `creation`, it comes from the server-written tags, re-read through Nango's API.

| Event | Effect |
|---|---|
| `auth` creation / override (success) | Link or update the connection |
| `auth` refresh (failure) | `reauth_required` |
| `auth` refresh (success) | Back to `connected` |
| `auth` deletion | `reauth_required` ("removed from Nango"). A no-op if we disconnected it ourselves. |
| `sync` (success, records changed) | Queue a RealtyVA sync |

## Tally

- **Setup.** Choose a form (blank forms are hidden), then map questions to lead fields. Mapping uses Tally's question ids, so renaming a question in Tally keeps it mapped. Email and phone blocks are matched automatically; other fields are guessed from question titles. Email or phone must be mapped.
- **What is imported.** Only completed submissions (`filter=completed`); partial ones are skipped. Each submission is one record (`tally:<formId>`, external id = submission id), so a re-sync costs no writes for submissions already imported.
- **Answers.** Tally does not document the answer shape per question type, so the adapter takes a plain string/number answer as is, otherwise Tally's `formattedAnswer`, otherwise the text inside arrays/objects. Budget answers that are ranges ("50L – 75L") are not guessed as a number; they stay in the custom fields only if unmapped. File uploads, signatures and payments are not kept.
- **Errors.** A deleted form, or one the key can no longer see (404), fails the run with "choose another form". A revoked key (401) marks the account `reauth_required`. A mapped question that was deleted just leaves that lead field empty (logged).
- **No webhooks yet.** Submissions arrive with the manual **Sync** or the `INTEGRATION_SYNC_INTERVAL_SECONDS` timer. Tally's own webhooks could be added later for real-time leads.

## Typeform

- **Setup.** Choose a form, then map fields to lead fields. The setup screen is shared with Tally (`TallySetup.tsx` → `TypeformSetup`). Blocks (`group`, `contact_info`, `address`, `matrix`) are flattened into their inner fields, titled "Block · Field"; statements are skipped. Hidden fields are offered as `hidden:<name>`, so a `utm_source` on the form URL can be kept or mapped. Email and phone fields are matched automatically; others are guessed from titles. Email or phone must be mapped.
- **What is imported.** Only completed responses (`response_type=completed`, and `submitted_at` set). Each response is one record (`typeform:<formId>`, external id = `response_id`). Responses are read newest first and paged with `before=<token>` until a short page. The quiz score, when the form has one, is kept as a custom field.
- **Answers.** Typeform names the answer's value key in `answer.type` (`text`, `email`, `choice`, `choices`, `number`…); choice answers use the label, or the "Other" text. Budget ranges are not guessed as a number. File uploads and payments are not kept.
- **Errors.** A deleted form, or one the account can no longer see (404), fails the run with "choose another form". A revoked grant marks the account `reauth_required`. A mapped field that was deleted just leaves that lead field empty (logged).
- **EU data centre.** Nango's `typeform` provider calls `api.typeform.com`. Accounts on Typeform's EU data centre (`api.eu.typeform.com`) are not supported yet.
- **No webhooks yet.** Responses arrive with the manual **Sync** or the `INTEGRATION_SYNC_INTERVAL_SECONDS` timer.

## Google Sheets

- **Setup.** Paste the sheet link (or its id), choose the tab, then map columns to lead fields. Row 1 is the header. Columns are identified by their header text, so moving a column keeps its mapping and renaming its header loses it. Repeated headers become "Notes (2)" and so on; blank headers are skipped. The tab is stored by its numeric `sheetId`, so renaming the tab is fine. Email or phone must be mapped.
- **Row identity.** A sheet has no row ids, and row numbers change when the sheet is sorted or a row is inserted. So each row is keyed by its email (lowercased), else its phone (digits only): `google-sheets:<spreadsheetId>:<sheetId>`, external id `email:…` / `phone:…`. Rows with neither are skipped. If the same person appears twice on one page, the first row wins. Changing a row's email in the sheet makes it a new record (the importer still attaches it to the existing lead by phone/email).
- **What is imported.** Values as the owner sees them (`FORMATTED_VALUE`), so a phone typed as text keeps its "+". Pages of 2000 rows until the tab's row count; blank rows mid-sheet do not end the run. Budget ranges are not guessed as a number.
- **Errors.** 404: "check the link". 403: "share the sheet with this Google account". A deleted tab, or email and phone headers both renamed, fails the run with "check the mapping". A revoked grant marks the account `reauth_required`.
- **Not done yet.** No write-back (it would need finding the row by its email/phone on every write, and the `spreadsheets` write scope). No real-time import: rows arrive with **Sync** or the `INTEGRATION_SYNC_INTERVAL_SECONDS` timer.

## Managing Nango from the app (Manage Nango)

Platform operators can add, edit and delete the integrations of our Nango environment from **Integrations → Manage Nango**, without opening the Nango dashboard (`backend/src/integrations/nango-admin`, `NangoAdminModal.tsx`).

- **Who.** A Nango integration is shared by every organization, so this is never granted by an organization role. The caller needs `integration.update` **and** an email listed in `NANGO_ADMIN_EMAILS` (comma-separated; unset = nobody). The button is hidden for everyone else, and every API call checks again.
- **Add.** Search Nango's catalog ("google sheet" finds `google-sheet`), pick a provider, copy the OAuth callback URL into the provider's OAuth app, paste its client ID/secret, and **Add to Nango**. The key defaults to the provider name (the one the marketplace prefers). Scopes are pre-filled with the adapter's `requiredScopes` for providers RealtyVA supports. GitHub-App style providers take app ID / link / private key; API-key and basic-auth providers take nothing (customers enter their own key when connecting).
- **Edit.** Display name, client ID, scopes, app fields. Secrets are write-only: the API never returns a client secret or private key; leaving it blank keeps the stored one (the server reads it from Nango and sends it back with the change).
- **Delete.** Confirmed by typing the key. Nango deletes every connection made through the integration, so when organizations still use it the server refuses unless `force=true` (the UI asks for this explicitly and shows how many accounts are affected); those accounts are then flagged `reauth_required` with an explanation.
- **Audit.** `nango.integration_created`, `nango.integration_updated` (which fields changed, never values of secrets), `nango.integration_deleted`.

### OAuth keys from the .env

Put each OAuth app's keys in the backend `.env` once: `<PROVIDER>_CLIENT_ID` / `<PROVIDER>_CLIENT_SECRET` (optional `<PROVIDER>_SCOPES`), PROVIDER being the Nango provider name in capitals with `-` → `_` (`google-sheet` → `GOOGLE_SHEET`). Every Google provider falls back to `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.

- **Only OAuth providers** (Google, HubSpot, Calendly, Airtable, Typeform…) need keys in the .env. API-key providers (Tally, Jotform, Cal.com…) need none: each customer types their own key in Nango's Connect window.
- **At startup** Nango is made to match the .env for every supported provider: a missing integration is created (key = provider name, scopes = the adapter's; API-key providers with no credentials), and an OAuth integration whose stored client ID or secret differs from the .env is updated. The .env always wins, so rotating a secret is "edit .env, restart". The log lists what is ready and which variables are still missing. `NANGO_AUTO_SETUP=false` turns this off.
- **Manage Nango → Add** hides the credential fields when the .env has them; typed values still win.
- **Edit → Use .env keys** pushes the .env keys to an existing integration (flagged ".env differs" when the stored client ID is not the .env one).
- The values never reach a browser; only whether they exist and the variable names.

## Jotform

- **Connect.** API-key auth: the customer pastes their Jotform API key in Nango's Connect UI. Nango sends it as the `APIKEY` header; this server never sees it.
- **Regions.** Nango's `jotform` provider always calls `api.jotform.com`, but EU and HIPAA accounts only answer at `eu-api.jotform.com` / `hipaa-api.jotform.com`. The adapter tries `/user` on US, then EU, then HIPAA, and uses the first host that accepts the key (through Nango's `baseUrlOverride`, same key). The region is remembered per connection and saved with the settings. A key no host accepts is treated as revoked (`reauth_required`).
- **Setup.** Shared form setup screen (`TallySetup.tsx` → `JotformSetup`). Forms in the trash are hidden. Mapping uses Jotform's question id (`qid`), so renaming a field keeps it mapped. Email, Phone, Full Name and Address blocks are matched automatically; others are guessed from labels (HTML in labels is stripped). Email or phone must be mapped.
- **Answers.** Full Name fills first and last name directly from its parts. Phone uses `answer.full` (keeps the country code) before `prettyFormat`. Address becomes "line 1, city, state, postal, country". Checkboxes are joined with ", ". Budget ranges are not guessed as a number. File uploads, signatures and payment fields are not kept. Hidden fields (`utm_source`…) are offered like any field.
- **What is imported.** Submissions with status `ACTIVE` or `OVERQUOTA`; trashed (`DELETED`) ones are skipped. Each is one record (`jotform:<formId>`, external id = submission id). Pages of 1000, newest first, by `offset` until a short page. Jotform's `limit-left` is logged when under 100 calls.
- **Errors.** Jotform sometimes answers HTTP 200 with an error in `responseCode`; it is treated like the HTTP status (401/403 → reauth, 429 → rate limited, 404 → "choose another form").
- **Not done yet.** No real-time import: Jotform webhooks (`POST /form/{id}/webhooks`) could be added later.

## Google Forms

- **Setup.** Paste the form's **editor** link (`docs.google.com/forms/d/<id>/edit`) or its id, then map questions to lead fields. The responder link (`/forms/d/e/…/viewform`, `forms.gle/…`) carries a different id the Forms API rejects; it is refused with a hint, in the browser and again on the server. Mapping uses the Forms API `questionId`, so renaming a question keeps it mapped. A grid's rows are offered one per row ("Grid · Row"). When the form collects email addresses, Google's collected email is offered as `respondent:email` and is the email fallback suggestion. Email or phone must be mapped.
- **Access.** Google returns responses only to the form's owner and editors, so the connected account must be one of them (403 → "add this account as an editor").
- **What is imported.** Every response (`forms.responses.list`, 5000 per page, `nextPageToken` until none). Each response is one record (`google-forms:<formId>`, external id = `responseId`). Google has no ordering guarantee and an edited response keeps its id, so every run reads all responses; unchanged ones cost no writes, edited ones update the lead. The quiz score and the original submission time (`createTime`) are kept as custom fields.
- **Answers.** All answers are text (`textAnswers.answers[].value`); checkbox answers are joined with ", ". Budget ranges are not guessed as a number. File uploads are not kept (they are Drive file ids).
- **Errors.** 400/404: "check the link". 403: not an editor, or the Forms API is not enabled on the Google Cloud project. Mapped email and phone questions both deleted fails the run with "check the mapping"; other deleted questions just leave that lead field empty (logged). A revoked grant marks the account `reauth_required`.
- **Not done yet.** No real-time import (Forms API watches need a Cloud Pub/Sub topic): responses arrive with **Sync** or the `INTEGRATION_SYNC_INTERVAL_SECONDS` timer.

## Custom email (IMAP/SMTP)

Any mailbox with IMAP and SMTP: cPanel/Roundcube hosting, Zoho Mail, Outlook.com,
Yahoo, Fastmail and others. **Not through Nango**: Nango only proxies HTTP APIs,
and IMAP/SMTP are raw TCP protocols. RealtyVA connects directly (`imapflow` for IMAP,
`nodemailer` for SMTP) and the provider is listed as `custom-email` with
`connectMode: 'credentials'`, so Connect opens RealtyVA's own login form instead of
Connect UI. Nothing to set up in the Nango dashboard; only `INTEGRATION_ENCRYPTION_KEY`.

- **Connect**: the owner types only the address and password. The backend finds the
  servers itself (`adapters/custom-email/mail-discovery.ts`), first answer wins:
  1. well-known providers by domain (Yahoo, iCloud, Zoho, Outlook.com…);
  2. by MX (Google Workspace, Microsoft 365, Zoho custom domains);
  3. the domain's autoconfig file (`autoconfig.<domain>`, `/.well-known/autoconfig`);
  4. SRV records (RFC 6186);
  5. TLS probes, with the certificate checked, of `mail.`/`imap.`/`smtp.<domain>`, the
     domain, the MX hosts and the **reverse-DNS names of the MX addresses**. That last
     source finds cPanel/VPS hosting whose `mail.<domain>` sits behind Cloudflare
     (e.g. `vps123.inmotionhosting.com`).

  All probes go through the private-address guard and use mail ports only, with 4 s
  timeouts. The domain is never sent to a third-party lookup service. The form shows
  server settings only when discovery fails or the server can't be reached
  (`INTEGRATION_LOGIN_NOT_FOUND`, `_UNREACHABLE`, `_TLS_FAILED`); servers typed there
  always win. `POST /integrations/custom-email/direct/test`
  checks a login without storing it; `.../direct/connect` logs in to **both** IMAP and SMTP,
  then stores the login sealed (AES-256-GCM, AAD bound to org + row) in
  `integration_connections.credentials`. The row's `nango_connection_id` is a synthetic
  `direct_<uuid>`; reconcile and webhooks never touch it. One address per organization.
- **Update login** (`PUT /integrations/connections/:id/login`): new password or servers; an
  empty password keeps the stored one. A refused login during a sync or a setup call marks
  the account `reauth_required` with the server's reason.
- **Disconnect** wipes the stored login. Leads stay.
- **Ask RealtyVA** uses it exactly like Gmail (`email_search`, `email_read`, `email_send`,
  same access rule, every send approved on a card). Search takes the Gmail-style subset
  `from: to: cc: subject: newer_than: older_than: after: before: is:unread|read|starred in:sent|<folder>`
  plus words; anything else (`has:attachment`, `OR`) is reported back as ignored. IMAP
  sessions are read-only (nothing is marked read). A reply threads with `In-Reply-To` /
  `References`, and the sent message is also appended to the Sent folder, because most
  hosts don't file SMTP-sent mail on their own (best effort: a failed append never fails the send).
- **Lead import** (optional): pick a folder (+ search), parsed by the same rules as Gmail.
  Incremental by IMAP UID; a UIDVALIDITY change re-reads the window, and records are keyed by
  the Message-ID header, so that never duplicates a lead.
- **Safety**: the host is resolved once and refused if any address is private, loopback,
  link-local or reserved; the connection then goes to that checked IP (TLS still verifies the
  host name), so DNS rebinding cannot reach internal services. Only ports 993/143 (IMAP) and
  465/587/25/2525 (SMTP) are accepted. 20 login attempts per organization per 10 minutes.
- **Certificates**: TLS certificates are always verified. Shared cPanel hosts often have a
  certificate for the server's own name (`server123.host.com`), not `mail.<domain>`: use the
  name cPanel shows under Email Accounts → Connect Devices.
- **Passwords**: cPanel/Roundcube mailboxes use the normal webmail password. Only mailboxes with two-step sign-in (Yahoo, Zoho, iCloud) need an app password. Outlook / Microsoft 365 may not allow password (basic) sign-in for IMAP at all.

## Cal.com, Calendly and the calendar module

Neither is imported as leads. Both are handled the same way (`CalendarAdapterBase`).
Cal.com is described below; Calendly differs only in where the credential comes
from: an OAuth access token instead of an API key.

- **Tokens.** The cached token is never used within 5 minutes of its expiry.
  If Calendly still refuses one, the calendar module asks Nango to force a
  refresh and retries the call once. Only if that also fails is the calendar
  parked for reconnecting. A refresh that Nango itself cannot do
  (`failed_to_refresh` / `invalid_credentials`) counts as "reconnect".
- **Workspace.** A Calendly account books into its current Calendly
  organization. Its user must be an owner or admin of that organization.
- **Revocation on disconnect.** Nango deletes the tokens. RealtyVA no longer
  holds the OAuth client secret, so it does not call Calendly's revoke endpoint.
  The access token expires on its own within two hours.

Cal.com is not imported as leads. It hands its connection to the calendar
module, which already does availability, booking, the AI's in-call booking tool,
meeting sync and Cal.com webhooks.

- **Credentials.** The `calendar_connections` row stores only a reference to the
  Nango connection (`nango:v1:[providerConfigKey, connectionId]`), never the key.
  The calendar module reads the key from Nango when it calls Cal.com and keeps it
  in memory for at most a minute. Because nothing is sealed, this path works
  without `INTEGRATION_ENCRYPTION_KEY`. Cal.com booking webhooks still need that
  key; without it, availability syncs every 5 minutes instead.
- **One calendar per organization.** Several Cal.com accounts can be connected,
  but choosing a calendar on one makes it the one in use. Any other Cal.com
  account goes back to "Set up", and a Calendly in use is switched off (kept,
  not deleted).
- **Broken key.** If Cal.com rejects the key, or the connection disappears from
  Nango, booking pauses, the account shows **Reconnect** on the Integrations
  page, and the owner gets the usual "connection broken" email, linking to
  `/integrations`. Reconnecting resumes booking after a fresh sync.
- **Disconnect.**
  - On the Integrations page: removes the Cal.com webhook (while the key still
    works), deletes the connection in Nango, then removes the calendar and its
    synced data.
  - In Settings → Calendar: removes the calendar only. The Cal.com account stays
    connected and goes back to "Set up".

## Adding a provider

1. **Write the adapter.** Create `backend/src/integrations/adapters/<provider>/<provider>.adapter.ts`, implementing `IntegrationAdapter`:
   - `provider` is Nango's catalog name (`ApiProvider.name`).
   - Add `displayName`, `description`, `features`, `capabilities`, `requiredScopes` and `leadSourceProvider`.
   - `identify()` and `validateConnection()` make cheap calls through `ctx.client` (Nango proxy).
   - Optional `setup`: `resourceKinds`, `state`, `listResources`, `saveSettings`. Validate every id against the provider.
   - Optional `import`: `sourceName` and `fetchPage(ctx, cursor)`, which returns `ImportedRecord`s and the next cursor. The engine handles idempotency, leads, retries and stats.
2. **Register it.** Add it to `ADAPTERS` in `integrations.module.ts`.
3. **Set up the frontend (only if setup is needed).** Add a setup panel to `SETUP_PANELS` in `frontend/src/components/integrations/marketplace/ConnectionRow.tsx`.
4. **Configure Nango.** Add the integration in the dashboard with the scopes the adapter lists.

An adapter that feeds another module rather than importing leads (like Cal.com
feeding the calendar) implements `lifecycle`: `beforeDisconnect`,
`disconnected`, `accessLost` and `accessRestored`. These are best-effort hooks
that the connection code calls at those moments.

For two-way sync, an importing adapter also implements `writeBack`:
- `writeScopes`
- `fields(settings)`: the lead fields it exchanges
- `writableFields(ctx)`
- `push(ctx, target, changes, current)`: one PATCH; throws `NangoError` or `WriteRefused`

The engine decides what changed; the adapter only knows how to write it.

Nothing else changes: catalog, cards, connect, accounts, sync queue and webhooks
are generic.

**Adding provider-specific sync behaviour** (e.g. HubSpot companies): give the
adapter another object type in `fetchPage` (or a second adapter capability),
map it to `ImportedRecord` with its own `objectType` (`hubspot:company`), add
the scope to `requiredScopes`, and update `features`.

## Local development

1. Create a development environment in Nango and put its keys in `backend/.env`.
2. Expose the API for webhooks, e.g. `cloudflared tunnel --url http://localhost:4000`. Set the Nango webhook URL to `<tunnel>/webhooks/nango`.
3. Run `npx prisma migrate deploy` against your own database.
4. Start the backend. The integration worker starts unless `INTEGRATION_WORKER_ENABLED=false`.

## Production checklist

- `NANGO_SECRET_KEY` and `NANGO_WEBHOOK_SIGNING_KEY` are set from the **production** Nango environment.
- The webhook URL is `https://<api>/webhooks/nango`. `/webhooks/*` has its own per-IP rate-limit bucket.
- Every provider's OAuth app has Nango's redirect URL, and it is approved for production by the provider where required (HubSpot marketplace, Airtable).
- The migrations have been applied (`…000002_integration_connections`, `…000003_integration_two_way_sync`).
- For two-way sync, the write scopes are added to the Airtable and HubSpot integrations in Nango, and existing accounts have reconnected.
- At least one instance runs the integration worker.
