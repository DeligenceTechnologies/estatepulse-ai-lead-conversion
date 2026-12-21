# Smart follow-up: QA checklist

How to check the follow-up automation, what the automated tests cover, and what they returned on
2026-12-18 (after the third, "final remaining gaps" pass of the production readiness audit). How it works: `smart-follow-up-architecture.md`.
What the audit found and fixed: `follow-up-production-readiness.md`.

**Never test against real leads.** Automated tests use fake Telnyx and fake AI. For a live phone
test, set `CONTACT_ONLY_NUMBERS` to your own test numbers, so the server refuses every other number.

## Automated results (2026-12-18, run on this branch after the complex-sequence pass)

| Suite | Command | Result |
|---|---|---|
| Backend type-check | `cd backend && npx tsc --noEmit -p tsconfig.json` | clean |
| Backend unit tests | `cd backend && npx vitest run` | 161 files, 2003 passed, 0 failed |
| All integration suites (estate_sunny + local Redis) | `cd backend && npx vitest run -c vitest.integration.config.ts` | 11 files, 114 tests, all passed |
| of which: complex sequences (new) | `… src/followup/followup-complex.int.ts` | passed (18 scenarios; 3 bugs found and fixed, see below) |
| of which: follow-up flow | `… src/followup/followup-flow.int.ts` | passed (22 scenarios) |
| of which: outreach flow | `… src/telnyx/outreach-flow.int.ts` | passed (24 scenarios) |
| of which: consent records | `… src/lead/consent-records.int.ts` | 12 passed |
| of which: lead route isolation | `… src/lead/lead-routes-isolation.int.ts` | 65 passed (the two consent routes added) |
| of which: assistant bulk actions | `… src/assistant/assistant-bulk.int.ts` | 6 passed (fixture fixed, one test added) |
| of which: assistant refs, outreach control, assistant retention, assistant activity, dial claim (real Redis) | | 17, 5, 2, 2, 2 passed |
| Frontend type-check | `cd frontend && npx tsc --noEmit -p tsconfig.json` | clean |
| Frontend unit tests | `cd frontend && npx vitest run` | 45 files, 401 passed, 0 failed |
| Backend build | `cd backend && npm run build` | exit 0 |
| Frontend build (app + admin) | `cd frontend && npm run build` | exit 0 (only the usual chunk-size warning) |

The complex-sequence pass changed only backend files (the call worker, the runner's call jobs and
the lead consent route), so the frontend rows are from the third pass and were not run again.

The real-database suites make their own organization, use fake providers and delete everything
afterwards. A check after the run found no test organizations, leads, consent rows or inbox rows
left behind, and no test keys in Redis. "Unique constraint failed on idempotency_key" lines in the
log come from tests that replay a step on purpose.

No live calls or texts were made. The only Telnyx API calls were the read-only GETs of
`backend/scripts/check-telnyx-webhooks.ts` against the dev account.

## What the automated tests cover

**Call outcomes** (`followup.runner.spec.ts`, `journey.spec.ts`, `call.worker.spec.ts`,
`activity.calls.spec.ts`, `followup-flow.int.ts`):

- [x] no answer, voicemail, busy, declined, hung up at once: missed; "text if missed" goes
- [x] provider failure: not missed; placed once more after 10 min for the same enrolment and step; after a second failure "text if missed" is skipped (unit + real DB R4)
- [x] number does not exist: not missed; lead marked invalid
- [x] answered and talked: the sequence stops; the call's scoring decides what is next; no score in time means a person is flagged
- [x] a call still queued, ringing or live: the next step waits
- [x] the same hang-up webhook twice: the call is closed once and the callback follow-up runs once
- [x] a queued call for a lead who opted out, was booked, left the sequence or whose number opted out elsewhere: dropped, with a `call_dropped` line saying why and which enrolment queued it
- [x] a call job for an old enrolment does not ring after the lead re-joined the same sequence (checked by enrolment id)
- [x] a callback the provider refuses, or whose job runs out of tries: a person is flagged
- [x] the server stops while the dial request is out: the call is not dialled again; if Telnyx placed it, the call is picked up from its first signed webhook and the AI joins; if not, it is dropped (a callback is flagged for a person)
- [x] a dial that timed out (Telnyx may have placed it): not retried
- [x] a retry of a failed dial does not ring if the first try got through after all
- [x] a call already live on the same number blocks a second one, for every purpose
- [x] two jobs for the same number at the same moment: only one dials (a short Redis claim on the number, checked again while held; unit + real Redis)
- [x] a sequence call still waiting in the queue holds the next step (no second call queued behind it)
- [x] a queued sequence call whose step the sequence has already passed is dropped
- [x] Florida, Maryland and Oklahoma numbers: no more than 3 calls in any 24 hours; the 4th waits; a callback over the cap goes to a person
- [x] the same call recorded once when the webhook and the worker record it at the same moment (real DB R11)

**SMS outcomes** (`inbound-sms.service.spec.ts`, `sms.service.spec.ts`, runner specs):

- [x] Telnyx down or rate-limited: retried after 1, then 5 minutes, then recorded as failed
- [x] timeout: not retried (it may have gone out)
- [x] STOP from Telnyx (40300): number opted out, sequence ends
- [x] the same inbound text delivered twice at once: stored and acted on once
- [x] the AI's reply receipt delivered twice at once: stored once
- [x] receipts out of order: a "sent" never overwrites "delivered" or "failed"
- [x] a sequence text carries one idempotency key per step to Telnyx, in the format Telnyx accepts (letters, digits, `-`, `_`), the same on every try
- [x] a text we sent and its receipt make one message row (real DB R10)
- [x] an inbound text replayed by the inbox after a crash is acted on (a STOP is honoured), with no second confirmation text
- [x] a "text me back" text sends the same Telnyx key on every try, so a retry after a timeout can't text twice

**Conversation** (`chat-outcome.service.spec.ts`, `engine.service.spec.ts`, real DB S1–S3c, R5):

- [x] reply, then silence: the sequence goes on once the chat is quiet (S1)
- [x] in the no-answer sequence, replied with what they want: moved to the warm or cold sequence (unit + R5)
- [x] "ok thanks" only: nothing moves
- [x] a reply alone never makes the lead hot
- [x] "call me in 5 min": exact callback, sequence stops; missed means back to the same step (S2)
- [x] asked for a call, no time set: the callback sequence (S2c); with none, a person is flagged
- [x] not interested: sequence ends at once (S3a); asks for a person: hot, alert, ends (S3b)
- [x] texted after the sequence ended: flagged for a person (E6)

**Sequence engine** (runner and service specs, `execution-state.spec.ts`, real DB R1–R3):

- [x] every enrolment move writes its history line with the reason, in the same transaction (R1)
- [x] invalid moves refused (a paused enrolment never completes, an ended one never restarts)
- [x] phases: scheduled, executing, waiting for response, conversation active, callback pending, paused, transferred, suppressed, failed, completed, stopped
- [x] a step claimed by a run that died after sending is not sent again after a restart (unit + R2: the database refuses the second claim)
- [x] a step claimed by a run that died before sending goes out once after a restart, under the same Telnyx key; if the first send did reach Telnyx, Telnyx answers the resend and the lead gets one text (R7)
- [x] a claim older than 12 hours with nothing on record: not sent, a person is asked to check (unit + R8)
- [x] a lead with a pending callback waits for it, even in a sequence added by hand (unit + R9)
- [x] a step finishing after its sequence was edited does not overwrite the new step position
- [x] a stop that lands while a run holds the step wins: nothing sent, still stopped (R3)
- [x] every runner write is guarded (still active and held by this server)
- [x] the last try of a failing step: stopped as failed, logged, person flagged
- [x] a step already sent is not sent again after the steps were reordered
- [x] a lead with a result (booked, hot, closed…) is not added to a sequence, by hand or by the assistant

**Timing** (existing specs, still green): quiet hours and legal hours on the lead's clock, Toronto
06:00 held to 09:00, toll-free or ambiguous zone held and paused after 3 days, daily limits and the
redial gap move a step later without dropping it, chat quiet time.

**Reliability** (`webhook-inbox.service.spec.ts`, `telnyx-webhook.signature.spec.ts`, real DB R6):
webhook stored before Telnyx gets its 200, so a crash after the 200 loses nothing; if the store
fails the server answers 500 and Telnyx sends it again; a repeat is dropped; a failed one kept with
its error and run again by the sweep; dead after 3 tries, with an error line in the log; old rows
deleted; a server only takes events it has a handler for.

**Compliance** (`outbound-gate.spec.ts`, `consent-review.spec.ts`, runner, worker and engine specs):

- [x] opt-out on this record or on the phone number ends every purpose, callbacks included
- [x] withdrawn consent ends everything; a merged lead is never contacted through its old record
- [x] consent policy "recorded": sequence steps held and the lead flagged once; new-lead texts skipped; calls held by the worker; a callback the lead asked for is not made by the AI without recorded consent, a person is asked to call instead
- [x] the AI's callback tool refuses a lead on Do Not Call, with withdrawn consent, or whose number opted out
- [x] default policy: pending consent does not hold a form or CRM lead
- [x] Consent Review lists policy-held leads; approving records consent without unpausing them; a revoked lead is never approved back
- [x] consent evidence: a row for a ticked consent box, manual entry with consent, Consent Review approval, START, a stranger's first text (inquiry) and a callback request (one call only); STOP withdraws every row for the lead and its number and keeps them
- [x] a person records evidence through `POST /v1/leads/:id/consent`; refused for an opted-out lead, a lead in Consent Review, a future date, another office's lead
- [x] imports rule: CRM, sheet and file leads held on both channels (callbacks included, in the worker and the AI tool) while form leads go; off by default
- [x] CASL: a Canadian number's text is skipped once implied consent ran out (inquiry 6 months, relationship 24, office can shorten), the lead is flagged and listed as "Consent ran out", the sequence moves on; express consent never runs out; a withdrawn record or a callback request does not count; US numbers and an office with the rule off are not checked; recording consent clears the flag
- [x] AI calls: a greeting that does not say it is an AI for the business in its first two sentences gets "This is an AI assistant calling on behalf of …" in front; the opt-out and number notices go before the closing question; the line sent is kept on the call (not when Telnyx refused it); voicemails the same
- [x] AI Settings flags a greeting without the identity; the notices are saved on the office and never sent to Telnyx
- [x] state rule sources: Florida, Maryland (statute text), Oklahoma (enacted bill, §775C.4); every cap says what it leaves open

## Complex sequences, step by step (`followup-complex.int.ts`)

Long sequences with conditions, run on the real database and a real call queue (BullMQ on local
Redis, under a throwaway prefix). The real runner decides each step. The real call worker takes each
queued call and decides whether to dial it. Calls end through the same hang-up code the Telnyx
webhook runs. Only Telnyx and the AI are stand-ins, so nothing reaches a phone. Leads get a time zone
where it is early afternoon at the time of the run, so the suite runs at any hour. The phone number
still decides the state rules, the Florida cap and CASL.

The sequences used:

- "No answer, nine steps": call (leave voicemail), text if missed, call next day (no voicemail),
  text if missed, text if no reply, call, text if missed, text if no reply, final call. Close-out
  after 24 hours marks the lead unresponsive.
- "Warm lead, six steps": text, call, text if missed, text if no reply, call (leave voicemail),
  text. Close-out after 48 hours keeps the lead in follow-up.
- Three short ones: 3 texts and 2 calls at once (limits), 4 calls in a row (Florida), and one call
  plus one text (nothing gets through). One more is edited while it runs.

Result on 2026-12-18: 18 of 18 scenarios pass.

- [x] X1 the lead never answers: 4 calls (voicemail left, then skipped, as each step says), 5 texts with the lead's details filled in, every "only if" met and logged, nothing sent while a call was queued or ringing; closed out after 24 h as unresponsive
- [x] X2a a Telnyx 503 on the dial is tried once more after 10 min; a call the carrier failed is placed again before "text if missed" is judged; the text follows the real miss; a D50 on the next dial marks the lead invalid and ends the sequence
- [x] X2b the lead talks and is scored warm: nothing goes while the analysis is pending; the sequence ends (lead_talked) and the lead goes back into the same sequence at the next step; that "text if missed" step and the "no reply" step after it are skipped; the next call goes
- [x] X2c the lead talks and no analysis comes: held 10 min, then stopped and flagged for a person
- [x] X3 the lead texts back: no call into the chat (the runner and the worker both wait for the quiet time); the redial gap after a declined call holds the next call; a text after a missed call skips "text if missed" and, through it, the "no reply" step; a later real miss is texted; close-out says they responded and asks an agent
- [x] X4a 2 texts and 1 call a day: the third text and the second call wait for the lead's next day, then go
- [x] X4b two lead records with one number: the second text waits 10 min; the day's texts count for the number
- [x] X4c two lead records with one number, both calls queued before either rang: never two calls at once, and only one call that day (a bug, fixed below)
- [x] X5 office quiet hours and day off on the lead's clock: they hold the step and a call already queued; a callback the lead asked for still goes on the day off
- [x] X6 Florida: the 4th call in 24 hours waits until a day after the first, also for another record with the number; a callback over the cap goes to a person; after 24 h the 4th call goes
- [x] X7 consent rules: an imported lead is held on calls and flagged, a form lead goes; a call queued before the rule is held by the worker; recording consent releases both and takes the lead out of Consent Review (a bug, fixed below); with texts set to "recorded" the call goes and the text waits
- [x] X8 Toronto lead with an 8-month-old inquiry: calls go, texts are skipped (never held) and flagged, the "no reply" text after a skipped one is skipped too; recording a fresh inquiry clears the flag and the next text goes
- [x] X9 STOP with a call queued and a second record on the number: both do-not-contact, both sequences stop, consent withdrawn, neither queued call placed
- [x] X10 sequence switched off with a call queued, edited, switched on: the runner and the worker wait while it is off; a step added before the lead's place is not sent, one added after is; the queued call is placed once (a bug, fixed below); a condition that no longer follows a call is dropped by the edit
- [x] X11 "call me in 5 minutes" mid-sequence, missed twice: the job waits for its time, one retry after 15 min, then back in the same sequence at the same step; its next call waits for the chat to go quiet
- [x] X12 the lead books while a call is queued: the sequence ends and the call is not placed
- [x] X13 nothing gets through: the failed call is placed once more, the text is retried after a passing error and then fails; close-out does not mark the lead unresponsive, a person checks the number
- [x] X14 the warm sequence runs out: all six steps go; after 48 h it completes and the lead stays in follow-up

**Bugs this suite found, all fixed on this branch:**

1. **Two lead records with one number could both be called the same day, one right after the
   other.** The office's calls-a-day limit and the 10-minute gap between touches count per number
   across lead records. But they were checked only when a step queued its call. When both records
   queued a call before either rang, the worker placed both. Now the worker checks the limit again
   before it dials a sequence call, while it holds the number's claim. The one retry of a call the
   carrier failed is not held by it, because that call never reached the lead. Callbacks are not
   held by it either. (`call.worker.ts`)
2. **Editing a sequence could drop a call that was waiting in the queue.** Saving the steps
   renumbers them, and a step added in front of the lead's place moves the lead down. The worker
   compared the call's old step number with the lead's new place, decided the lead had moved past
   it, and dropped the call. The lead never got it. Calls now carry their step's id, and the worker
   finds the step's place by that id. Calls queued before this change still use the number.
   (`call.types.ts`, `followup.runner.ts`, `call.worker.ts`)
3. **Recording express consent on the lead page left the lead in Consent Review.** The held steps
   went at their next look, but "Waiting for consent on record before the AI contacts them" stayed.
   Express consent now clears that flag too. An inquiry alone does not, because it does not mark
   the lead as consenting. (`leads.controller.ts`)

Not covered here: the new-lead strategy's own calls (source `strategy`). The strategy also checks
the per-number limit only when it queues a call (`EngineService.fireStep`), so bug 1 very likely
applies to two new leads with one number as well. The fix above is for sequence calls only. The
strategy was not changed or tested for this.

## Live phone test (2026-12-21)

Run on a local backend (built 2026-12-18 from this branch) against estate_sunny, with
`CONTACT_ONLY_NUMBERS` set to one Indian test phone, `STRATEGY_ENGINE=1`, and ngrok for the Telnyx
webhooks. Real Telnyx calls, texts and AI.

Setup: one sequence with no category, "call, then a text 1 minute later only if the call was
missed". Two lead records (A and B) with the same phone, both added at the same moment. India was
added to the office's allowed countries for the test and removed afterwards.

| Time (IST) | What happened | Result |
|---|---|---|
| 10:10 | B's call queued first. A's call waited: "another call to the number is being dialed" | ok |
| 10:10:34 | B's call rang, not picked up, went to voicemail after 24 s, the AI left a message | ok |
| 10:11:14 | A's call held: "another lead with this number was sent one of our calls less than 10 min ago" | ok, bug 1 fix seen live |
| 10:12:10 | B's text sent ("only if missed" was met). It arrived on the phone | ok |
| 10:20:12 | A's call rang, exactly 10 minutes after B's | ok |
| 10:20:25 | Picked up, talked 50 s. Saved as connected, answered by a person | ok |
| 10:21:31 | A's sequence stopped with "lead talked". A's text was not sent | ok |

One thing seen, caused by the test setup and not by the engine: 6 seconds after A's call, the
strategy watcher moved A from "engaged" back to "follow up" ("Strategy interrupted"). The test leads
were written straight into the database as `follow_up`, so they had no "left the strategy" event,
and the watcher took A for a stuck new lead. Real leads reach follow-up through a status change
that writes that event. A lead that is put in follow-up some other way (an import that writes the
status directly) and later talks on a call would see the same thing.

Telnyx key replay, same day, same phone: the real `SmsService.sendSms` sent one text twice with
one key in our own format (with colons). The key went as its 64-character hash and Telnyx took it.
The first send answered 200, the second 200 with `Idempotent-Replayed: true` and the same message
id, and Telnyx showed that one message as delivered. The phone got the text once. A number off the `CONTACT_ONLY_NUMBERS` list
was refused before any request reached Telnyx.

Not checked: the 1-hour close-out of B (the test data was removed before it was due). Replies from
the lead (a text back, STOP) could not be tried live: the test phone is Indian and cannot text our
US number. The automated tests cover them.

## Manual checks before release

Do these on a dev server with `CONTACT_ONLY_NUMBERS` set to your own phones.

1. **History tab.** Open a lead that has been through a sequence. The History tab shows joins,
   steps sent or skipped with why, calls and their outcomes, and the stop with its reason. No ids
   or raw JSON are shown.
2. **No-answer, then reply.** Put a test lead in the no-answer sequence. Let the first call ring
   out. The "missed you" text arrives. Reply "yes, looking for a 2 bed in the next 2 months". About
   2 minutes after the chat goes quiet, the lead's sequence list shows them in the warm sequence,
   and History shows "Moved to another sequence".
3. **Callback.** Reply "call me in 5 minutes". The sequence list shows "Callback booked · Calls in
   5 min". The phone rings at that time. Don't answer it: after the office's retries, the lead is
   back in the sequence at the step it was on.
4. **STOP.** Reply STOP. Every sequence for that phone ends. History shows the opt-out. No further
   call rings, even one already queued.
5. **Consent setting.** Under Contact rules, tick "Text only leads with recorded consent" and save.
   Add a lead by webhook (consent pending). Its texts wait, and it appears in Consent Review marked
   "Consent setting". Mark consent given: the held text goes at the next check (within an hour).
   Untick the box afterwards.
6. **Restart.** While a lead has a step due, restart the backend. The step goes once, not twice.
7. **Sequence list.** While the lead is texting, the row reads "Lead is texting". A finished
   sequence reads "Finished", and a failed one reads "needs a person".
8. **Restart during a call dial.** Put a test lead's call step due. Restart the backend (`pm2
   reload`) a second after the worker log shows the dial. The phone rings once. If it rang, the AI
   speaks and the call shows in History; if it didn't, History shows the call dropped. It never
   rings twice.
9. **Webhook down.** Stop the backend for 30 seconds while a test call ends. Start it again. Check
   `webhook_events`: if Telnyx retried, the hangup is there once and the call is closed. If Telnyx
   gave up, note it (see the readiness report: events lost while the server is down are a known gap).
10. **Dead inbox rows.** In `webhook_events`, set one row's `status` to `failed` and `attempts` to
    3. Wait for the sweep (1 minute). The backend log shows an error line naming the provider and
    event type.
11. **Florida cap.** Give a test lead a `+1 305` number that forwards to your phone (or use a test
    number with a Florida area code). Let the sequence place three calls within a day. The fourth
    call waits until 24 hours after the first; History shows the hold.
12. **Callback under the "recorded" policy.** Tick "AI-call only leads with recorded consent". On a
    lead with pending consent, text "call me in 5 minutes". The AI says a team member will call;
    no call rings; the lead is flagged for a person. Untick the box afterwards.
13. **A call waiting in the queue.** Use a test sequence with two call steps, the second 30
    minutes after the first. Start it for a test lead shortly before the office's calling hours
    end, so the first call waits in the queue overnight. When the hours open, one call rings; the
    second step waits for it to finish and does not ring at the same time.
14. **STOP after a restart.** Stop the backend, text STOP from a test phone, start it again. If
    Telnyx retried the webhook, the number is opted out and only one confirmation text arrives.
15. **AI opening line.** In AI Settings, set the greeting to "Hi {{firstName}}, it's Sarah! Got a
    minute?" and save: the form warns that the identity sentence will be said first. Place a test
    call: the phone hears "This is an AI assistant calling on behalf of <office>." first. The
    call's `opening_line` holds what was sent, ending "[added: ai_identity]". Put the greeting back.
16. **Notices.** Turn on "Say how to opt out" and "Say our phone number". Place a test call: both
    lines come before the closing question. Let one go to voicemail: the message says it is the AI
    assistant and ends with "text STOP" and the number. Turn them off afterwards.
17. **CASL.** Give a test lead a Canadian test number (a phone with a 416 or 604 area code, in
    `CONTACT_ONLY_NUMBERS`), created from a form more than 6 months ago (set `created_at` on the dev
    database). Its sequence text step is skipped, the lead shows in Consent Review as "Consent ran
    out", and the next call step still runs. Approve it: the next text goes.
18. **Imports rule.** Tick "Imported leads (CRM, spreadsheet, file) only with recorded consent".
    A test lead synced from a sheet with pending consent gets no AI call or text and is flagged; a
    lead from a form does. Untick afterwards.
19. **Webhook settings.** Run `cd backend && npx vite-node -c vitest.config.ts
    scripts/check-telnyx-webhooks.ts`. Every messaging profile and Call Control app should show a
    failover URL on a different host from the primary. On 2026-12-18 none had one (dev database).

## Things that need real credentials or a decision

- A live Telnyx run of the provider-failure retry. A real carrier failure can't be produced on
  demand; it is covered with stored call outcomes only.
- The Telnyx `Idempotency-Key` replay, which has not been seen against the live API. Send one
  test text twice with the same key to a `CONTACT_ONLY_NUMBERS` phone: the second answer should
  carry `Idempotent-Replayed: true` and the phone should get one text.
- Telnyx's webhook retry and failover delivery feeding the inbox (as above). No failover URL is
  set on the accounts checked; production was not checked (it needs the production database).
- The national Do Not Call registry check (US) and the Canadian DNCL check, which need registry
  subscriptions; not built.
- A legal review of the consent default, the state calling-hours list and the state call caps
  (open points in section 0.6 of `follow-up-production-readiness.md`), the AI call script (0.4)
  and the CASL periods (0.3).
- Business decisions: the imports rule, CASL expiry on by default for Canadian numbers, and the
  opt-out and number notices (all in section 0.7 of the readiness report).
