# Free trial and access

Every organization gets 30 days free from its first sign-in. When they end it is locked until
RealtyVA staff give it more time in the admin console, normally after a demo. Subscriptions are not
open yet; a paid plan will count as access too, with no change to the lock.

## The rule

An organization may use the app when **either** is true (`backend/src/common/utils/org-access.ts`):

1. it has a paid subscription, or
2. `organization_trials.ends_at` is still in the future, by the server's clock.

"Ended" is never stored, so no job has to run for the lock to close or open. An organization with no
row yet is not locked. If the database cannot be read, nobody is locked.

## Settings (`backend/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `TRIAL_MODE` | `observe` | `observe`: count down and show it, only log what would be blocked. `enforce`: lock. `off`: no trials. |
| `TRIAL_DAYS` | `30` | Length of a new trial. Does not change trials already running. |
| `BILLING_CHECKOUT_ENABLED` | `0` | Stripe checkout. Keep off until subscriptions launch. |

**Set `TRIAL_MODE=enforce` and restart before the first trial ends** (30 days after the deploy).
Before that, look for `[observe] organization … would be blocked` in the log.

## When a trial starts

- New organization: at its first sign-in.
- Organizations from before this feature: at their next sign-in, or from the hourly job (minute 10)
  after the deploy, whichever is first. They get the full 30 days.
- The same owner (email or phone) signing up again, even after deleting the old account, carries on
  with the end date they had.

## What the lock stops

| Stops | Still works |
|---|---|
| AI calls, texts, follow-ups, scheduled outreach (also those already queued: they wait) | Signing in, reading everything |
| Every change through the API: leads, imports, members, settings, the assistant (also in Slack) | New leads arriving from forms, webhooks and CRMs |
| The AI answering a new text conversation | STOP and HELP replies, support, booking a demo |
| | Switching things off: disconnect, pause, cancel, delete |

The API lock is `backend/src/trial/access.guard.ts`. It refuses every change by default; a route that
must work without access is marked `@AllowWithoutAccess()`. Sending is stopped in
`backend/src/common/utils/org-suspension.ts`, the same place a suspension stops it.

Not stopped: inbound calls to a number whose Telnyx AI assistant answers by itself. Telnyx runs that
on the customer's own account.

## Giving access

Admin console → Organizations → the organization → Access → **Give access**. It applies at once (within
10 seconds on other servers), is written to the audit log, and emails the owner. The list can be
filtered by trial, ending in 7 days, ended, and given by us.

## Emails

To the owners, once each: 7 days before, 1 day before, and when it has ended (only in `enforce`).
