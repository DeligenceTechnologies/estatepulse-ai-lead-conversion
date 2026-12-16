# Google OAuth verification: scopes, justifications and console steps

Written 2026-12-16 from the code on `master-google-verification`. Keep it in step with the
adapters' `requiredScopes`, the Privacy Policy's "Google user data" section
(`frontend/src/content/privacy.ts`) and the connect-screen disclosure
(`frontend/src/components/integrations/marketplace/GoogleDataDisclosure.tsx`).

## Scopes to declare on the OAuth consent screen

| Scope | Type | Used by | Code |
|---|---|---|---|
| `openid` | non-sensitive | Sheets, Forms: account id | `GET /oauth2/v3/userinfo` |
| `https://www.googleapis.com/auth/userinfo.email` (`email`) | non-sensitive | Sheets, Forms: connected account label | `GET /oauth2/v3/userinfo` |
| `https://www.googleapis.com/auth/spreadsheets.readonly` | sensitive | Google Sheets import | `GET /v4/spreadsheets/{id}`, `GET /v4/spreadsheets/{id}/values/{range}` |
| `https://www.googleapis.com/auth/forms.body.readonly` | sensitive | Google Forms: questions for mapping | `GET /v1/forms/{id}` |
| `https://www.googleapis.com/auth/forms.responses.readonly` | sensitive | Google Forms: responses become leads | `GET /v1/forms/{id}/responses` |
| `https://www.googleapis.com/auth/gmail.readonly` | restricted | Gmail lead import; Ask RealtyVA search/read | `GET users/me/profile`, `labels`, `messages`, `messages/{id}` |
| `https://www.googleapis.com/auth/gmail.send` | sensitive | Ask RealtyVA approved send/reply | `POST users/me/messages/send` |

Remove from the console: `https://www.googleapis.com/auth/spreadsheets` and
`https://www.googleapis.com/auth/gmail.modify`. Nothing writes to a sheet, and nothing
modifies, labels, archives, trashes, deletes or drafts an email.

## Justifications (copy into the console)

### Google Sheets: `spreadsheets.readonly`

RealtyVA is a lead management platform for real estate offices. Users import leads from a
Google Sheet they own or can open: they paste the spreadsheet's link in RealtyVA, choose the
tab, and map columns (name, email, phone, budget and so on) to lead fields. RealtyVA calls
spreadsheets.get to list the tabs and spreadsheets.values.get to read the header row and the
rows of the chosen tab, then creates or updates one lead per row. When the user presses Sync,
or on a schedule, RealtyVA reads the tab again so new and edited rows update the leads.
RealtyVA only reads: it never writes, appends or deletes anything in a spreadsheet, so we
request the read-only scope and not the full spreadsheets scope. We do not request a Drive
scope: the user pastes the link of the one spreadsheet to import instead of us listing their
files.

### Google Forms: `forms.body.readonly` and `forms.responses.readonly`

Users turn Google Form submissions into leads. They paste the link of their form in
RealtyVA. forms.body.readonly lets RealtyVA call forms.get to read the form's title and
questions, so the user can match each question to a lead field (name, email, phone, budget,
timeline) on the mapping screen. forms.responses.readonly lets RealtyVA call
forms.responses.list to read the submitted responses, and each response becomes a lead
(edited responses update the same lead). Both are needed: the questions alone cannot create
leads, and the responses alone cannot be mapped, because responses reference questions only
by id. RealtyVA never creates or edits forms or responses, so read-only scopes are enough.

### Gmail: `gmail.readonly` (restricted) and `gmail.send`

RealtyVA's Gmail integration has two user-facing features.

1. Lead import: the user picks one Gmail label (optionally narrowed with a Gmail search),
   for example the label their Zillow, Realtor.com or website contact-form notifications go
   to. RealtyVA lists the labels (labels.list), lists messages in that label
   (messages.list with labelIds and q) and reads each message (messages.get, format=full)
   to extract the lead's name, email, phone and message, creating a lead per email.
2. Ask RealtyVA, the in-app assistant: when the user asks, it searches their mailbox
   (messages.list with q), reads the emails the request is about (messages.get), and sends a
   new email or a reply in the same thread (messages.send) only after the user approves that
   exact email on a confirmation card. Only the user who connected the mailbox can use it.

gmail.readonly is required because both features read message bodies and use Gmail search;
gmail.metadata cannot read bodies or use the q parameter. gmail.send is required to send
the approved emails. We do not use gmail.compose (we create no drafts) or gmail.modify (we
never change labels, read state, archive, trash or delete messages). We previously requested
gmail.modify and have replaced it with these two narrower scopes.

### Data use statement (if asked)

Google user data is used only to provide the features above. It is not used for ads, not
sold, and not used to train AI models. Email content is sent to our AI model provider
(Anthropic or OpenAI, via business APIs that do not train on API data) only when the user asks
Ask RealtyVA about it. Tokens are stored encrypted in our self-hosted Nango service on AWS
and are never sent to the browser. Disconnecting deletes the stored tokens and revokes the
grant at Google. Privacy Policy: https://realtyva.ai/privacy#google-user-data

## Manual steps in Google Cloud Console

1. OAuth consent screen > Data access: remove `spreadsheets` and `gmail.modify`; add
   `spreadsheets.readonly`, `gmail.readonly` and `gmail.send`. Keep `openid`,
   `userinfo.email`, `forms.body.readonly` and `forms.responses.readonly`.
2. Branding: app name RealtyVA, homepage `https://realtyva.ai/`, privacy policy
   `https://realtyva.ai/privacy`, terms `https://realtyva.ai/terms`; authorized domain
   `realtyva.ai`. The support email and logo must match RealtyVA's branding.
3. Paste the justifications above into each scope's field.
4. Record a new demo video showing: the consent screen with the new scopes (the URL bar
   showing the OAuth client id); the Sheets paste-link, mapping and import; the Forms
   mapping and response import; the Gmail label import; Ask RealtyVA reading an email and
   sending one after the approval card; Disconnect.
5. Gmail's restricted scope still needs the annual CASA security assessment.
6. After the deploy, check the Nango integrations (Admin console > Integrations > Setup from
   the server .env) show `In sync` with the new scopes.
