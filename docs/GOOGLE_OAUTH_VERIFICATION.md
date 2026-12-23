# Google OAuth verification: scopes, justifications and console steps

Updated 2026-12-23 from the code on `google-picker-minimum-scopes`. Keep it in step with the
adapters' `requiredScopes`, the Privacy Policy's "Google user data" section
(`frontend/src/content/privacy.ts`) and the connect-screen disclosure
(`frontend/src/components/integrations/marketplace/GoogleDataDisclosure.tsx`).

## Scopes to declare on the OAuth consent screen

| Scope | Type | Used by | Code |
|---|---|---|---|
| `openid` | non-sensitive | Sheets, Forms: account id | `GET /oauth2/v3/userinfo` |
| `https://www.googleapis.com/auth/userinfo.email` (`email`) | non-sensitive | Sheets, Forms: connected account label | `GET /oauth2/v3/userinfo` |
| `https://www.googleapis.com/auth/drive.file` | non-sensitive | Google Sheets and Google Forms import: only the files the user picks in Google Picker | `GET /v4/spreadsheets/{id}`, `GET /v4/spreadsheets/{id}/values/{range}`, `GET /v1/forms/{id}`, `GET /v1/forms/{id}/responses` |
| `https://www.googleapis.com/auth/gmail.readonly` | restricted | Gmail lead import; Ask RealtyVA search/read | `GET users/me/profile`, `labels`, `messages`, `messages/{id}` |
| `https://www.googleapis.com/auth/gmail.send` | sensitive | Ask RealtyVA approved send/reply | `POST users/me/messages/send` |

Nothing else may be declared. Remove if present: `spreadsheets`, `spreadsheets.readonly`,
`forms.body.readonly`, `forms.responses.readonly` and `gmail.modify`. Nothing writes to a
sheet or form, and nothing modifies, labels, archives, trashes, deletes or drafts an email.

## Justifications (copy into the console)

### Google Sheets and Google Forms: `drive.file`

RealtyVA is a lead management platform for real estate offices. Users import leads from a
Google Sheet or turn the responses of a Google Form into leads. The user selects the one
spreadsheet or form in Google Picker, and RealtyVA can access only that file. For a
spreadsheet, RealtyVA calls spreadsheets.get to list the tabs and spreadsheets.values.get to
read the rows of the chosen tab. For a form, it calls forms.get to read the questions, so the
user can match them to lead fields, and forms.responses.list to read the responses. Each row
or response becomes a lead. RealtyVA only reads these files. We previously requested
spreadsheets.readonly, forms.body.readonly and forms.responses.readonly, and have replaced
all three with drive.file.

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
Ask RealtyVA about it. Tokens are stored encrypted in our self-hosted Nango service on AWS.
The browser only ever receives a short-lived drive.file access token, to open Google Picker;
refresh tokens and Gmail access never reach it. Disconnecting deletes the stored tokens and revokes the
grant at Google. Privacy Policy: https://realtyva.ai/privacy#google-user-data

## Steps, in this order

1. Google Cloud Console, same project as `GOOGLE_CLIENT_ID`: enable the Google Picker API
   (the Sheets, Forms and Gmail APIs stay enabled). Create an API key restricted to
   `https://realtyva.ai/*` and to the Google Picker API.
2. Put it in the production backend `.env` as `GOOGLE_PICKER_API_KEY`, before deploying.
3. Deploy the backend and the frontend together.
4. Admin console > Integrations: check that Google Sheets, Google Forms and Gmail show
   `In sync`, and that each lists only the scopes above. The sync removes the retired scopes;
   any other extra scope must be removed there by hand.
5. Test with a real Google account: connect Sheets and Forms, choose a file in the picker,
   import; connect Gmail. Each consent screen must show only the scopes above.
6. OAuth consent screen > Data access: declare exactly the five scopes above.
7. Branding: app name RealtyVA, homepage `https://realtyva.ai/`, privacy policy
   `https://realtyva.ai/privacy`, terms `https://realtyva.ai/terms`; authorized domain
   `realtyva.ai`. The support email and logo must match RealtyVA's branding.
8. Record a new demo video on production, consent screens in English: connecting Sheets,
   Forms and Gmail with each full consent screen; choosing a sheet and a form in the picker
   and the leads they create; the Gmail label, Preview and the lead it creates; Ask RealtyVA
   searching email, reading one in full, and replying after the approval card, then the email
   in Gmail's Sent folder; Disconnect.
9. Paste the justifications above, add the video link, and reply to Google's email.
10. Gmail's restricted scope also needs the annual CASA security assessment.
