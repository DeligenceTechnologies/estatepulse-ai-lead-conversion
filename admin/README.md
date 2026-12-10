# RealtyVA Admin

Internal admin console for RealtyVA staff. It is a standalone Vite + React app, separate from `frontend/`, and for now it runs only on **dummy data** (`src/data/seed.ts`). It is not connected to the backend yet.

## Run

```bash
cd admin
npm install
npm run dev        # http://localhost:3100
npm run build      # type-check + production build into dist/
```

Sign in with the pre-filled email and password. On the second step, any 6 digits pass as the 2FA code.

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

To connect real data, replace the imports from `@/data/seed` in each page with API calls. Actions such as suspend, refund and invite currently change only local state and show a toast.
