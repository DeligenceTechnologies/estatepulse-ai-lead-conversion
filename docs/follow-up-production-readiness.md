# Smart follow-up engine: production readiness audit

Date: 2026-12-18. Branch: `feature/followups-new-design` (uncommitted).
Updated the same day by a third pass, "final remaining gaps": see section 0. Where section 0 and a
later section disagree, section 0 is the current state.

What this is: a second, adversarial pass over the follow-up engine built earlier the same day.
The code, the two migrations, the execution paths and the tests were read again. The earlier build
report was not trusted. Where a gap was real and the fix was small, it was fixed and tested. Where
it needs a business, legal or ops decision, it is listed as open.

Related docs: `smart-follow-up-architecture.md` (how it works), `smart-follow-up-qa-checklist.md`
(tests and manual checks), `follow-up-engine-audit.md` (the first audit).

Severity:

- **BLOCKER**: must be settled before real leads are contacted.
- **HIGH**: a real chance of contacting someone wrongly, twice, or not at all where it matters.
- **MEDIUM**: a plausible failure with limited harm, or one that needs a rare timing.
- **LOW**: minor, cosmetic, or already contained.

**Short answer.** The engine is now much safer than it was this morning. One bug would have stopped
every sequence text from going out (B1, fixed). Several crash and race paths could call or text a
lead twice, or miss a STOP; they are fixed and covered by tests. What stops a launch to real leads
is legal, not code: no Do Not Call registry check, and a consent default that a lawyer has to accept
(B2, B3). Production must also stay on one server until the strategy engine is made safe for more
than one (M10).

After the third pass: consent is now kept as evidence per lead, CASL expiry is tracked, imported
leads can be held to recorded consent, AI calls can no longer drop their identity sentence, and the
Florida, Maryland and Oklahoma rules were read in official text. The open blockers are still legal
and operational: DNC, the consent defaults, legal review of the call script, and Telnyx failover
URLs that are not set (section 0.8).

---

## 0. Final gaps pass (third pass, 2026-12-18)

The brief: fix the assistant-bulk test, consent provenance and imported leads, CASL consent
expiry, AI voice disclosures, webhook resilience, the state calling rules, then full QA. The core
engine was not rebuilt. Nothing was committed or deployed, and no call or text was sent.

### 0.1 The assistant-bulk test

The suite's stand-in registry lacked `denial()`. It now borrows the real `ToolRegistry` methods
(`denial`, `allows`, `planFeatures`), so the real permission check runs in the test. Nothing in
production changed. One test was added: a user whose role lacks the tool's permission gets no card
and no lead is frozen. 6 of 6 pass.

### 0.2 Consent evidence and imported leads

**Evidence.** A new table, `consent_records`, keeps one row per piece of consent evidence:
channel (sms, voice or all), purpose (marketing or callback), basis (express, inquiry, relationship
or request), source, evidence (a small JSON note: ids, the lead's words, who attested; never a
provider payload), when it was given, when it ends, when and why it was withdrawn, and who recorded
it. Rows are only added or marked withdrawn.

Where rows come from today:

| Event | Basis | Source |
|---|---|---|
| Web form or webhook with the consent box ticked | express, all channels | `custom_webhook` |
| Lead typed in by hand with consent | express | `manual_entry` |
| Consent Review approval | express | `consent_review` (who attested is kept) |
| Lead texts START | express, sms | `sms_start` |
| A stranger texts the office first (new lead) | inquiry | `inbound_sms` |
| Lead asks the AI to call back | request, voice, purpose callback, ends 24 h after the time asked | `callback_request` |
| A person records it (new API) | express, inquiry or relationship | `agent` |
| STOP or any opt-out | every live row for the lead and its number is marked withdrawn | (`revoked_reason`) |

New API: `GET /v1/leads/:id/consent` (the records, the lead's origin, and whether a commercial text
may go under CASL) and `POST /v1/leads/:id/consent` (record evidence). A person cannot record
consent for a lead who opted out (only the lead can, by texting START), nor for a lead waiting in
Consent Review (that screen releases it). Both routes are in the lead-route isolation test.

Limits: no screen shows or records evidence yet (API only); leads that existed before have no
rows (not backfilled; their `consent_status` still counts as before); deleting a lead deletes its
rows (the opt-out itself stays in `contact_suppressions`).

**Imported leads.** Feasible, and built as an option. Each lead is placed by its lead source:

| Origin | Lead sources |
|---|---|
| form | WEBHOOK, CUSTOM, TALLY, TYPEFORM, GOOGLE_FORMS, JOTFORM (and their SYNC connections, except WEBHOOK) |
| portal | GMAIL, CUSTOM_EMAIL (portal emails) |
| import | FILE_UPLOAD, any UPLOAD, GOOGLE_SHEETS, AIRTABLE, HUBSPOT, BOLDTRAIL, Follow Up Boss (WEBHOOK + SYNC), anything else synced |
| inbound / manual / unknown | no lead source |

A new contact rule, "Imported leads (CRM, spreadsheet, file) only with recorded consent", holds
`import` leads on both channels until consent is recorded; form leads keep today's rule. It is
checked by the sequence runner, the new-lead strategy (texts), the call worker (every call,
callbacks included) and the AI's callback tool. **The default is unchanged (`any`)**: switching it
on is a business decision. A lead with no lead source is not held by it.

**Callbacks** cannot get past opt-out, DNC, withdrawn consent, the suppression list, the office's
`recorded` policy or the imports rule: the AI tool refuses to promise the call, and the worker
checks again at dial time. A callback request is kept as evidence for that one call only and
never counts as consent to marketing.

### 0.3 CASL consent expiry (Canadian numbers)

A text to a Canadian number (by area code) is checked before it is sent, by the sequence runner and
the new-lead strategy. Consent is in force when any of these holds:

- express consent: a granted lead, or an express record (no end unless the record has one);
- implied, inquiry: the lead came from a form, a portal email or texted first, or an inquiry record
  exists; it runs out after the policy's months (default 6) from the last submission (or from when
  the lead was created, or the record's date);
- implied, business relationship: a relationship record; runs out after the policy's months
  (default 24) from its date, or at its own end date if earlier.

Withdrawn records do not count; a callback request does not count. When nothing is in force, the
text step is skipped (not held), the sequence moves on (calls are not CASL), the lead is flagged
and listed in Consent Review as "Consent ran out". Approving it there records express consent;
recording a fresh inquiry or relationship through the API also clears the flag.

The policy is the office's (`guardrails.consent.casl`: on or off, inquiry 1 to 6 months,
relationship 1 to 24). The periods can be shortened, never lengthened. Not every lead qualifies for
the same exemption: an imported lead with no evidence has none, and is skipped until consent is
recorded. **It is on by default for Canadian numbers**, which changes behaviour for Canadian
offices: a business decision (see 0.8).

Not covered: the AI's own replies in a chat the lead started, the "text me back" text and the
callback confirmation (treated as answers to the lead's own request); the EBR start date (a person
must record it); CASL's other exemptions (referrals, B2B, s.6(6)). The 6 and 24 month figures were
taken from secondary summaries of CASL s.10(10); a lawyer should confirm them.

### 0.4 AI call disclosures

What the lead hears first is now built by code on every AI call (`telnyx/call-disclosure.ts`):

- The office's greeting (or the callback greeting) must say, in its first two sentences, that it
  is an AI and name the business. If it does not, "This is an AI assistant calling on behalf of
  <business>." is said before it. A custom greeting cannot remove it. Voicemails get the same check
  (the default voicemail was reworded to say it is the AI assistant, so nothing is added to it).
- Two optional notices, off by default, set in AI Settings: an opt-out line ("If you'd rather we
  didn't call, just say so and we'll stop"; in voicemails "text STOP to this number") and the
  office's calling number. They come before the greeting's closing question, and at the end of a
  voicemail.
- The line actually sent is kept on the call (`calls.opening_line`), with what was added, so it can
  be audited later. It is written only once Telnyx accepted it.
- AI Settings warns when the saved greeting leaves the identity out.
- "Stop calling me" is still always recorded as do-not-contact by the AI's built-in tool.

Not covered: the homepage demo call (a visitor asks to be called; its scenario greetings are kept
separately), and what the AI says after the opening (its prompt tells it never to claim to be a
person).

Legal review still needed (not settled here): whether the voice opt-out (the AI records "stop")
meets 47 CFR 64.1200(b)(3) for an artificial-voice call, and whether a voicemail needs a toll-free
opt-out number; whether the calling number satisfies (b)(2) (inbound calls to that number need to
reach someone, see 0.5); Florida §501.059(2) asks the caller for a "true first and last name",
which an AI does not have; the CRTC rules for automatic dialing-announcing devices in Canada
(identity, contact details) were not read this pass.

### 0.5 Webhook delivery and restarts

From Telnyx's documentation (read 2026-12-18):

- Messaging profiles have `webhook_url` and `webhook_failover_url`. A text webhook must answer in
  10 seconds; Telnyx tries the primary, then the failover, repeats that once at once, then drops it
  for good.
- Call Control applications have `webhook_event_url` and `webhook_event_failover_url` (and
  `webhook_timeout_secs`, up to 30). Voice webhooks are retried on 5xx, 408 and 429; the number of
  retries and their timing are not stated.
- Our outbound calls pass their own `webhook_url` on every dial. Telnyx does not say whether the
  application's failover URL still applies then. **Unverified.**

What the accounts are actually set to (read-only check, `backend/scripts/check-telnyx-webhooks.ts`,
run against the dev database):

| Account | Messaging failover | Call Control failover | Other |
|---|---|---|---|
| Dev profile "EstatePulse Dev (sunny local)" | not set | not set | the Call Control app's primary is an old tunnel URL (inbound calls would not reach us) |
| Test profile "EstatePulse Test" (the shared +1 289 number) | not set | not set | primary points at a host other than this server |

Production was not checked: it needs the production database (held by Rohit). Run
`npx vite-node -c vitest.config.ts scripts/check-telnyx-webhooks.ts` there; it only reads.

Our side:

- **Signatures**: every Telnyx event is checked with the account's Ed25519 public key over
  `timestamp|body`, and refused if the timestamp is more than 5 minutes off. An account saved
  without a public key accepts only events about a call or text we made.
- **Persistence**: hang-ups, inbound texts and delivery receipts are stored in `webhook_events`
  before the 200; a store failure answers 500 so Telnyx retries. The sweep (every minute, on every
  server) runs anything unfinished, up to the try limit, then keeps it as `dead`.
- **After a restart**: stored events are run by the sweep. Events Telnyx gave up on while the server
  was down are gone: nothing asks Telnyx for them later. The other call events (answered, machine
  detection, speak ended) are acted on directly and not stored; a call that is in progress when the
  server restarts loses its in-memory state and may end without the AI or the voicemail.
- Where the messaging profile has Telnyx's own STOP handling on, texts to a number that texted STOP
  during an outage are still blocked by Telnyx, but our records would not know, so AI calls could
  continue until someone notices. (Not checked on these profiles.)

What is needed: a failover URL on every messaging profile and Call Control app, pointing at a
second running server (a failover on the same server does not help during its restart), deploys
without a gap, and a decision on per-call `webhook_url` (keep it, or rely on the app's URLs once
they are right). A job that fetches missed inbound texts from Telnyx after an outage was not built.

### 0.6 State calling rules (read in official text)

None of this is a legal opinion. The code applies the stricter reading wherever the text is open.

| | Florida | Maryland | Oklahoma |
|---|---|---|---|
| Source read | Fla. Stat. §501.616(6), §501.603, §501.604, §501.059, 2025 Statutes, flsenate.gov (the 2026 edition was not read; the site marks its text unofficial) | Md. Code, Com. Law §14-4501 to §14-4503 and PUA §8-205, mgaleg.maryland.gov | Enrolled HB 3168 (2022), oklegislature.gov, enacting 15 O.S. §775C.1 to §775C.6; the current codified text was not read |
| Hours | 8 am to 8 pm, called person's time zone (§501.616(6)(a)) | Not between 8 pm and 8 am, called party's time zone (§14-4502(c)(1)) | Not before 8 am or after 8 pm, called person's time zone (§775C.4(A)(1)) |
| Cap | More than 3 calls in 24 hours on the same subject, any number used (§501.616(6)(b)) | More than 3 times in 24 hours on the same subject, any numbers used (§14-4502(c)(2)) | Same wording as Florida (§775C.4(A)(2)); the earlier citation §775C.3 was wrong (that section is consent) |
| Applies to | "Commercial telephone solicitation", defined as an unsolicited call (§501.603). §501.604 exempts real estate licensees from the part, except §501.616(6) and (7), so the hours and cap still reach them | "Telephone solicitation" to Maryland residents (PUA §8-205). The exemptions in (a)(1) cover only (a); nothing exempts a requested call or an existing relationship. §14-4503(b) presumes a call to a Maryland area code reaches a resident | The whole act exempts (§775C.5) a licensed real estate agent soliciting within the license (23) and an existing business relationship (20) |
| Counting window | "24-hour period": rolling or calendar day not stated | same | same |
| Texts | Not named in §501.616. (The separate FTSA, §501.059, does cover texts, but has no hours or cap.) | Not stated | Not stated in the hours/cap section |
| How the code applies it | Every call to a number with a Florida area code, callbacks included, rolling 24 h, calls only | Same, for Maryland area codes | Same, for Oklahoma area codes, although the realtor exemption probably takes most of our customers out of it: kept on because the code cannot tell whether the agent is licensed in Oklahoma or the lead has a relationship |
| Open for a lawyer | Does a call the lead asked for fall outside "unsolicited"? Rolling or calendar day? Do texts count? | Rolling or calendar day? Do texts count? | Does the realtor exemption apply to the office's calls? Is the current codified text the same? |

`LEGAL_RULES` and `LEGAL_CALL_CAPS` in `common/utils/call-windows.ts` now carry these sources and
notes; Oklahoma is marked `enacted_text`, a new level between statute text and secondary sources.

### 0.7 Where everything stands

**Implemented and tested** (automated, fake providers, real dev database where marked):

- assistant-bulk fixture and the refused-role test (real DB)
- consent evidence rows from every source in 0.2; withdrawal on STOP; START recorded
- `GET`/`POST /v1/leads/:id/consent`, its refusals and office isolation (real DB)
- imports rule in the runner, strategy texts, call worker and callback tool; default unchanged
- CASL standing: express, inquiry, relationship, expiry, withdrawal, callback not counting, US
  numbers outside it, office on/off and periods (unit and real DB)
- CASL skip, flag, Consent Review listing and clearing
- identity sentence added when missing, notices placed, opening line kept, voicemail too
- AI Settings and Contact rules screens: type-checked and built; no screen test was added
- corrected state rule sources and notes

**Implemented but not live verified:** what Telnyx's AI actually speaks when given the new
greeting (the greeting field is the same one used before, but no live call was made); the
voicemail wording on a real phone; the Telnyx key replay (from the second pass).

**Requires a business decision:**

- turn on "imported leads only with recorded consent" (off by default);
- keep CASL expiry on by default for Canadian numbers, and the 6 and 24 month periods;
- turn on the opt-out and number notices (off by default);
- the consent defaults for AI calls and texts (`any`), unchanged from the second pass (B3).

**Requires legal review:** the consent defaults (B3); DNC (B2); the call script disclosures (0.4);
CASL periods and which leads qualify for which exemption (0.3); every open point in 0.6; whether
replies in a chat the lead started and requested texts are outside the commercial-text rules.

**Requires external provider configuration:** Telnyx failover URLs on every messaging profile and
Call Control app, and correct primary URLs (0.5); the production check of those settings; the
production migration (Rohit).

### 0.8 Remaining production blockers

1. **DNC (B2).** No National DNC or Canadian DNCL scrub. Needs a registry subscription or a rule
   limiting automated outreach to leads inside the business-relationship window, and legal input.
2. **Consent defaults (B3).** A lawyer accepts `any` for AI calls and texts to form leads, or the
   business switches to `recorded` or turns on the imports rule. The code supports each.
3. **Call script legal review (0.4).** Confirm the identity line, and whether the opt-out and
   number notices must be on, before AI calls to real leads.
4. **CASL sign-off (0.3).** Confirm the periods and that expiry should be on before texting
   Canadian leads at scale.
5. **Telnyx failover (0.5).** Set failover URLs that reach a second server, fix the stale Call
   Control URL, check production, and deploy without a gap. Until then a STOP sent during a deploy
   can be lost.
6. **Production migration.** Apply `20261218000001` and `20261218000002` through the normal deploy
   (they only add), after the team's `20261217000001`.
7. **One backend process** until the strategy engine is safe for more (M10).
8. **One authorized live check** with `CONTACT_ONLY_NUMBERS`: the Telnyx key replay, one AI call
   that hears the opening line, one voicemail. Partly done 2026-12-21 (see the QA checklist,
   "Live phone test"): a voicemail, a 50 s AI call and a missed-call text all worked on a real
   phone. The key replay was checked the same day: the second send came back with
   `Idempotent-Replayed: true` and the same message id, and one text was delivered. Done.


## 1. Critical bugs found

| Id | Severity | Finding | Status |
|---|---|---|---|
| B1 | BLOCKER | Sequence texts sent the raw step key (`followup:<id>:<step>:…`) as Telnyx's `Idempotency-Key`. Telnyx only takes letters, digits, `-` and `_` and refuses anything else with 400 (error 10015). Every sequence text would have failed. The unit test had asserted the raw key, so it locked the bug in. | Fixed |
| B2 | BLOCKER | No US National Do Not Call or Canadian DNCL check. Leads from CRM imports and sheets can be months or years past an inquiry, outside the business-relationship window. | Open: needs a registry subscription and a legal decision |
| B3 | BLOCKER | AI-voice calls rely on the default consent policy `any`. An AI voice counts as "artificial" under the TCPA (FCC 24-17), so a telemarketing call to a cell phone needs prior express written consent. The default assumes the lead's form carried that consent; imported leads may not have it. | Open: needs legal sign-off; default left as it is (see section 5) |
| H1 | HIGH | An inbound text replayed by the webhook inbox after a crash was stored but not acted on, because the "already stored" check returned early. A STOP that arrived just before a crash could be lost. | Fixed |
| H2 | HIGH | A crash mid-dial, or a dial that timed out, led BullMQ to run the job again and dial a second time. The first call had no record, so its webhooks were dropped and the AI never joined: the lead heard silence. | Fixed |
| H3 | HIGH | A callback the lead asked for skipped the office's `recorded` consent policy. The AI's callback tool also did not check withdrawn consent or the suppression list before booking. | Fixed |
| H4 | HIGH | Florida, Maryland and Oklahoma limit calls to 3 per 24 hours; nothing enforced it. With default limits (2 a calendar day) a lead could get 4 calls in about 17 hours across midnight. Maryland's 8 am to 8 pm hours were missing. | Fixed (Oklahoma from a secondary source) |
| H5 | HIGH | Two calls could ring one person at once: (a) the runner's 30-minute hold let the next step queue a second call while the first still waited in the queue; (b) the live-call check was per lead, not per number, and skipped for callbacks; (c) the check was a read, so two jobs due in the same second (worker concurrency is 20) could both pass it. | Fixed |

## 2. Bugs fixed

Every fix has a test (section 9). Files are under `backend/src` unless noted.

| Id | Severity | Fix | Where |
|---|---|---|---|
| B1 | BLOCKER | The key is sent as its sha256 hex (64 characters, always valid, always the same for the same step). | `telnyx/sms.service.ts` (`telnyxIdempotencyKey`) |
| H1 | HIGH | A replay (`retry: true` from the sweep) skips only the store, and acts on the text again. A STOP is honoured; a lead already on DNC gets no second confirmation. | `telnyx/inbound-sms.service.ts`, `telnyx/webhook-inbox.service.ts`, `telnyx/telnyx-webhook.controller.ts` |
| H2 | HIGH | A `dialing` mark is written to the job before the dial, and the job id goes in the call's `client_state`. A re-run with the mark does not dial; it looks for the call, else drops it (a callback goes to a person). A signed webhook for a call with no record but with our mark creates the record (`adopt`), so the AI joins. A timed-out dial is not retried. A retry after a clear failure first checks no call went out since. `startCall` writes one row per call id under an advisory lock. | `telnyx/calls/call.worker.ts`, `call.types.ts`, `telnyx/telnyx-webhook.controller.ts`, `telnyx/activity.service.ts` |
| H3 | HIGH | The gate applies the consent policy to callbacks too. Under `recorded` voice without consent, the worker drops the callback and flags a person; the AI tool tells the lead a team member will call. The tool refuses DNC, withdrawn consent and suppressed numbers. Contact rules screen text updated. | `compliance/outbound-gate.ts`, `telnyx/tools/callback.service.ts`, `telnyx/calls/call.worker.ts`, `frontend/src/components/views/ContactWindowCard.tsx` |
| H4 | HIGH | `LEGAL_CALL_CAPS` (FL, MD, OK: 3 in 24 h). The worker counts calls actually placed to the number in the last 24 hours; the 4th waits until the oldest is 24 hours old; a callback over the cap goes to a person. Maryland hours added. | `common/utils/call-windows.ts`, `telnyx/calls/call.worker.ts` |
| H5 | HIGH | (a) The runner holds the next step while the earlier call is still in BullMQ (up to 24 h). A queued call whose step the sequence has passed is dropped. (b) The live check counts every lead with the number, for every purpose. (c) A 2-minute Redis claim on the number is taken just before the dial, the live check runs again under it, and it is let go once the call is on record. | `followup/followup.runner.ts`, `telnyx/calls/call.queue.ts` (`isPending`), `telnyx/calls/call.worker.ts`, `telnyx/calls/call-slots.ts` |
| M1 | MEDIUM | A claim with nothing sent was skipped for ever. Now, under 12 hours old, it is sent once more under the same Telnyx key (Telnyx answers a duplicate with the first send); older, it is skipped and a person is asked to check. | `followup/followup.runner.ts` (`claimStep`, `STEP_RESUME_MAX_MS`) |
| M2 | MEDIUM | Webhooks were acted on in the background after the 200, and stored there too. A crash in between lost the event. Now the event is stored before the 200; if the store fails, the server answers 500 so Telnyx retries. | `telnyx/telnyx-webhook.controller.ts`, `telnyx/webhook-inbox.service.ts` (`accept`, `process`) |
| M3 | MEDIUM | A replayed hangup found the call already closed and stopped, skipping the callback follow-up that never ran. It now runs that part again. The missed-callback count is kept once per call, and the lead's callback time is cleared only after the lead was handed on. | `telnyx/activity.service.ts` (`onCallHangup`, `afterHangup`), `telnyx/tools/callback.service.ts` |
| M4 | MEDIUM | A sequence the lead was added to by hand ran over a pending callback. The runner now holds the step until 30 minutes after the callback time. | `followup/followup.runner.ts` (`callbackWait`) |
| M5 | MEDIUM | Each try of a sequence text used a new key, so Telnyx could not deduplicate a retry. Now one key per step. | `followup/followup.runner.ts` (`stepSendKey`) |
| M6 | MEDIUM | The "text me back" worker retried any error, a timeout included, with no key: a lead could get the text twice. Now one key per text-back job. | `telnyx/tools/text-back.worker.ts` |
| M7 | MEDIUM | The new-lead strategy could resend a text after a crash, and kept firing steps for a lead who had moved to a follow-up status. Now its texts carry a stable key, and it stops outside the strategy statuses. | `telnyx/engine.service.ts` |
| L1 | LOW | A text we sent and its delivery receipt could make two rows. Now one row per provider id (advisory lock). | `telnyx/activity.service.ts` (`recordSms`) |
| L2 | LOW | A run finishing after the steps were edited could overwrite the new step position. Writes are now guarded by the position read. | `followup/followup.runner.ts` (`advance`) |
| L3 | LOW | Inbox rows that died were silent. Now each writes an error line to the log. | `telnyx/webhook-inbox.service.ts` |

## 3. Crash recovery findings

How each crash point ends now, per channel. "Tested" names the test that runs it.

**Sequence text**

| Crash point | What happens | Tested |
|---|---|---|
| Before the claim | Nothing written. The lease runs out; the next poll takes the row. | runner spec (lease) |
| After the claim, before Telnyx | The claim is there, nothing on record. Under 12 h: sent once, same key, marked `resumed`. Older: not sent, a person flagged. | runner spec; real DB R7(a), R8 |
| During the Telnyx request | If Telnyx took it, the resend with the same key is answered with the first send (up to 24 h). If the first is still in progress Telnyx answers 409; the runner backs off and tries again. | runner spec; real DB R7(b) (fake Telnyx that replays keys) |
| After Telnyx accepted, before our write | As above: the resend is answered by Telnyx, one text, one row. | real DB R7(b), R10 |
| After the webhook arrived, before acting | Stored before the 200. The sweep runs it again within a minute, flagged as a retry. | webhook spec; inbox spec; real DB R6 |
| During a state change | Enrolment move, history line and step pointer are written in one transaction, guarded by status and lease. | real DB R1, R3 |

**Calls (sequence, callback, strategy)**

| Crash point | What happens | Tested |
|---|---|---|
| Runner: after the claim, before queueing | Resumed: queued again with the same job id; BullMQ keeps one job. | runner spec |
| Worker: before the dial mark | Nothing dialled. BullMQ's stalled check (lock 30 s) hands the job out again; it dials normally. | (BullMQ behaviour) |
| Worker: after the mark, before or during the dial | The re-run sees the mark and does not dial. If Telnyx placed the call, its signed webhook creates the record and the AI joins. If no call turns up, it is dropped; a callback goes to a person. | worker spec; webhook spec (adoption) |
| Worker: after Telnyx accepted, before `startCall` | The webhook creates the record (adoption); the re-run finds it and stops. Two writers at once make one row. | webhook spec; real DB R11 |
| Dial timed out | Not retried. Adoption covers a call that did go out. | worker spec |
| Hangup arrived, before acting | Stored before the 200. The replay closes the call if needed, and runs the callback follow-up if it had not finished. | webhook spec; activity spec; callback spec |

**Text-back and confirmation texts**: the text-back job carries one key, so a retry or stalled
re-run is answered by Telnyx. The callback confirmation text (one-off, not retried by us) has none.

**Restart while the runner holds rows**: the runner waits up to 5 s for in-flight work on shutdown
(PM2 gives 12 s). Anything cut off is one of the cases above.

**Accepted trade-off (LOW, by design)**: a crash between writing the dial mark and the request
leaving us drops a call that never rang. We cannot tell that apart from one that rang, and a
missed call is safer than a double one. A callback lost this way is flagged for a person; a
sequence call is simply skipped.

## 4. Idempotency guarantees and limitations

**Guaranteed (and tested):**

- A step is claimed once (`lead_events.idempotency_key`, partial unique index).
- A text step is sent under one Telnyx key, the same on every try and after a restart.
- A message row per provider message id; a call row per call control id (advisory locks).
- A webhook is acted on once per Telnyx event id (`webhook_events`, unique by provider and id);
  a replay repeats only unfinished work.
- A sequence call is one BullMQ job per enrolment and step (job id).
- One dial per number at a time (Redis claim plus the live-call check).
- A missed callback is counted once per call.

**Limitations:**

- **Telnyx dial has no idempotency key.** We never resend a dial whose result is unknown. Telnyx's
  Dial does take a `command_id`, and says it ignores a second Dial with the same one; we don't
  send it. It could be added with the job id as a second guard (LOW).
- **Telnyx replays only successful sends, for 24 hours.** Resume is capped at 12 hours to stay
  well inside that. The replay has not been seen against the live API (see section 11).
- **A text that timed out is recorded as failed**, though it may have been delivered. Its receipt
  can't match a row with no provider id, so History can show "failed" for a text the lead got
  (LOW, open).
- **Stale "ringing" call rows are never closed** if their hangup never arrives. The live check
  ignores rows older than 30 minutes, so at worst a number waits 30 minutes (LOW, open).
- **Enqueue timeout**: adding a job is bounded to 5 s. If Redis added it after the timeout, the
  runner's retry adds the same job id and BullMQ ignores it (LOW, contained).

## 5. Consent and callback findings

**Fixed:** a callback request no longer gets past opt-out, Do Not Call, withdrawn consent, a
suppressed number or the `recorded` consent policy. The worker checks again at dial time, so a
STOP between booking and the call wins.

**Is a callback request a legal basis for an AI call?** The code does not assume so, and neither
should the business without advice:

- A request to be called back is consent to that call about that subject. It is not general
  consent to marketing calls.
- Under the TCPA, an artificial-voice call (AI voice included, FCC 24-17) to a cell phone needs
  prior express consent, and **written** consent when it is telemarketing (47 CFR
  64.1200(a)(2)). "Call me in 5 minutes" by text or on a call is probably oral consent at best.
  Whether it is enough for a call that then qualifies the lead for a home purchase is a legal
  question. **Unresolved.**
- In Canada, an automatic dialing-announcing device call needs express consent (CRTC rules).
  Whether a recorded "call me back" counts is **unresolved**.
- Florida's call cap covers "commercial telephone solicitation". Whether a call the lead asked for
  falls outside it (§501.603) is **unresolved**, so the code counts callbacks in the cap, which is
  the stricter reading.

**The default consent policy (`any`) was not changed.** What it means and what changing it would do:

- Today, pending consent does not hold form, webhook, CRM or sheet leads (owner rule, 2026-11-26).
  Only leads typed in by hand wait for Consent Review. Withdrawn consent always blocks.
- Switching the default to `recorded` for voice would stop AI calls to almost every new lead until
  someone records consent. Speed-to-lead, the product's main promise, would be gone for offices that
  don't capture consent in their forms. Switching it for texts does the same to texts.
- Keeping `any` puts the legal weight on the office's forms. A middle path for the business to
  decide: keep `any` for leads from the office's own forms, and require recorded consent for CRM
  and sheet imports, which often have no consent trail. (Built in the third pass as an option, off
  by default: section 0.2.)

**Assumptions a lawyer must confirm:** that the office's lead forms carry TCPA-grade written
consent for AI calls and texts; that an AI qualification call is (or is not) telemarketing; that
a callback request is enough for the AI to place that one call; how CASL implied consent applies
to texts after 6 months from an inquiry.

## 6. Multi-instance risks

Production today runs one backend process (PM2 fork mode, 1 instance), and that is what this
audit assumes. With more than one:

| Part | Safe with more than one server? |
|---|---|
| Sequence runner | Yes: `FOR UPDATE SKIP LOCKED`, a lease per server, guarded writes. |
| Call worker, text-back worker | Yes: BullMQ; org call slots and the number claim live in Redis. |
| Webhook inbox | Yes: unique event id; the sweep claims rows with `SKIP LOCKED`. |
| New-lead strategy engine | **No (M10).** It keeps active leads and timers in memory (`engine.service.ts`). Two servers would both run a lead. Texts would be deduplicated by Telnyx (24 h) and calls by job id, but its counters would drift and steps could double. |
| Lead watcher, sync and summary pollers | Not reviewed for this. Each runs on a timer in every process. |

Also (M9): a PM2 reload in fork mode is a restart. Webhooks that land in the gap get no answer.
Telnyx tries the primary, then the failover URL, repeats that once at once, then drops a messaging
webhook. Call Control webhooks are retried on 5xx, 408 and 429. No failover URL is set on the
accounts checked (section 0.5), so a STOP sent during a deploy could be lost.

## 7. US/Canada compliance gaps

**Not legal advice.** Facts below were checked on 2026-12-18 against the sources named; anything
marked "secondary" was not read in the official text.

| Rule | State in code | Gap / who must act |
|---|---|---|
| TCPA calling hours (8 am to 9 pm local, 64.1200(c)(1)) | Enforced on the lead's clock | None |
| TCPA consent for artificial-voice calls (64.1200(a)(2)-(3), FCC 24-17) | Configurable policy (`any` default, `recorded` option) | **B3**: legal sign-off on the default |
| TCPA artificial-voice disclosures (64.1200(b)) | Identity sentence enforced on every AI call and voicemail; optional opt-out and number notices; opening line kept on the call (section 0.4) | Legal to review the script and decide which notices must be on |
| Revocation (FCC 24-24, 26-67) | Opt-outs honoured at once on every record with the phone | None |
| National DNC (64.1200(c)(2)); TSR | **Not checked** | **B2**: registry subscription (SAN) and scrub, or limit automated outreach to leads inside the business-relationship window (US: 90 days after an inquiry under the TSR, 3 months under the FCC rule) |
| FTC TSR (prerecorded-message rule, call abandonment, records) | Partly (hours, opt-out, history kept) | Whether an AI voice is a "prerecorded message" under the TSR: legal (unverified) |
| State hours | FL, WA, OK, MD 8 am to 8 pm; TX and others in `LEGAL_RULES` | Area-code based: a number that moved state is judged by its area code |
| State call caps (3 per 24 h) | FL, MD (statute text read), OK (enacted bill read; §775C.4, not §775C.3) | Open points in section 0.6 |
| State registration and bonding (FL, TX, others) | Not in scope of code | Business / legal |
| Canada calling hours (CRTC, 9 am to 9:30 pm weekdays, 10 am to 6 pm weekends) | Enforced | None |
| CASL (texts) | Sender identity and STOP in texts; opt-out honoured; implied consent expiry tracked and enforced (section 0.3) | Lawyer to confirm periods and exemptions |
| CRTC ADAD rules (AI calls) | Policy option `recorded` | Express consent needed; callback question unresolved (section 5) |
| Canada DNCL | **Not checked** | **B2**: DNCL subscription, or limit to the exemption windows |

## 8. Migration verification

Three migrations are new since the last production deploy (the third added by the third pass):

| Migration | What it does | Who |
|---|---|---|
| `20261217000001_demo_scenarios_updated_at_no_default` | `ALTER TABLE demo_scenarios ALTER COLUMN updated_at DROP DEFAULT;` Its own comment says production was built by `db push` and has no default, so there it changes nothing. | Team (commit fe5a0cb) |
| `20261218000001_followup_engine_reliability` | Adds `sequences.version` (int, default 1), `lead_events.idempotency_key` (varchar 200) with a partial unique index where it is not null, and the `webhook_events` table (unique on provider and event id, index on status and next attempt, organization FK with cascade). Only adds; drops nothing. | This work |
| `20261218000002_consent_records_and_call_disclosure` | Adds the `consent_records` table (indexes on lead and created, and on organization and phone; FKs to organizations and leads with cascade), `org_settings.call_opt_out_notice` and `call_number_notice` (boolean, default false), and `calls.opening_line` (text). Only adds. | This work (third pass) |

Checks run on estate_sunny (dev database, read only):

- File checksums (sha256):
  `20261217000001`: `fce499892bb76867fb0723962ca084af1071d354088989ecfb0fc6732989b9ac`;
  `20261218000001`: `39ec277e2ac809bbcbf5d1d89f8f4228e3e645b41b04bc6ec1c4444a338e4bd6`;
  `20261218000002`: `3837445d9fe36c80036045509282a078e225a71282d6893e3430eb7b80e5e57c`. The last two match
  the checksums in `_prisma_migrations`: finished, not rolled back, no failed rows. They were applied
  by hand and marked applied with `migrate resolve`, so `applied_steps_count` is 0. (A first try of
  `20261218000002` named the wrong table, rolled back as a whole, and was run again after its row
  in `_prisma_migrations` was removed; the table was checked to be absent first.)
- `20261217000001` is not applied on estate_sunny (`demo_scenarios.updated_at` still has its
  default). That is the team's migration; it will apply on the next `migrate deploy`.
- Drift (`prisma migrate diff --from-url <estate_sunny> --to-schema-datamodel prisma/schema`):
  only two known differences, an extra `FOLLOWUPBOSS` enum value in the dev database and the
  `demo_scenarios` default above. Prisma does not try to drop the partial unique index, so it is
  safe to keep it outside the Prisma schema.
- All new columns, the index and the table are present on estate_sunny.

Production was **not** touched or queried.

**Production order.** `backend/deploy/deploy.sh` runs `prisma migrate deploy` before it switches
the release and reloads PM2; a failed migration removes the new release and leaves the live app
alone. Migrations apply in name order: `20261217000001`, then `20261218000001`. The schema change
is additive, so the old code keeps working between the migration and the reload.

**Locks.** Adding the two columns is instant on Postgres 16 (constant default). Building the
unique index takes a SHARE lock on `lead_events` while it scans the table, which blocks writes to
it for that time (LOW). Ask whoever runs production to check the row count first; at a few hundred
thousand rows it takes seconds.

**Rollback.** `rollback.sh` rolls back code only, and that is enough: the old code ignores the new
columns and tables (consent evidence recorded meanwhile stays, unused). Before rolling back, check `webhook_events` for rows in `received` or `failed`:
the old code will never run them. A full database rollback is not needed. If one is ever wanted,
after the old code is live (not run, not tested):

```sql
DROP TABLE IF EXISTS consent_records;
ALTER TABLE org_settings DROP COLUMN IF EXISTS call_opt_out_notice, DROP COLUMN IF EXISTS call_number_notice;
ALTER TABLE calls DROP COLUMN IF EXISTS opening_line;
DELETE FROM _prisma_migrations WHERE migration_name = '20261218000002_consent_records_and_call_disclosure';
DROP TABLE IF EXISTS webhook_events;
DROP INDEX IF EXISTS lead_events_idempotency_key_key;
ALTER TABLE lead_events DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE sequences DROP COLUMN IF EXISTS version;
DELETE FROM _prisma_migrations WHERE migration_name = '20261218000001_followup_engine_reliability';
```

**Jobs in flight across the deploy**: BullMQ jobs queued by the old code run on the new code (the
new fields are optional), and the other way round after a rollback.

## 9. New automated tests

All use fake providers. The real-database tests make their own organization and delete it.

| File | What the new tests cover |
|---|---|
| `telnyx/sms.service.spec.ts` | The key sent to Telnyx matches Telnyx's format and is stable |
| `followup/followup.runner.spec.ts` | One send key across tries; resume of a text and a call (same job id); a 13-hour-old claim flagged, not sent; callback hold and release; queued-call hold, release, and a queue error; guarded step position |
| `telnyx/calls/call.worker.spec.ts` | Dial mark order; cut-off dial dropped, or done when on record; timed-out dial not retried; retry skipped when the first got through; live check per number for every purpose; stale step dropped; FL cap (3rd allowed, 4th waits, callback goes to a person, NY not counted); callback under `recorded`; number claim (one dialler, re-check under the claim, released after the record, kept while unrecorded) |
| `telnyx/calls/call.queue.spec.ts` (new) | `isPending` for each BullMQ state, and its timeout |
| `telnyx/calls/call-slots.int.ts` (new, real Redis) | One holder per number at once; its own retry gets it again; another holder can't release it; it lapses; numbers and offices are separate |
| `telnyx/telnyx-webhook.signature.spec.ts` | Stored before the 200; a duplicate not acted on; a store failure answers 500; retry flag passed on; adoption only from a signed event with our mark, for the right office, not on `call.initiated` |
| `telnyx/webhook-inbox.service.spec.ts` | `accept` and `process`; the sweep marks replays |
| `telnyx/inbound-sms.service.spec.ts` | STOP honoured on replay; no second confirmation; a reply in other words still classified |
| `telnyx/activity.calls.spec.ts` | Hangup replay re-runs the follow-up; one call row per call id; one message row per provider id |
| `telnyx/tools/callback.spec.ts` | Booking refused for DNC, withdrawn consent, suppressed number; `recorded` policy sends it to a person; a miss counted once; callback time cleared only after hand-on |
| `telnyx/tools/text-back.spec.ts` | Same key on every try |
| `telnyx/engine.service.spec.ts` | Strategy stops outside its statuses; stable strategy key |
| `common/utils/call-windows.spec.ts` | State caps by area code; Maryland hours |
| `compliance/outbound-gate.spec.ts` | Callbacks held under `recorded`; allowed with consent and under the default |
| `followup/followup-flow.int.ts` (real DB) | R7 crash after the claim, before or during the send (one text, with a fake Telnyx that replays keys); R8 old claim flagged; R9 callback holds a hand-added sequence; R10 one message row; R11 one call row under concurrent writers |

Third pass:

| File | What the new tests cover |
|---|---|
| `assistant/assistant-bulk.int.ts` (real DB) | Fixture uses the real registry checks; a refused role gets no card and freezes nothing |
| `compliance/consent-standing.spec.ts` (new) | Lead origins; CASL policy parsing; standing by basis, expiry, withdrawal, callback not counting |
| `compliance/outbound-gate.spec.ts` | Imports rule on both channels and for callbacks; default unchanged; CASL periods clamped |
| `lead/consent-records.int.ts` (new, real DB) | CASL from real rows: lapsed form inquiry, fresh inquiry, CRM lead with none, express clears the flag, STOP withdraws and keeps history, evidence shared by number within one office only, callback request not counted, US number outside; refusals (opted out, in Consent Review, future date, other office) |
| `lead/lead-routes-isolation.int.ts` | The two consent routes |
| `followup/followup.runner.spec.ts` | CASL skip, flag and advance; lapsed vs fresh vs express; rule off and US numbers |
| `telnyx/calls/call.worker.spec.ts` | Imports rule drops a CRM lead's callback to a person, places a form lead's |
| `telnyx/tools/callback.spec.ts` | Imports rule in the AI tool; the request kept as one-call evidence |
| `lead/consent-review.spec.ts`, `telnyx/opt-out.service.spec.ts` | CASL leads listed and cleared; express record on approval; withdrawal on STOP; START recorded |
| `telnyx/call-disclosure.spec.ts` (new) | Identity check (first two sentences, names like Aidan, punctuation), notices, number reading |
| `telnyx/activity.opening.spec.ts` | Identity added to a hiding greeting, nothing added to the default, notice placement, opening line kept (not when Telnyx refuses), voicemail |
| `telnyx/assistant.disclosure.spec.ts` (new) | AI Settings flag and notices saved on the office, never sent to Telnyx |
| `common/utils/call-windows.spec.ts` | Corrected sources; every cap carries its open points |
| `frontend/src/utils/journey.spec.ts` | Imports and CASL policy read the same way as the server |

Totals: backend unit tests went from 1,906 to 1,965 in the second pass and to 1,999 in the third.
Integration suites went from 9 to 10 (112 tests).

## 10. Actual test results

Run on 2026-12-18 on this branch, after the last code change of the third pass. Nothing below
was assumed.

| Check | Command | Result |
|---|---|---|
| Backend type-check | `cd backend && npx tsc --noEmit -p tsconfig.json` | exit 0 |
| Backend unit tests | `cd backend && npx vitest run` | 161 files, 1,999 passed, 0 failed |
| Backend build | `cd backend && npm run build` (`nest build`) | exit 0 |
| Integration suites (estate_sunny + local Redis) | `cd backend && npx vitest run -c vitest.integration.config.ts` | 10 files, 112 tests, all passed: outreach flow, follow-up flow, assistant bulk 6, assistant refs 17, lead route isolation 65, consent records 11, outreach control 5, assistant retention 2, assistant activity 2, dial claim on real Redis 2 |
| Frontend type-check | `cd frontend && npx tsc --noEmit -p tsconfig.json` | exit 0 |
| Frontend unit tests | `cd frontend && npx vitest run` | 45 files, 401 passed, 0 failed |
| Frontend build (app + admin) | `cd frontend && npm run build` | exit 0 (the usual chunk-size warning) |
| Migration drift | `prisma migrate diff` against estate_sunny | only the two known differences (section 8) |

The integration log shows "Unique constraint failed on idempotency_key" lines: those are the
tests that replay a step on purpose and expect it to be refused.

After the runs: no test organizations, leads, consent rows or inbox rows left in estate_sunny, and
no test keys in Redis.

**Not run:** any live call or text. The only Telnyx API calls were the read-only GETs of the
webhook check (section 0.5) against the dev account.

## 11. Remaining blockers

Superseded by section 0.8, which is the current list. Kept for the record:

Before real leads:

1. **B2: Do Not Call.** Subscribe to the US National DNC registry (and the Canadian DNCL for
   Canadian offices) and scrub before automated contact, or restrict automated outreach to leads
   inside the business-relationship window. Needs a business decision and legal input.
2. **B3: consent default for AI calls.** A lawyer accepts `any` as the default (with the office's
   forms carrying written consent), or the business picks the middle path in section 5. The code
   supports either today.
3. **One live check of the Telnyx key replay** (authorized, with `CONTACT_ONLY_NUMBERS`): send one
   test text twice with the same key; expect `Idempotent-Replayed: true` and one text on the phone.
   B1 was found by reading the docs; this confirms the fix against the real API. Done 2026-12-21:
   replayed as expected, one text delivered (QA checklist, "Live phone test").
4. **Stay on one backend process** until the strategy engine is safe for more (M10).

Open, but not blocking a careful launch:

- H6 CASL implied-consent expiry: built in the third pass (0.3), needs sign-off.
- M8 a queued sequence call dropped when the lead is paused is not made after resume; the sequence
  moves to the next step (fails safe: one call fewer).
- M9 webhooks during a restart: set a Telnyx failover URL, or deploy without a gap.
- M11 Oklahoma read in the enacted bill (0.6); the open points there remain.
- M12 AI call script disclosures: built in the third pass (0.4), needs legal review.
- LOW items in sections 3 and 4. (The `assistant-bulk` stand-in is fixed.)

## 12. Deployment recommendations

1. Settle B2 and B3 first. Until then, run only with `CONTACT_ONLY_NUMBERS` set.
2. Back up the production database (Rohit holds production). Check `SELECT count(*) FROM
   lead_events;` to size the index build.
3. Deploy through the normal pipeline. `deploy.sh` runs `migrate deploy` (all three migrations,
   in order) before the switch. Do not apply migrations by hand.
4. Keep PM2 at one instance (fork mode). Set a Telnyx failover URL for messaging and Call Control
   webhooks on a second server, run `scripts/check-telnyx-webhooks.ts` against production to see
   it, and deploy at a quiet hour for leads (night in their zones), since the reload gap can drop a
   webhook.
5. Before turning anything on for Canadian offices, decide the CASL setting (on by default). Look
   at AI Settings for each office: a greeting flagged there will be spoken with the identity
   sentence in front.
6. Right after the deploy, with authorization: the key replay check (section 11, item 3), then
   the manual checks in `smart-follow-up-qa-checklist.md` on test phones only.
7. Watch the logs for the first days: `Telnyx event … ignored`, `dead` inbox rows,
   `call_dropped`, `was placed but not fully recorded`, and leads flagged with "may not have gone
   out", and `does not say it is an AI for the brokerage`. Each one is a case this audit made
   visible instead of silent.
8. If something goes wrong: `rollback.sh` (code only). Check `webhook_events` for unfinished rows
   first. No database rollback is needed.
