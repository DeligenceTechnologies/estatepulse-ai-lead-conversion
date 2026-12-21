# Follow-up engine audit (2026-12-18)

What the smart follow-up already did before this round of work, what was missing, and what was fixed.
Read with `smart-follow-up-architecture.md` (how it works now) and `smart-follow-up-qa-checklist.md`
(how to test it).

## What exists

There are two engines that contact a lead.

1. **New-lead outreach (the "strategy")**, `backend/src/telnyx/engine.service.ts`. It runs on
   in-memory timers, one per lead, minutes apart. `LeadWatcherService` picks leads up again after a
   restart. When the strategy ends without a result, the lead is parked in `follow_up` with a reason
   (no answer, not ready, callback requested).
2. **Follow-up sequences**, `backend/src/followup/followup.runner.ts`. These are DB-backed: every
   minute each server claims due rows of `sequence_enrollments` with `FOR UPDATE SKIP LOCKED` and a
   lease (`locked_by`, `locked_at`). Stuck leases are taken back, failures back off (2^n minutes,
   capped at 60), and after 6 tries the enrolment gives up.

Around them:

| Part | Where | What it does |
|---|---|---|
| Sequences and enrolments | `followup.service.ts`, `followup.prisma` | One live enrolment per lead (partial unique index). Status is active, paused, completed or stopped, plus a stop reason. Steps carry `onlyIf` conditions (last call missed, no reply). |
| Contact timing | `common/utils/quiet-hours.ts`, `call-windows.ts` | Times on the lead's clock: office quiet hours, days off, and the legal calling hours of the lead's state or province. DST is handled by `Intl`. Leads with no usable time zone are held, then paused after 3 days. |
| Contact limits | strategy guardrails (`org_settings.outreach_strategy`) | Calls and texts per day, redial gap, chat quiet time. |
| Calls | `telnyx/calls/call.worker.ts` (BullMQ) | Checks the lead again right before dialing; handles concurrency slots, capacity and transient dial errors. |
| Callbacks | `telnyx/tools/callback.service.ts` | A callback at an exact time stops the sequence (resumable), retries on a miss, then sends the lead back to the sequence it left or to the no-answer one. |
| Inbound texts | `telnyx/inbound-sms.service.ts` | Keywords (STOP, START, HELP, French too), AI intent check, opt-outs (`contact_suppressions`), a takeover by an agent. |
| Chat outcome | `telnyx/chat-outcome.service.ts` | Acts on a whole chat about 2 minutes after it goes quiet: hot, not interested, callback, do not contact. |
| Webhooks | `telnyx/telnyx-webhook.controller.ts` | Signature-checked, answered 200 at once, processed after the response. |
| History | `lead_events` | Status moves, steps sent, held, skipped and failed, calls ended, callbacks. |

These parts already worked as they should: the atomic claim and lease, the re-check of the lead
before each send, legal hours on the lead's clock, exact-time callbacks with retry and return to the
sequence, opt-out by keyword and by AI intent (failing safe), row locking on a call's hang-up, the
resume rule (a lead back in a sequence it left part-way goes on from its step), keeping the step
position when steps are edited, and review flags for leads nobody would otherwise look at.

## What was missing or wrong

| # | Problem | Effect | Status |
|---|---|---|---|
| 1 | Runner writes (defer, advance, finish, pause, back-off) were plain `update` by id | A run could overwrite a stop or pause that came in while it worked, for example turn `stopped` back into `paused` | Fixed: every write is guarded by "still active and still held by this server" |
| 2 | No history of enrolment moves | Nobody could see when or why a sequence was joined, paused, resumed or ended | Fixed: `sequence_*` lead events, written in the same transaction as the move |
| 3 | Sending was not at-most-once across a crash | A server dying after sending but before recording could send a step twice after restart | Fixed: each try of a step is claimed under an idempotency key (unique index) before it goes out |
| 4 | A provider failure counted as a missed call | "Text if the call was missed" went out for calls that never rang | Fixed: `failed` and `invalid_number` are "not reached", not missed |
| 5 | No retry for a call that failed on the carrier's side | The lead lost a call through no fault of their own | Fixed: placed once more 10 minutes later, for the same enrolment and step |
| 6 | Call jobs were not tied to the enrolment that queued them | A call from an old enrolment could ring after the lead re-joined the same sequence | Fixed: jobs carry `enrollmentId` and `step`; the worker checks that exact enrolment |
| 7 | Dropped calls left no trace | "The AI was going to call and didn't" had no answer | Fixed: `call_dropped` event with the reason |
| 8 | Giving up after 6 tries told no one | The lead sat in a stopped sequence silently | Fixed: stopped as `failed`, logged, lead flagged for a person |
| 9 | A lead with a result (booked, hot, closed…) could be added to a sales sequence | Wrong messages to finished leads | Fixed: refused, with a clear reason (also in the assistant) |
| 10 | A repeated `call.hangup` webhook ran the callback logic twice | Could use up a callback retry | Fixed: callback follow-up runs only when this hang-up ended the call |
| 11 | The same inbound text delivered twice at once could be stored and acted on twice | Duplicate AI handling, double opt-out messages | Fixed: stored under an advisory lock on the provider message id; same for the AI reply |
| 12 | Out-of-order delivery receipts could downgrade `delivered` back to `sent` | Wrong delivery status | Fixed: a non-final receipt never overwrites a final one |
| 13 | Webhook work lived only in memory after the 200 | A restart mid-processing lost the event (a STOP, a hang-up) | Fixed: `webhook_events` inbox with a retry sweep |
| 14 | A no-answer lead who replied with real interest stayed in the no-answer sequence | Kept getting "sorry we missed you" style messages | Fixed: moved to the sequence for their score (warm or cold) |
| 15 | A callback request with no time set and no callback sequence could lapse | The lead asked to be called and nobody did | Fixed: flagged for a person |
| 16 | A callback call that could not be placed (provider refusal) lapsed | Same | Fixed: flagged for a person |
| 17 | No way to require consent on record | Offices with a stricter policy had no setting | Added: per-channel consent policy, off by default |
| 18 | Sequences had no version | A step's history could not say which edit of the sequence sent it | Added: `sequences.version`, bumped on each step edit, in every step event |
| 19 | The lead events API returned raw payloads | Provider ids and internal keys reached the browser | Fixed: only the fields the History tab reads are returned |
| 20 | No lead-level history screen | Agents could not see what the automation did | Added: History tab in the lead window |

## What was looked at and left as is

- **The new-lead strategy keeps its in-memory timers.** Recovery after a restart already works
  through the watcher. Moving it to the database would be a larger rewrite with no reported problem
  behind it.
- **Duplicate runners across servers (multi-instance new-lead strategy).** This was deferred by the
  owner on 2026-11-26 and is still deferred.
- **Telnyx STOP and START.** Telnyx blocks a number at the carrier level after STOP. Texting START
  records consent but keeps outreach paused; whether it should resume on its own is an open owner
  decision (2026-11-30).
