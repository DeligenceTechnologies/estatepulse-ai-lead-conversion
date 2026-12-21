# Smart follow-up: how it works

This is how the follow-up automation decides, sends, waits, hands over and stops, as built on
2026-12-18. What was found before the change is in `follow-up-engine-audit.md`. How to test it is
in `smart-follow-up-qa-checklist.md`.

## The three parts

1. **Sequence execution** (`backend/src/followup/followup.runner.ts`). Runs the steps of a
   sequence: claims due enrolments, checks the lead, decides the step, sends it once, moves on.
2. **Conversation** (`telnyx/inbound-sms.service.ts`, `telnyx/chat-outcome.service.ts`,
   `telnyx/tools/callback.service.ts`). What the lead says by text or on a call. A reply holds the
   next step while the chat is going, and the chat's outcome can end the sequence, swap it for
   another, set a callback, or hand the lead to a person.
3. **Eligibility and compliance** (`backend/src/compliance/outbound-gate.ts`, `quiet-hours.ts`,
   `call-windows.ts`, `contact-suppression.ts`). One gate every sender asks right before anything
   goes out, plus the timing rules that only move a contact later.

The CRM lead status (`leads.status`: new, contacting, engaged, follow_up, interested, booked…) and
the sequence execution state are kept apart. A lead's status says where it is in the sales
process. The enrolment says what the automation is doing for it.

## Execution states

The database keeps four enrolment statuses and a stop reason. Everything finer is worked out from
those in one place, `followup/execution-state.ts` (`executionPhase`). That way the screen can never
disagree with the runner.

| Phase | Means | Comes from |
|---|---|---|
| Scheduled | Running; the next step is due at `next_action_at` | active |
| Executing | A server holds the step and is sending it | active + `locked_by` set |
| Waiting for response | Every step went out; the lead has until the close-out to answer | active + step past the last |
| Conversation active | The lead texted within the office's chat quiet time; the next step waits | active + recent inbound text |
| Callback pending | Ended for a callback the lead asked for, still ahead | stopped `callback_requested` + future `callback_at` |
| Paused | Outreach paused for the lead, or no usable time zone | paused |
| Transferred | Something else decides the next contact: they talked, moved to another sequence | stopped `lead_talked`, `moved_to_other_sequence` |
| Completed | Ran to the end | completed |
| Stopped | Ended for any other reason (removed by hand, outcome reached…) | stopped |
| Suppressed | Opt-out, withdrawn consent, a number that may not be contacted | stopped `opted_out`, `consent_revoked`, `number_not_allowed` |
| Failed | Kept failing; a person was flagged | stopped `failed` |

Allowed moves (`ENROLLMENT_MOVES`): active can go to paused, completed or stopped; paused can go
to active or stopped; completed and stopped are final. Going back to a sequence makes a new
enrolment, which can resume from the step it stood at (the resume rule).

**No conflicting transitions.** Every write the runner makes is guarded: it changes the row only if
it is still `active` and still held by this server. Stops and pauses from elsewhere (an opt-out, an
agent, a booking) clear the lease, so a run that was working on the step finds it gone and does
nothing. Stops and pauses themselves are guarded on the status they move from.

**History.** Every move writes a `lead_events` row in the same transaction as the move
(`FollowupService.logMoves`): `sequence_enrolled`, `sequence_paused`, `sequence_resumed`,
`sequence_stopped` or `sequence_completed`. The payload holds the enrolment id, sequence id, step,
`from`, `to`, the reason code, and who did it (actor). The reason text comes from
`STOP_REASON_TEXT`.

## Steps, branches and idempotency

A step can carry a condition (`onlyIf`): "only if the last call was not answered" or "only if they
have not replied". Each step event records:

- `enrollmentId` (the execution id), `sequenceId`, `sequenceVersion`, `step`, `stepId`;
- `condition`: which condition, whether it held, the last call's outcome, whether they replied;
- `attempt` and `idempotencyKey`.

A skipped step says why (`step_skipped` with the reason).

**Never twice.** Just before a step goes out, the run writes a `step_started` event with the key
`followup:<enrolment>:<step id>:<try>`. A partial unique index on `lead_events.idempotency_key`
makes the second claim of the same try fail. That happens when a server died after claiming, a
lease was lost, or two servers raced. What the second run does depends on what is on record:

- the step is on record as sent: nothing is sent; the run moves on;
- nothing is on record and the claim is under 12 hours old (`STEP_RESUME_MAX_MS`): the step is
  sent again as a resume (`resumed: true` on its `step_sent` event). A text goes with the same
  Telnyx key as the first try, so if the first send did reach Telnyx, Telnyx answers with that
  send and the lead gets one text. A call is queued with the same job id, so BullMQ keeps one job;
- nothing is on record and the claim is older: Telnyx no longer remembers the key, so the step is
  skipped and a person is asked to check the lead (`STEP_UNCERTAIN_REVIEW`).

The Telnyx key is one per step (`followup:<enrolment>:<step id>:<position>:send`), the same on
every try, and goes to Telnyx as its sha256 hex, because Telnyx only accepts letters, digits, `-`
and `_` and refuses anything else with a 400. Telnyx replays a successful send for 24 hours. A
step already on record as sent (by step id) is never sent again either, even after the steps were
reordered. A run that finishes after the steps were edited does not overwrite the new position
(the write is guarded by the step position it read).

**A missed call and a failed call are different.** No answer, voicemail, busy, declined and
"hung up at once" are missed calls. A call that failed on the carrier's or Telnyx's side, or went
to a number that does not exist, never reached the lead. "Text if missed" is skipped after one.
A failed call is placed once more 10 minutes later, for the same enrolment and step, before the
next step is decided. A number that does not exist marks the lead invalid.

## Priority when things collide

Highest first. Each sender checks these in this order (`outboundGate`, then timing):

1. **Compliance**: merged lead, opt-out (on this record or on the phone number), withdrawn consent.
2. **Consent policy**: the office requires consent on record and this lead has none. The step is
   held, not dropped. This applies to callbacks too: a callback request is not taken as consent
   for an AI call. Under the `recorded` voice policy the AI tells the lead a team member will call,
   and a person is flagged.
3. **A result reached**: booked, hot, not interested, invalid, unresponsive, closed. A callback
   promised to a hot lead (or one who asked for a meeting) still goes ahead.
4. **A meeting on the calendar**: ends outreach whatever the status says.
5. **A callback the lead asked for**: it has its own timer, at the exact time asked. It stops the
   sequence (resumably), and normal sequence timing never runs over it. A sequence the lead was
   added to by hand while the callback is pending waits until 30 minutes after the callback time.
6. **A conversation**: while the lead is texting, the next step waits for the chat to be quiet
   for the office's chat quiet time. A text the lead asked for comes first. Nothing canned goes
   out after a conversation on a call: the call's scoring decides what comes next.
7. **The schedule**: quiet hours, days off and legal hours on the lead's clock, then daily limits
   and redial gap. These move a step later; they never drop it.

## Conversation handling

| Situation | What happens |
|---|---|
| Reply by text (any) | Stored once (advisory lock on the provider message id), lead marked engaged, next step holds while the chat goes on. Not marked hot on its own. |
| STOP or "stop texting me" | Do-not-contact for every lead with that phone, all sequences stop, suppression row written. Failing safe: if the intent check errors, outreach pauses. |
| Not interested / wrong number | Status set; every sequence ends at once. |
| Asks for a person or a meeting, or scored hot | Hot: an agent is alerted, every sequence ends. |
| "Call me in 5 minutes" | Exact-time callback; the sequence stops resumably; on a miss it is retried, then the lead goes back to the sequence it left. |
| Asked for a call, no time set | The callback sequence. If there is none (or it is off) and no callback is set, the lead is flagged for a person. |
| In the no-answer sequence, replied with what they want (timeline, budget, area, financing, motivation, or plainly engaged), then silent | Moved to the sequence for their score (warm or cold), as a scored call does. |
| Only "ok thanks" | Nothing moves; the sequence goes on once the chat is quiet. |
| Replied, and no sequence or new-lead run is going | Flagged for a person. |
| Last step done, lead replied along the way | Completed as `lead_responded`, flagged for a person unless a callback is ahead. |
| Last step done, silence | Marked unresponsive, but only if something actually reached them. If nothing was delivered and no call went through, flagged instead. |
| An agent takes over the chat | The AI stays out; the agent answers. |

## Scheduler reliability

- **Claim**: `FOR UPDATE SKIP LOCKED`, with a lease per server and a lease refresh right before
  sending. A stuck lease is taken back after `FOLLOWUP_STUCK_AFTER_MS`.
- **Retry**: an exception backs off (2, 4, 8 … up to 60 minutes) while the server still holds the
  row. After 6 tries the enrolment stops as `failed` and the lead is flagged for a person.
- **Texts**: a Telnyx outage or rate limit is retried after 1, then 5 minutes. A timeout is not
  retried, because the text may have gone out.
- **Calls**: queued in BullMQ (3 attempts). A transient dial error is retried once after 10
  minutes. When a job runs out of tries, a `call_dropped` event is written, and a callback goes to
  a person.
- **A dial with an unknown result**: Telnyx's dial has no idempotency key. Before dialling, the
  worker writes a `dialing` mark into the job, and the dial carries the job id in its
  `client_state`. If the server stops mid-dial, BullMQ runs the job again; the mark tells the
  worker not to dial again. If Telnyx did place the call, its first signed webhook carries the job
  id, and the call is recorded then (`adopt` in the webhook controller) so the AI still joins. If
  no call turns up, the job is dropped and a callback is flagged for a person. A dial that timed
  out is treated the same way: never retried, because it may have gone through. A retry after a
  clear failure first checks that no call went out since the first try.
- **One call at a time per number**: a call already live on the same phone blocks a new one, for
  every purpose. Because that check is a read, the worker also takes a short Redis claim on the
  number (`CallSlots.claimNumber`, 2 minutes) just before dialling and checks again while holding
  it; it lets go once the call is on record. When the phone may be ringing with no record yet (a
  timed-out dial), the claim is left to lapse on its own. A sequence call still waiting in the queue (for hours, a limit or a retry) holds
  the next step, checked against BullMQ, for up to 24 hours. A queued sequence call whose step the
  sequence has already passed is dropped. The job carries the step's id (`stepId`), and the worker
  finds the step's place by it, because saving the steps renumbers them.
- **Limits per number at dial time**: the office's calls a day and the 10-minute gap between
  touches count per number, across lead records. The runner checks them when a step queues a call.
  The worker checks them again before it dials a sequence call, while it holds the number's claim,
  so two records that both queued a call before either rang do not both get one. The one retry of
  a call the carrier failed (`providerRetry`) and callbacks are not held by this check.
- **Stale jobs**: a call job checks again at dial time that the very enrolment that queued it is
  still active, that the lead may still be contacted, and that the callback was not moved.
  Otherwise it is dropped with a reason.
- **Restart**: sequence state lives in the database; the next poll picks up where it was. The
  idempotency claim stops a step from being sent twice. New-lead runs are picked up by the watcher.
- **Webhook inbox** (`webhook_events`, `telnyx/webhook-inbox.service.ts`): a signed `call.hangup`,
  `message.received` or `message.finalized` is stored under Telnyx's event id before Telnyx gets
  its 200 (`accept`), then acted on (`process`). If the store fails the server answers 500, so
  Telnyx sends the event again; a crash after the 200 leaves the row for the sweep. A replay
  repeats only what had not finished: a hangup re-runs the callback handling, and an inbound text
  is re-classified (a STOP is honoured) without a second confirmation text. A repeat is dropped
  at the door. An event whose work failed, or never finished, is run again by a
  sweep every minute (up to 3 tries, waiting longer each time), then kept as `dead` for 30 days.
  Processed rows are deleted after 7 days. Each server only takes events it has a handler for.
  A row that goes `dead` writes an error line to the log; alerting on it is left to whoever
  watches the logs.
- **One row per provider id**: a text's row and a call's row are written under a Postgres advisory
  lock on the provider id, so a send and its receipt (or a dial and its webhook) never make two.

## Timezones and DST

Every contact time is worked out on the lead's own clock: the lead's set zone, else one read from
the phone number. A number that does not say (toll-free, a mixed-zone area code) is held hourly
until a person sets the zone, and paused for review after 3 days. Times use `Intl`, so DST changes
are handled the way the zone database says. Delays are added in real time (minutes).

## Compliance (configurable policy layer)

What the code enforces, and what it assumes. **This is not legal advice.** A lawyer should review it
before relying on it, especially the consent policy and the state list.

| Rule | How it is enforced | Configurable |
|---|---|---|
| Calling hours: US 8am–9pm local (47 CFR 64.1200(c)(1)); stricter states (FL, WA, OK, MD… 8am–8pm; TX 9am–9pm, Sun from noon); Canada 9am–9:30pm weekdays, 10am–6pm weekends (CRTC) | `call-windows.ts` `LEGAL_RULES`, on the lead's clock; texts follow the same window | Office quiet hours can only narrow it |
| State call caps: FL, MD, OK no more than 3 calls in any 24 hours | `call-windows.ts` `LEGAL_CALL_CAPS`, by the phone's area code; checked by the call worker against calls actually placed; the 4th waits, a callback over it goes to a person | No (an office cap can only be lower) |
| Opt-out by STOP and similar words, in English and French | Keyword match + AI intent; do-not-contact on every record with the phone; suppression list | No (always on) |
| Withdrawn consent | Ends every automated contact | No |
| Consent on record before contacting | `guardrails.consent.sms` / `.voice`: `any` (default) or `recorded` | Yes, per channel, Contact rules screen |
| Consent on record for imported leads (CRM, sheet, file) | `guardrails.consent.imports`: `any` (default) or `recorded`; both channels, callbacks included; the lead's origin comes from its lead source (`compliance/consent-standing.ts` `leadOrigin`) | Yes, Contact rules screen |
| CASL: implied consent to text runs out (Canadian numbers) | `guardrails.consent.casl`: on by default, inquiry 6 months, relationship 24; checked before each sequence or strategy text from `consent_records` and the lead (`smsConsentFor`); a text with no consent in force is skipped and the lead flagged | Yes: on/off and shorter periods, Contact rules screen |
| AI call identity | Every AI call and voicemail opens by saying it is an AI for the business; a script that leaves it out gets the sentence in front (`telnyx/call-disclosure.ts`) | No (always on) |
| Opt-out and number notices on AI calls | `org_settings.call_opt_out_notice`, `call_number_notice`, said with the greeting and in voicemails | Yes, AI Settings (off by default) |
| Manual leads without consent | Held in Consent Review (owner rule, 2026-11-26) | No |
| Sender identity and how to stop on texts | Footer on the first text (US) or every text (Canada), `sms-compliance.ts` | No |
| Daily caps, redial gap | Guardrails limits | Yes |

**Assumptions and legal facts behind them** (checked 2026-12-18 against the sources named):

- AI-generated voices count as "artificial" under the TCPA (FCC 24-17, Feb 2024). Calls to cell
  phones with an artificial voice need prior express consent, and telemarketing ones need prior
  express **written** consent (47 CFR 64.1200(a)(2)–(3)). The default policy (`any`) relies on
  the lead having filled in a form that carried that consent. Offices that cannot vouch for their
  forms should switch voice to `recorded`.
- The FCC's "one-to-one consent" rule was vacated (IMC v. FCC, 11th Cir., 2025-01-24). The code
  does not depend on it.
- Revocation: since 2025-04-11 a revocation by any reasonable means must be honoured, within
  10 business days at most (FCC 24-24). The parts about revoking all messages from a caller were
  delayed, then changed by FCC 26-67 (in force 2026-11-25). We honour opt-outs at once and across
  every record with the phone, which is stricter than required.
- Do Not Call: an existing business relationship lasts 18 months after a purchase and 3 months
  after an inquiry in the FCC rule (64.1200(f)(5)). The FTC's TSR now counts it in days (540 and
  90). It exempts from Do Not Call only, not from AI-voice consent. **The national DNC registry is
  not checked by the code.** That needs a registry subscription and is listed as open.
- Canada: CASL implied consent lasts 2 years after a purchase and 6 months after an inquiry
  (secondary sources; enforced as described above, a lawyer to confirm).
  Unsubscribes must be honoured within 10 business days. Automatic dialing-announcing devices need
  express consent. National DNCL internal lists must take effect within 14 days and be kept 3
  years. CRTC consultation 2026-132 is open. The CRTC pages could not be fetched on the review
  date, so these come from secondary sources.
- State mini-TCPA laws (FL, OK, MD and others) add consent and frequency rules. Calling hours and
  the "three calls per 24 hours on the same subject" caps are modelled. FL (§501.616(6)) and MD
  (Com. Law §14-4502(c)) were read in the statute text; OK (15 O.S. §775C.4, not §775C.3 as
  cited before) in the enacted 2022 bill. Oklahoma exempts licensed real estate agents from the
  whole act (§775C.5(23)); the rule is applied anyway. The cap counts every call to the number in
  a rolling 24 hours, callbacks included, which is stricter than the statutes may require. The
  open points are in section 0.6 of `follow-up-production-readiness.md`. The state is read from the area code, which can be
  wrong for a number that moved. MD's consent rule for automated calls (§14-4502(a)(3)) is not
  modelled beyond the office's consent policy.
- A callback request is consent to that one call, not to marketing calls in general. Whether it is
  enough for an AI voice call depends on what the lead said and where they are; the code does not
  decide this. It never lets a callback past opt-out, Do Not Call, withdrawn consent or a
  suppressed number, and under the `recorded` voice policy it sends a callback to a person.

## Consent evidence

`consent_records` holds the evidence behind each lead's consent, one row per piece: channel (sms,
voice, all), purpose (marketing, callback), basis (express, inquiry, relationship, request),
source, a small evidence note, obtained_at, expires_at, revoked_at and revoked_reason, recorded_by.
Rows are only added or marked withdrawn. A row given for a phone number counts for every lead with
that number in the same office.

Written by: a ticked consent box on a form or webhook, manual entry with consent, Consent Review
approval, START, a stranger's first text (inquiry), a callback request (voice, callback purpose,
24 hours, never counted as marketing consent) and `POST /v1/leads/:id/consent`. STOP or any opt-out
marks every live row for the lead and the number withdrawn (`lead/consent-records.ts`).

The lead's own `consent_status` stays what the US policy checks. The records decide CASL standing,
together with the lead's origin (a form, portal or first-text lead has an implied inquiry from its
last submission).

## Webhook delivery

Telnyx sends each event to the primary URL, then the failover URL if one is set. For texts it
repeats that once at once and then drops the event; for calls it retries 5xx, 408 and 429. Our
outbound calls carry their own `webhook_url`. Every event is checked against the account's Ed25519
public key (5 minutes tolerance). Hang-ups, inbound texts and delivery receipts are stored in
`webhook_events` before the 200 and replayed by the sweep; other call events are acted on at once.
Nothing fetches events Telnyx gave up on. `backend/scripts/check-telnyx-webhooks.ts` reads, without
changing anything, where each connected account sends its webhooks and whether a failover is set.

## Data model (changes in this round)

Migration `20261218000001_followup_engine_reliability` (additive, safe on a live database):

- `sequences.version` int, default 1. Bumped whenever the steps are replaced.
- `lead_events.idempotency_key` varchar(200) + partial unique index (`WHERE idempotency_key IS
  NOT NULL`). Existing rows have none.
- `webhook_events` table: provider, event_id (unique per provider), event_type, organization_id
  (cascade), payload, status, attempts, last_error, received_at, next_attempt_at, processed_at;
  indexes on (provider, event_id) and (status, next_attempt_at).

Migration `20261218000002_consent_records_and_call_disclosure` (additive):

- `consent_records` table, as above; indexes on (lead_id, created_at) and (organization_id,
  phone); cascades with its organization and lead.
- `org_settings.call_opt_out_notice` and `call_number_notice`, boolean, default false.
- `calls.opening_line` text: the first thing said on the call as sent, plus what was added.

Unchanged and reused: `sequence_enrollments` (status, stopped_reason, lease columns, one live per
lead), `lead_events` (history), `contact_suppressions`, `org_settings.outreach_strategy`
(guardrails JSON, now also `consent`).

## API and screens

- `GET /leads/:id/events` now returns `sequenceName` with each event. Its payload carries only
  the fields the History tab reads: provider ids, idempotency keys and SIP codes stay on the
  server. Nothing else changed shape.
- `GET /v1/sequences/enrollments` items gain `phase` and `callbackAt` (additive).
- Consent Review lists leads held by the consent policy beside manual ones (`kind`), and Canadian
  leads whose consent to text ran out (`kind: 'casl'`, shown as "Consent ran out").
- `GET /v1/leads/:id/consent` (records, origin, CASL standing) and `POST /v1/leads/:id/consent`
  (record express, inquiry or relationship evidence). No screen uses them yet.
- `GET`/`PATCH` of the assistant in AI Settings carry `opt_out_notice`, `number_notice` and the
  read-only `greeting_identity_added`.
- Lead window: a **History** tab, with one plain line per event, a badge (done, scheduled,
  skipped, waiting, failed, cancelled, blocked) and why.
- Contact rules: a **Consent** section with three checkboxes (texts, AI calls, imported leads)
  and a CASL row (on/off, inquiry and relationship months).
- AI Settings: "Say how to opt out" and "Say our phone number" switches; a warning under the
  greeting when it leaves out the identity.
- Sequence lead list: "Callback booked", "Lead is texting", "Sending now", and "needs a person"
  for a failed one.

## Files

| Area | Files |
|---|---|
| State model | `followup/execution-state.ts` |
| Gate | `compliance/outbound-gate.ts` |
| Runner | `followup/followup.runner.ts`, `followup/journey.ts` |
| Enrolments and history | `followup/followup.service.ts` |
| Calls | `telnyx/calls/call.worker.ts`, `call.types.ts`, `call.queue.ts`, `telnyx/activity.service.ts`, `telnyx/tools/callback.service.ts` |
| Legal hours and caps | `common/utils/call-windows.ts` (`LEGAL_RULES`, `LEGAL_CALL_CAPS`) |
| Conversation | `telnyx/chat-outcome.service.ts`, `telnyx/engine.service.ts` (`qualified`), `telnyx/inbound-sms.service.ts` |
| Webhooks | `telnyx/telnyx-webhook.controller.ts`, `telnyx/webhook-inbox.service.ts` |
| Consent | `lead/consent.ts`, `lead/consent-review.service.ts`, `lead/consent-records.ts`, `compliance/consent-standing.ts`, `telnyx/strategy-store.service.ts`, `lead/leads.controller.ts` (consent routes) |
| Call disclosures | `telnyx/call-disclosure.ts`, `telnyx/activity.service.ts` (`prepareAttach`, `keepOpening`), `telnyx/voicemail/voicemail.ts`, `telnyx/assistant.service.ts` (`disclosureOf`) |
| Ops check | `backend/scripts/check-telnyx-webhooks.ts` (read only) |
| Frontend | `components/leads/LeadHistory.tsx`, `utils/leadHistory.ts`, `components/views/ContactWindowCard.tsx`, `utils/journey.ts` (consent policy), `utils/enrollmentList.ts`, `components/leads/ConsentReviewPanel.tsx`, `components/views/AISettingsView.tsx` |
