# RealtyVA Admin

Internal admin console for RealtyVA staff, served at `realtyva.ai/admin/` (same domain as the website, like the office and agent routes). It is its own Vite + React app, separate from `frontend/`, on the live API (Reports and Settings still show dummy data from `src/data/seed.ts`).

## Run

Install once (`cd admin && npm install`), then run the website as usual: its dev server serves this console too.

```bash
cd frontend
npm run dev        # website http://localhost:3000, admin console http://localhost:3000/admin/
```

Same port and origin as the website, with hot reload for both (`frontend/vite.admin-console.ts`). `ADMIN_CONSOLE=off npm run dev` starts the website alone.

On its own, if you prefer:

```bash
cd admin
npm run dev        # http://localhost:3100/admin/
npm run build      # type-check + production build into dist/
```

## Admins and sign-in

No schema change: an admin is a user of an internal organization **"RealtyVA Staff"** holding the role **"Admin"**, whose only permission is `platform.admin` (`backend/src/admin/platform-admin.ts`). That permission is not in the customer permission list, so the Owner role never has it and no customer can add it to a role.

1. Create the first admin (backend, any environment):
   ```bash
   cd backend
   npm run admin:create -- --email you@realtyva.ai --first Your --last Name
   # --password '...' or ADMIN_PASSWORD=...; otherwise a strong one is generated and printed once
   ```
   The organization and role are created the first time. An email that already has a customer account is refused.
2. Sign in on the RealtyVA website (`frontend/`, `/login`). The website sees `platform.admin` and sends you to this console (`/admin/` on the same domain; `VITE_ADMIN_URL` overrides it). Customers are not affected.
3. The console has no sign-in form: it calls `/api/auth/refresh` with the website's httpOnly refresh cookie, then `GET /api/admin/me`. No session → the website's sign-in page; signed in but not an admin → "Staff only".
4. More admins: `POST /api/admin/admins` (admins only), or the script again. `GET /api/admin/admins` lists them.

Production: the website's `npm run build` (in `frontend/`) also builds this console into `frontend/dist/admin`, so one deploy ships both. The host needs one rewrite before the website's catch-all: `/admin/*` → `/admin/index.html`. Same origin as the website, so `CORS_ORIGINS` needs nothing new; `VITE_API_URL` comes from the build environment or `.env.production`.

## Pages

| Route | What it shows |
|---|---|
| `/` | Dashboard: MRR, paying brokerages, leads, conversion, revenue chart, plan mix, leads by source, items needing attention, system status |
| `/organizations` | Brokerage list (tabs, search, plan filter, sort, bulk suspend/export, create) |
| `/organizations/:id` | Overview, usage limits, members, leads, invoices, activity, internal notes; actions to sign in as owner, change plan, extend trial, suspend |
| `/users` | Every login with role, 2FA and status; side drawer to reset password, reset 2FA, suspend |
| `/leads` | Sample of leads across brokerages with filters and a conversation preview |
| `/billing` | MRR movement (new / expansion / churn), plans, invoices with retry and refund |
| `/integrations` | Provider health (Nango / direct / webhook), OAuth scopes, sync runs with retry |
| `/messaging` | Telnyx SMS and calls, SES email, reply heatmap, carrier failures |
| `/ai` | Assistant usage: tokens by provider, spend, tool calls, answer quality, credit limits |
| `/system` | 90-day uptime per service, queue depth, incidents |
| `/support` | Ticket inbox with thread, macros and reply |
| `/audit` | Searchable audit log with CSV export |
| `/reports` | Cohort retention, activation funnel, churn reasons, signups |
| `/settings` | General, feature flags with rollout, plan pricing, admin team, API keys and access policy |

Everywhere: `Ctrl K` or `/` opens global search, there is a dark/light theme toggle, the sidebar collapses, and the layout is responsive.

## Structure

```
src/
  data/seed.ts          fixed-seed dummy data (same numbers on every reload)
  components/ui/        Card, Button, Badge, DataTable, Drawer, Modal, Menu, Toast...
  components/charts/    SVG charts: line/area, stacked bars, bar list, segment bar, heatmap, sparkline
  components/layout/    Shell (sidebar, topbar, command palette) and nav
  pages/                one file per route
  index.css             all colours (dark + light) as CSS variables
```

To connect real data, replace the imports from `@/data/seed` in each page with calls through `src/lib/api.ts` (`apiFetch`). Actions such as suspend, refund and invite currently change only local state and show a toast.
