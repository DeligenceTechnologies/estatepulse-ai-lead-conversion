# AI credit management (design for later)

Status: **design only.** Nothing in this document is built yet except what the
"Built today" section lists. It describes how RealtyVA will sell and spend AI
credits once the subscription model is ready, on top of what already exists.

## Two ways a request is paid for

| | **APP_KEY** (RealtyVA's AI) | **PERSONAL_KEY** (bring your own key) |
|---|---|---|
| Whose API key answers | RealtyVA's, from the server's `.env` | The organization's own Anthropic or OpenAI key, connected by an owner |
| Who pays the provider | RealtyVA | The organization, directly to its provider |
| Counts toward the organization's monthly allowance | Yes (today) | No |
| Deducts application credits | **Yes (later)**: from actual usage and the pricing rules | **Never** |
| Recorded in `ai_usage_events` | Yes, with `cost_micros` | Yes, tokens only (`cost_micros` null) |

The rule that matters most: **a PERSONAL_KEY request never touches credits**,
whatever happens to the request. Every credit code path checks `mode = APP_KEY`
first, and the ledger refuses an entry tied to a PERSONAL_KEY usage event.

## Built today (the foundation credits will stand on)

- `organization_ai_settings`: each organization's mode (`APP_KEY` / `PERSONAL_KEY`),
  provider, model, and its own key sealed with AES-256-GCM (`AI_KEY_ENCRYPTION_KEY`).
  Set by an owner in Settings › AI Connection; every member of the organization uses it.
- `ai_usage_events`: one row per AI request: org, user, provider, model, feature,
  mode, the tokens the provider reported (input, output, cache read and write,
  total), status, error category, and for APP_KEY the cost in micro-dollars at
  the admin price list (`ai_model_prices`). Never the prompt or the answer.
- `assistant_usage`: the organization's monthly spend for APP_KEY requests, checked
  against the plan allowance (`assistantMonthlyBudgetMicros`) before each request.
- `ai_model_prices`: what each model costs RealtyVA per million tokens, edited in
  the admin console. Already used to cost every APP_KEY request.
- `RoutedModelProvider` (`backend/src/assistant/platform/routed.provider.ts`): the
  one place every assistant request passes. It decides the key, and records the
  usage event after the provider answers. The credit deduction hooks in here.

## Who holds credits

Credits belong to the **organization** (billing is per organization, see
`BILLING_ARCHITECTURE.md`). Members spend from the organization's pool. An owner can
optionally cap a member (per-user monthly limit), stored as a column on the
membership or a small `ai_credit_limits` table. A single-member organization is the
same model with one member.

## Data model (planned)

```
ai_credit_accounts
  id, organization_id (unique), balance_micro_credits BIGINT, -- never negative except by an admin
  low_balance_threshold BIGINT, updated_at

ai_credit_transactions                -- append-only ledger; balance = sum of amounts
  id, organization_id, account_id,
  kind: grant | purchase | subscription_refill | usage | refund | adjustment | expiry
  amount_micro_credits BIGINT,         -- + adds, - spends
  balance_after BIGINT,
  usage_event_id UUID NULL UNIQUE,     -- one deduction per usage event (idempotency)
  stripe_object_id VARCHAR NULL UNIQUE,-- one credit per payment/invoice (idempotency)
  idempotency_key VARCHAR NULL UNIQUE,
  actor_type, actor_id, reason, created_at

ai_credit_pricing                      -- the token → credit rules
  id, provider, model (prefix match, like ai_model_prices),
  credits_per_million_input, credits_per_million_output,
  credits_per_million_cache_read, credits_per_million_cache_write,
  minimum_credits_per_request, effective_from, effective_to
```

The ledger is the source of truth; `balance_micro_credits` on the account is a
cached total updated in the same transaction as each ledger row.

## Token-to-credit conversion

1. The provider reports actual usage (already stored on the usage event).
2. Find the pricing row for `(provider, model)` in force at the request's time
   (longest model prefix wins, like `ai_model_prices`).
3. `credits = ceil(input × in_rate + output × out_rate + cache_read × cr_rate +
   cache_write × cw_rate) / 1e6`, then at least `minimum_credits_per_request`.
4. Store the pricing row id on the transaction, so a later price change never
   rewrites history.

Credits are an abstract unit (e.g. 1 credit = $0.001 of list price plus margin).
Keeping credit prices separate from `ai_model_prices` (what RealtyVA pays) lets
the margin change without touching cost tracking, and lets one credit price
cover several models.

## Deduction flow (APP_KEY only)

```
admit request
  ├─ mode = PERSONAL_KEY → skip every credit step
  └─ mode = APP_KEY
       ├─ balance ≤ 0 (or below the per-request minimum) → 402 AI_CREDITS_EXHAUSTED, nothing sent
       ├─ call the provider
       ├─ success → usage event written → deduct in ONE transaction:
       │     insert ai_credit_transactions(kind=usage, usage_event_id, amount=-credits)
       │     update ai_credit_accounts set balance = balance - credits
       └─ failure → usage event (FAILED, no tokens) → no deduction
```

- Deduct **after** the provider answers, from the tokens it reported. Never
  estimate when the provider reported actual usage.
- The check before the request is a soft gate: a request can take the balance
  slightly below zero (one request's worth). That is simpler and fairer than
  reserving an estimate, and it is bounded by the per-request token cap.
- A multi-step answer (tool calls) is several provider requests: one usage
  event and one deduction each.

## Failed requests and refunds

- A request that failed with no reported usage costs nothing: there is no
  deduction to refund.
- A provider that reports usage on a failed or cut-off request (e.g. a stream
  stopped midway) is charged for the tokens it reported, exactly as RealtyVA is.
- Refunds are new ledger rows (`kind = refund`, positive amount, `reason`,
  pointing at the original transaction). Rows are never edited or deleted.
- Support can refund from the admin console; each refund is audit-logged.

## Idempotency (no double deductions)

- `ai_credit_transactions.usage_event_id` is **unique**: a retry, a crash after
  the insert, or a second worker cannot deduct twice for one request. Insert
  with `ON CONFLICT DO NOTHING` and treat the conflict as "already done".
- Purchases: `stripe_object_id` unique (the Checkout Session or invoice id), so a
  replayed webhook credits once. This matches how billing webhooks are already
  stored once and processed once (`billing_events.stripe_event_id`).
- Admin grants and adjustments carry an `idempotency_key` sent by the console.
- Balance updates use `balance = balance - x` in SQL (never read-modify-write
  in JavaScript), inside the same transaction as the ledger insert.

## Purchases and subscriptions

- **Subscription refill**: each plan includes N credits per billing period.
  On `invoice.paid` for the subscription (already handled by
  `SubscriptionSyncService`), add a `subscription_refill` row. Optionally
  expire unused refill credits at period end (`kind = expiry`).
- **Top-ups**: one-off Stripe Checkout for credit packs. The browser chooses a
  pack id only; the price and credit amount are resolved on the server, as
  plans are today. Credits are added only from the verified webhook, never from
  the success page.
- **Auto-recharge** (later): when the balance falls below a threshold, charge
  the saved payment method for a pack, with a monthly cap set by the owner.

## Balance display and low-credit warnings

- Settings › AI Connection already shows a "AI credits: coming soon"
  placeholder in APP_KEY mode; it becomes the balance, this period's usage in
  credits, and a "Buy credits" button for owners.
- Warnings at the owner-set threshold and at 0: an in-app banner, an email to
  owners (SES), and a notice in the Ask RealtyVA dock. Each warning is sent once
  per threshold crossing (store `last_warned_at` / level on the account).
- Organizations in PERSONAL_KEY mode see no credit warnings; their provider handles limits.

## Usage limits

Checked in this order before an APP_KEY request:
1. Assistant on for the server, the admin console, and the organization (today).
2. Organization has credits (later; replaces the monthly allowance check).
3. Member's own cap, if the owner set one (later).
4. Per-user rate limit, 20 requests a minute (today).

The current monthly allowance (`assistantMonthlyBudgetMicros`) can stay as a
safety cap after credits launch, or be retired once every plan sells credits.

## Admin and organization management

- **Admin console** (RealtyVA staff): view any organization's balance and ledger,
  grant or adjust credits with a reason, refund a transaction, edit the
  credit pricing table, and see margin (credits charged vs `cost_micros`).
- **Organization owners**: balance, history, per-member usage (the usage screen
  already has a whole-organization view by person, provider and model), member caps,
  low-balance threshold, buy credits.

## Transaction history and audit

- The ledger is the transaction history: every grant, purchase, usage,
  refund, adjustment and expiry, with who did it and why.
- Admin and owner actions also go to `audit_logs` (as BYOK key changes already do:
  `organization.ai_key_saved`, `organization.ai_key_removed`, `organization.ai_key_mode_changed`).
- Usage events keep tokens, not content, so history can be kept for years.

## Rollout plan

1. Create the three tables; backfill nothing (credits start at launch).
2. Write ledger rows in "shadow" mode (deduct into a shadow balance, block
   nothing), the same way `BILLING_ENFORCEMENT_ENABLED` rolled out plans.
3. Compare shadow deductions with `cost_micros` for a few weeks; tune pricing.
4. Turn on enforcement per plan; show balances and the buy button.
