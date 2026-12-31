import React from 'react';
import { Link } from 'react-router-dom';

/**
 * The product guide's words and pictures (/guide). Every statement here was checked against the
 * app's code on 2026-12-10; change it when the screen it describes changes. The screenshots live in
 * public/product-guide and show a made-up office (Oakline Realty): no real person or lead.
 */

export interface GuideSection {
  id: string;
  title: string;
  body: React.ReactNode;
}

const Fig: React.FC<{ name: string; alt: string; caption: React.ReactNode; height?: number }> = ({ name, alt, caption, height = 1000 }) => {
  const src = `/product-guide/${name}.webp`;
  return (
    <figure className="lp-guide-fig">
      <a href={src} target="_blank" rel="noreferrer" aria-label={`${alt} (opens the full-size picture)`}>
        <img src={src} alt={alt} width={1600} height={height} loading="lazy" decoding="async" />
      </a>
      <figcaption>{caption}</figcaption>
    </figure>
  );
};

const Note: React.FC<{ title?: string; warn?: boolean; children: React.ReactNode }> = ({ title = 'Good to know', warn, children }) => (
  <div className={`lp-guide-note${warn ? ' is-warn' : ''}`}>
    <span className="lp-guide-note-title">{title}</span>
    {children}
  </div>
);

const Steps: React.FC<{ children: React.ReactNode }> = ({ children }) => <ol className="lp-guide-steps">{children}</ol>;

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'before-you-start',
    title: 'Before you start',
    body: (
      <>
        <p>
          RealtyVA answers your new leads for you. When a lead comes in, the AI agent texts them, calls them, asks
          your qualifying questions and books a meeting with one of your agents. Your team takes it from there.
        </p>
        <p>
          This guide follows the order we recommend for setting things up, then covers the screens you will use
          every day. The pictures show a sample office called Oakline Realty, so every name, number and lead in
          them is made up.
        </p>
        <h3>What to have ready</h3>
        <ul>
          <li>
            <strong>A Telnyx account.</strong> RealtyVA makes calls and sends texts through your own Telnyx
            account. You will need its API key, its public key and at least one phone number in that account. Once
            Telnyx is connected, you can buy more numbers from inside RealtyVA.
          </li>
          <li>
            <strong>A Calendly or Cal.com account</strong> for meetings. If you want the AI to book meetings while
            it is on a call, use Calendly with a round-robin event type.
          </li>
          <li>
            <strong>Your lead sources:</strong> the forms, sheets, CRM or website your leads come from.
          </li>
          <li>
            <strong>Your team's details:</strong> each agent's name, email and mobile number.
          </li>
        </ul>
        <Note>
          <p>
            The person who creates the account is the <strong>Owner</strong> and can do everything. Agents use the
            same pages, with only the leads assigned to them. See <a href="#agent-app">The agent's app</a>.
          </p>
        </Note>
      </>
    ),
  },
  {
    id: 'create-account',
    title: 'Create your account',
    body: (
      <>
        <Steps>
          <li>
            Open the <Link to="/signup">sign-up page</Link>.
          </li>
          <li>Enter your first and last name, your business name and your email.</li>
          <li>
            For your phone, pick the country from the list, then type the number. The country is guessed from your
            device, so check it.
          </li>
          <li>
            The office time zone is filled in from your device. Change it if your office is somewhere else.
          </li>
          <li>Choose a password of at least 8 characters and type it again to confirm it.</li>
          <li>
            Tick the box to accept the terms, then click <strong>Create account</strong>.
          </li>
          <li>
            Open the email we send you and click the confirmation link. The link works for 24 hours. If the email
            does not arrive, you can ask for a new one after 60 seconds.
          </li>
        </Steps>
        <Fig
          name="01-signup"
          alt="The RealtyVA sign-up form"
          caption={
            <>
              The sign-up form. The office time zone is used for your reports and calendar. Calls and texts to leads
              always follow each lead's own time zone.
            </>
          }
        />
        <h3>Signing in</h3>
        <ul>
          <li>
            Tick <strong>Keep me signed in</strong> to stay signed in on that device for 30 days.
          </li>
          <li>Ten wrong passwords lock signing in for up to 15 minutes.</li>
          <li>
            <strong>Forgot password?</strong> sends you a reset link that works for 30 minutes.
          </li>
          <li>
            Changing your password (from your profile menu) signs you out on every device. The same menu also has{' '}
            <strong>Sign out on all devices</strong>.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'find-your-way',
    title: 'Find your way around',
    body: (
      <>
        <p>
          After you sign in, RealtyVA opens on <strong>Ask RealtyVA</strong>, the assistant's chat. If the assistant
          is not available for your office, it opens on the Dashboard instead.
        </p>
        <Fig
          name="02-home"
          alt="The Ask RealtyVA home screen with a question box, four suggested questions and an activity panel"
          caption={
            <>
              Ask RealtyVA, your first screen. Type a question or pick a suggestion. On the right, <b>Your chats</b> lists
              your earlier chats and <b>Recent activity</b> shows what happened with your leads in the last 24 hours.
            </>
          }
        />
        <h3>The sidebar</h3>
        <ul>
          <li>
            <strong>Home:</strong> Ask RealtyVA and the Dashboard.
          </li>
          <li>
            <strong>Build:</strong> Call Assistant and Integrations.
          </li>
          <li>
            <strong>Leads:</strong> Leads, Outreach, Follow-ups, Import Review and Duplicates.
          </li>
          <li>
            <strong>Data:</strong> Call History, Chat History and AI Usage.
          </li>
          <li>
            <strong>Scheduling:</strong> Appointments and Availability.
          </li>
          <li>
            <strong>System:</strong> Settings, Team and Roles &amp; Permissions.
          </li>
          <li>
            <strong>Help:</strong> Help &amp; Support, and this guide.
          </li>
        </ul>
        <p>
          The top bar has the <strong>Ask RealtyVA</strong> button (when the assistant is on for your office), a
          sun and moon button that switches between light and dark, and your profile menu. Everyone has one sidebar,
          built from their roles: each permission a role gives adds its page. Leads, Chat History, Call History,
          Appointments and the Dashboard are the same pages for everyone: an agent sees the leads assigned to them
          there, and a role with <strong>Whole office</strong> sees every lead.
        </p>
        <h3>The Dashboard</h3>
        <Fig
          name="03-dashboard"
          alt="The Dashboard with attention cards, four stat tiles, an AI activity chart and a pipeline chart"
          caption={
            <>
              The Dashboard. <b>Needs your attention</b> at the top lists what is waiting on you, and only shows when
              something is.
            </>
          }
        />
        <ul>
          <li>
            <strong>Needs your attention</strong> shows a phone line that is not connected yet, hot leads with no
            agent, leads flagged for review (for instance leads from connected apps waiting for approval), and
            leads waiting for approval in Import Review (from uploaded files, or added by hand). Only the ones
            with something in them appear, and each one opens the page where you deal with it.
          </li>
          <li>
            <strong>New leads</strong> counts today and the six days before, and says how that compares with the
            week before. <strong>Speed to lead</strong> is the typical time from a new lead arriving to the AI's
            first call or text, over the last 30 days, with the share reached within one minute.
          </li>
          <li>
            Below the tiles you will find AI activity for the last 14 days, your pipeline, AI call results for the
            last 7 days (a call that reached voicemail counts as Voicemail, not as a conversation), lead
            temperature, where leads came from in the last 30 days, and how full each agent is.
          </li>
          <li>The Dashboard refreshes itself every minute while it is open.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'settings',
    title: 'Set up your office',
    body: (
      <>
        <p>
          Open <strong>Settings</strong> under System in the sidebar. It has four tabs: General, Calendar, Ask
          RealtyVA and Appearance.
        </p>
        <Fig
          name="04-settings-general"
          alt="Settings, General tab, with lead assignment, timezone and business hours"
          caption={<>Settings → General. Set your office time zone and business hours here.</>}
        />
        <h3>General</h3>
        <ul>
          <li>
            <strong>Lead assignment:</strong> turn on <strong>Assign leads to me</strong> if you also work leads
            yourself. It adds the Agent role to your account, so leads can be assigned to you.
          </li>
          <li>
            <strong>Timezone:</strong> your office's time zone. Business hours, reports and schedules are read in
            this zone.
          </li>
          <li>
            <strong>Business hours:</strong> when your office is open. New team members start with these hours, and
            you can change each person's hours later.
          </li>
          <li>
            <strong>Daily summary email:</strong> every owner gets the day's leads, AI calls, texts and meetings by
            email, at the time you choose. It starts off: turn it on in Settings &gt; General. Days with no activity are skipped.
          </li>
        </ul>
        <h3>The other tabs</h3>
        <ul>
          <li>
            <strong>Calendar</strong> is covered in its own section below. Telnyx is no longer in Settings: you
            connect it on <strong>Call Assistant</strong> (see Connect Telnyx).
          </li>
          <li>
            <strong>Ask RealtyVA</strong> turns the assistant on or off for your office, sets a monthly limit and
            whether the microphone can be used, and shows which roles can use it and its activity log. Who can use
            it is changed in Roles &amp; Permissions.
          </li>
          <li>
            <strong>Appearance</strong> sets dark, light or system look, your brand color, and the shape and style
            of buttons. <strong>Appearance</strong> in your profile menu opens the same settings. The sun and moon
            button in the top bar only switches between light and dark.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'telnyx',
    title: 'Connect Telnyx',
    body: (
      <>
        <p>
          Telnyx carries your calls and texts. Each office connects its own Telnyx account and phone number, so
          leads see your number, not ours.
        </p>
        <Steps>
          <li>
            In Telnyx, create an API key and copy your public key. You find both under Account Settings → API
            Keys. The account needs at least one phone number. If it has none, buy one in the Telnyx portal first.
          </li>
          <li>
            In RealtyVA, open <strong>Call Assistant</strong> (under Build in the sidebar). Until Telnyx is
            connected, the page shows the connection form.
          </li>
          <li>
            Paste your API key and click <strong>Verify</strong>. Then choose the <strong>From number</strong> your
            calls and texts go out from, give the connection a name if you like, paste your public key and click{' '}
            <strong>Connect</strong>.
          </li>
          <li>
            The form moves on to the <strong>AI assistant</strong> tab. Pick a Telnyx AI assistant you already have
            from the list (picking one attaches it straight away), or type a name under{' '}
            <strong>Create a new one</strong> and click <strong>Create assistant</strong>.
          </li>
          <li>
            The Call Assistant settings open. The bar at the top shows your Telnyx account and whether calls and
            texts are ready.
          </li>
        </Steps>
        <Fig
          name="05-telnyx-connect"
          alt="Call Assistant before Telnyx is connected, showing the form with the API key, from number, connection display name and public key"
          caption={<>Before Telnyx is connected, Call Assistant shows this form. The public key confirms that call and text events really come from Telnyx. It is not a secret.</>}
        />
        <Fig
          name="05b-telnyx-manage"
          alt="The Telnyx window opened from the Manage button, with the saved API key, the from number and a button to add another Telnyx account"
          caption={<>Once you are connected, click <b>Manage</b> on the bar at the top of Call Assistant to change the number, swap the key, add another Telnyx account or pick another AI.</>}
        />
        <Note>
          <p>
            RealtyVA finds your Call Control Application and Messaging Profile from the API key, so you can leave{' '}
            <strong>Advanced settings</strong> alone. If the bar shows <strong>Texts off</strong>, assign your number
            to a Messaging Profile in Telnyx to turn texting on.
          </p>
        </Note>
        <h3>Need a phone number?</h3>
        <p>
          Once Telnyx is connected and an AI assistant is attached, go to{' '}
          <strong>Call Assistant → Assistant &amp; prompt → Phone Number</strong>, search by area code and click{' '}
          <strong>Buy and use</strong> on the number you want. Telnyx charges your account only after you confirm
          the price.
        </p>
      </>
    ),
  },
  {
    id: 'ai-agent',
    title: 'Set up the Call Assistant',
    body: (
      <>
        <p>
          <strong>Call Assistant</strong> (under Build in the sidebar) is where you decide how the AI talks, sounds
          and reaches out to leads. It has six tabs. The <strong>Save changes</strong> button at the bottom saves the persona,
          prompt, voice, call and data settings. Cards that have their own Save button, such as the strategy,
          contact hours and questions, save on their own.
        </p>
        <h3>Assistant &amp; prompt</h3>
        <Fig
          name="06-ai-prompt"
          alt="Call Assistant, Assistant and prompt tab, with the phone number and the voice persona"
          caption={<>The phone number the AI uses, and its persona: tone, greeting, language model and instructions.</>}
        />
        <p>
          The <strong>greeting</strong> is the first thing the agent says on a call. Words in double braces, such
          as <code>{'{{firstName}}'}</code> and <code>{'{{brokerage}}'}</code>, are filled in with the lead's first
          name and your business name.
        </p>
        <h3>Outreach</h3>
        <Fig
          name="07-ai-outreach"
          alt="Call Assistant, Outreach tab, showing the outbound strategy steps and a preview of the first text"
          caption={<>The outreach strategy: the texts and calls every new lead gets. The preview shows exactly what the lead receives.</>}
        />
        <p>Out of the box, every new lead gets:</p>
        <ol className="lp-guide-steps">
          <li>A text right away.</li>
          <li>An AI call one minute later.</li>
          <li>Another text five minutes after that, only if the call was not answered.</li>
        </ol>
        <p>
          You can change the steps, their order and the wait between them (in minutes, hours or days), or start from
          a template. From the second step on, a step can go out <strong>every time</strong> or only in one case:
          after a call, "only if they didn't pick up"; after a text, "only if they haven't texted back".
          The first text to a number ends with "Reply STOP to opt out." Texts to Canadian numbers also carry your
          business name and number, as Canada's anti-spam law requires.
        </p>
        <p>The same tab holds:</p>
        <ul>
          <li>
            <strong>Contact rules.</strong> By default leads are contacted from 8 AM to 9 PM on their own clock, every
            day, at most 2 AI calls and 3 texts a day. After a declined or busy call, the next AI call waits at least
            30 minutes. In a follow-up sequence, a step waits until the lead has stopped texting for 30 minutes.
            These rules apply to new-lead outreach and to every follow-up sequence. A step's wait says when it is due;
            if that falls outside the rules, the step waits; nothing is skipped. If your steps plan more calls or texts
            on one day than the limit, the step editor tells you. Legal calling hours and the do-not-contact list
            always apply, whatever you set here. A call or text over the daily limit is not lost: it waits and goes
            out the next day. Whenever a call or text waits, is skipped or fails, the lead's history says why.
          </li>
          <li>
            <strong>Countries the AI contacts.</strong> Every country by default; you can limit it to the countries you choose.
          </li>
          <li>
            <strong>Call capacity.</strong> How many AI calls can run at the same time. The default is 5, and it cannot go above what your Telnyx account allows (2 on a new account, 5 on a paid account, 10 on a verified account).
          </li>
        </ul>
        <h3>When outreach stops</h3>
        <p>
          The strategy stops for a lead as soon as they book a meeting, reply STOP, say they are not interested or
          that it is the wrong number, ask for a callback, talk with the AI on a call, or an agent takes over their
          chat. While a lead is texting with the AI, text steps are skipped and calls wait until the chat has gone
          quiet. If every step runs and none of that happens, the lead moves to Follow-up and joins your follow-up
          sequence for that case, if you have one (see <a href="#follow-ups">Follow-ups</a>). After a call, hot leads move to
          Interested, and warm and cold leads move to Follow-up.
        </p>
        <h3>Voice &amp; calls</h3>
        <Fig
          name="08-ai-voice"
          alt="Call Assistant, Voice and calls tab, with the voice picker, speaking pace and call recording"
          caption={<>Pick the voice, pace and background sound, turn call recording on or off, and set voicemail.</>}
        />
        <p>
          Here you choose the voice, speaking pace, background sound and maximum call length, and whether calls are
          recorded. You can also turn on voicemail detection, which is a paid Telnyx feature (the card shows its
          cost), and set the message the AI leaves.
        </p>
        <h3>Qualification</h3>
        <Fig
          name="09-ai-qualification"
          alt="Call Assistant, Qualification tab, with the list of qualifying questions"
          caption={<>The questions the AI asks, one at a time, on calls and in text chats.</>}
        />
        <p>
          Six questions are built in: timeline, location, budget, bedrooms, financing and motivation. You can turn
          any of them off, change the wording, reorder them and add your own. Answers are saved on the lead, so
          the next call or chat confirms what the AI already knows and only asks what is missing.
        </p>
        <p>
          <strong>Lead scoring</strong> turns what the lead said into a score. By default a lead is hot from 75
          points and warm from 45. You can change the thresholds and the points:
        </p>
        <div className="lp-guide-table">
          <table>
            <thead>
              <tr>
                <th>Signal</th>
                <th>Default points</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Buying within 30 days</td><td>+25</td></tr>
              <tr><td>Buying within 1–3 months</td><td>+20</td></tr>
              <tr><td>Buying within 3–6 months</td><td>+10</td></tr>
              <tr><td>Buying in over 6 months</td><td>0</td></tr>
              <tr><td>Budget identified</td><td>+10</td></tr>
              <tr><td>Location identified</td><td>+10</td></tr>
              <tr><td>Pre-approved or cash buyer</td><td>+15</td></tr>
              <tr><td>Appointment requested</td><td>+20</td></tr>
              <tr><td>High engagement</td><td>+10</td></tr>
              <tr><td>Not interested</td><td>−30</td></tr>
              <tr><td>Invalid lead (wrong number, spam)</td><td>−100</td></tr>
            </tbody>
          </table>
        </div>
        <p>
          The same tab also holds <strong>in-call booking</strong> (the Calendly event type the AI books on a call),
          callbacks and call outcomes, and <strong>live transfer</strong>, which puts a ready lead through to an
          agent's phone during the AI call.
        </p>
        <h3>Tools &amp; data and Compliance</h3>
        <ul>
          <li>
            <strong>Tools &amp; data</strong> covers whether the AI answers texts, the knowledge it can use (short
            answers, documents and your website), and the greeting a lead gets when an agent takes over their chat.
          </li>
          <li>
            <strong>Compliance</strong> holds the business details that go into your texts.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'team',
    title: 'Add your team',
    body: (
      <>
        <Fig
          name="10-team"
          alt="The Team page listing an owner and three agents"
          caption={<>The Team page. The eye, pencil and bin buttons view, edit and delete a member.</>}
        />
        <Steps>
          <li>
            Go to <strong>Team</strong> (under System in the sidebar) and click <strong>Add Member</strong>.
          </li>
          <li>
            Enter their first and last name, the email they will sign in with, and their phone: pick the country
            from the list, then type the number.
          </li>
          <li>
            Set their time zone and <strong>lead capacity</strong>: the most leads they hold at once. The default is
            25, and 0 means they take none.
          </li>
          <li>
            If they should get live transfers, tick <strong>Takes live transfers</strong> and list the areas they
            cover (ZIP codes or cities).
          </li>
          <li>
            Check their working hours, which start as your office's business hours, and their role (Agent by
            default), then click <strong>Add Member</strong>.
          </li>
        </Steps>
        <Fig
          name="11-add-member"
          alt="The Add Member window with profile, work setup and live call transfer fields"
          caption={<>Adding a member. They get an email with a link to choose their own password.</>}
        />
        <p>
          The new member gets a welcome email with a <strong>Choose your password</strong> link. The link works
          once and expires after 7 days. If it expires, they can use Forgot password on the sign-in page. You can
          also set a new password for them with Edit.
        </p>
        <Note warn title="Before you delete someone">
          <p>
            Deleting a member is permanent, and the leads assigned to them become unassigned. There is no way to
            pause a member instead.
          </p>
        </Note>
        <p>
          <strong>Calendar members</strong>, at the top of the page, shows who on your Calendly or Cal.com account
          is linked to someone in RealtyVA, and can add calendar members to your team.
        </p>
        <h3>Roles &amp; permissions</h3>
        <Fig
          name="12-roles"
          alt="Roles and Permissions page showing the Agent role and its permission switches"
          caption={<>Each role is a set of permissions, grouped by area. Pick a role on the left to see and change what it can do.</>}
        />
        <div className="lp-guide-table">
          <table>
            <thead>
              <tr>
                <th>Role</th>
                <th>What it means</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Owner</td>
                <td>Can do everything and uses the full app. Built in and cannot be changed.</td>
              </tr>
              <tr>
                <td>Agent</td>
                <td>
                  Works the leads assigned to them, on the same pages as the owner, each showing only their own
                  leads. Gets new leads and live transfers, and you can change its permissions.
                </td>
              </tr>
              <tr>
                <td>Your own roles</td>
                <td>Click New Role and pick from 53 permissions in 17 groups, one group per page of the sidebar.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <Note>
          <p>
            Only people with a role named <strong>Agent</strong> can be assigned leads, take over a lead's text chat
            and take live transfers, so keep that role and its name. Nobody can give a role more access than they
            have themselves.
          </p>
        </Note>
      </>
    ),
  },
  {
    id: 'calendar',
    title: 'Connect your calendar',
    body: (
      <>
        <p>
          RealtyVA uses one scheduling calendar for the whole office: Calendly or Cal.com. Go to{' '}
          <strong>Settings → Calendar</strong> and click <strong>Connect Calendly</strong> or{' '}
          <strong>Connect Cal.com</strong>. This opens the Integrations page, where you sign in.
        </p>
        <Fig
          name="25-settings-calendar"
          alt="Settings, Calendar tab, with a connected Calendly account and the meetings list"
          caption={<>A connected Calendly account, the <b>Sync</b> button and the Meetings panel.</>}
        />
        <ul>
          <li>
            Each agent is linked to the calendar by email: their Calendly or Cal.com email must match the email they
            sign in to RealtyVA with. Press <strong>Sync</strong> after you add someone.
          </li>
          <li>
            Meetings sync every few minutes on their own. <strong>Sync</strong> fetches them right away.
          </li>
          <li>
            The <strong>Meetings</strong> list shows who booked, when, and the link to join. Open a meeting to
            reschedule or cancel it in Calendly or Cal.com.
          </li>
        </ul>
        <h3>Letting the AI book meetings</h3>
        <p>
          The AI can book meetings during calls and text chats with Calendly. Choose a round-robin event type in{' '}
          <strong>Call Assistant → Qualification → In-call booking</strong>. The AI checks the calendar, offers the
          lead two or three open times, needs their email to book, and never books a second meeting for a lead who already has one. If
          Calendly picks one of your agents as the host, the lead is assigned to that agent, unless they are at
          their lead capacity.
        </p>
        <p>
          With Cal.com, meetings booked through your links still sync into RealtyVA, but the AI does not book them
          itself.
        </p>
      </>
    ),
  },
  {
    id: 'leads-in',
    title: 'Bring in your leads',
    body: (
      <>
        <p>There are four ways to get leads into RealtyVA: connect an app, set up a webhook, add a lead by hand, or import a file.</p>
        <h3>Connect an app</h3>
        <Fig
          name="13-integrations"
          alt="Integrations page with connected apps, apps to add, and the custom webhook"
          caption={<>Integrations. Connected apps are at the top. Use the tabs or the search box to find an app.</>}
        />
        <p>
          You can connect Calendly, Cal.com, HubSpot, Follow Up Boss, Airtable, Slack, Google Sheets, Google Forms,
          Gmail, Typeform, Tally and Jotform.
        </p>
        <Steps>
          <li>
            Go to <strong>Integrations</strong> and click <strong>Connect</strong> on the app.
          </li>
          <li>
            Sign in to the app in the window that opens. Tally, Jotform and Cal.com ask for an API key instead. If
            nothing opens, allow pop-ups for this site and try again.
          </li>
          <li>
            Finish the setup: pick the sheet, form or table your leads are in, and check which column holds the
            name, email, phone and budget. Then click <strong>Save and import</strong>. HubSpot and Follow Up Boss
            start importing as soon as you connect.
          </li>
        </Steps>
        <Note title="You choose when they are called">
          <p>
            The leads already in an app when you connect it are not called straight away. Once they are in, the app's
            card says how many are ready and asks what to do with them: <strong>Start now</strong>,{' '}
            <strong>Schedule</strong> or <strong>Save only</strong>. It also says what happens, in your own
            numbers: how many calls go out at once, how many lines stay free for new leads, and each lead's calling
            hours. Saved leads wait in <strong>Leads → Saved only</strong> until you start them.
          </p>
          <p>
            After that, a new response to a connected form (Tally, Typeform, Jotform, Google Forms) is called right
            away, with no approval. For HubSpot, Follow Up Boss, Airtable, Google Sheets and Gmail you choose whether
            contacts added later are called right away, wait for you in Needs review, or are saved only (no outreach). A lead with something to fix first, such as
            a phone number without its country code, always waits in Leads → Needs review. A lead whose phone or email
            already belongs to another lead is added to that lead instead: blanks are filled and nothing is
            overwritten.
          </p>
        </Note>
        <ul>
          <li>
            <strong>Sync now</strong> on a connected account fetches new leads right away.
          </li>
          <li>Disconnecting an app stops the sync. Leads it already brought in stay.</li>
        </ul>
        <h3>Primary sync</h3>
        <p>
          The <strong>Primary sync</strong> card at the top of Integrations keeps an up-to-date copy of your
          approved leads in one app: Airtable, HubSpot or Follow Up Boss. Name, email, phone, location, timeline,
          budget, bedrooms and notes are updated both ways. The other fields go from RealtyVA to the app only. If a
          field was changed in both places since the last sync, the RealtyVA value is kept. Leads still waiting for
          review are never copied.
        </p>
        <h3>Set up a webhook</h3>
        <p>
          A webhook is one web address that any form, website or tool such as Zapier can send leads to. Each
          webhook becomes its own lead source.
        </p>
        <Fig
          name="14-webhooks"
          alt="The Webhooks window listing two webhooks with their URLs"
          caption={<>Your webhooks, each with its URL, lead count and buttons to edit the mapping, pause or rotate the secret.</>}
        />
        <Steps>
          <li>
            On Integrations, open the <strong>Custom</strong> tab and click <strong>Create</strong> on the Webhook card
            (or <strong>Manage → Add another webhook</strong>).
          </li>
          <li>
            Give it a name. Leads from this webhook show this name as their source.
          </li>
          <li>
            Choose how the sender proves it is them. A secret in a header is recommended. Click{' '}
            <strong>Create webhook</strong>.
          </li>
          <li>
            Copy the webhook URL and the secret into your form tool. The secret is shown only once, so copy it now.
            You can rotate it later.
          </li>
          <li>
            Send a test entry. Nothing becomes a lead yet: the first entry is held so you can map its fields.
          </li>
          <li>
            Map each field to a lead field. You need at least a phone or an email. Then click{' '}
            <strong>Save &amp; switch on</strong>.
          </li>
        </Steps>
        <Fig
          name="14b-webhook-wizard"
          alt="The Add a webhook window with the name, sender check and delivery-id fields"
          caption={<>Creating a webhook. The tip at the top explains why a Time Zone field helps.</>}
        />
        <p>
          Once a webhook is on, its leads start outreach the same way a form submission does. Entries that arrived
          while you were still setting it up become leads too, but they are paused and flagged for your review.
        </p>
        <Note title="Tip">
          <p>
            Add a Time Zone question or column to your forms and sheets and map it. RealtyVA schedules calls and
            texts by each lead's local time. Without it, the time zone is worked out from the phone number, and
            leads whose number gives no clear answer wait until someone sets their time zone.
          </p>
        </Note>
        <h3>Add a lead by hand</h3>
        <Fig
          name="16-add-lead"
          alt="The Add a lead window with name, phone, email, time zone, budget and consent fields"
          caption={<>Adding a lead from a call, walk-in or referral.</>}
        />
        <Steps>
          <li>
            On <strong>Leads</strong>, click <strong>Add Leads → Add a lead</strong>.
          </li>
          <li>
            Enter a first name and a phone or email. For the phone, pick the country from the list, then type the
            number.
          </li>
          <li>
            Tick <strong>Lead agreed to be contacted</strong> only if the lead said yes to calls and texts.
          </li>
          <li>
            Tick <strong>Start AI outreach now</strong> if you want the AI to reach out. Leave it off to contact
            them yourself. Then click <strong>Add lead</strong>.
          </li>
        </Steps>
        <p>
          A lead added without consent waits under <strong>Import Review → Consent needed</strong>, and is not called
          or texted until you mark their consent there.
        </p>
        <h3>Import a file</h3>
        <Fig
          name="16b-import-file"
          alt="The Import leads from a file window with a template download and a drop zone"
          caption={<>CSV or Excel (.xlsx), up to 5 MB and 10,000 rows. Download the template to see every column RealtyVA reads.</>}
        />
        <Steps>
          <li>
            On <strong>Leads</strong>, click <strong>Add Leads → Import from CSV / Excel</strong>.
          </li>
          <li>
            Drop in your file. The first row must hold the column headings. Phones keep their + and leading zeros.
          </li>
          <li>Check which column holds what. Columns you don't map can be kept as extra fields.</li>
          <li>
            Tick the rows to approve now and click the import button. Ticked rows are approved on import, and the
            rest wait in Import Review.
          </li>
        </Steps>
        <p>
          Before importing you choose what happens to the approved leads: <strong>Start now</strong>,{' '}
          <strong>Schedule</strong> a start time, or <strong>Save only</strong> to keep them in Leads and
          decide later. Calls only go out inside each lead's contact hours. Leave a row unticked if you want to check
          it first.
        </p>
        <h3>Saved-only leads</h3>
        <p>
          They wait in <strong>Leads → Saved only</strong>. Nobody calls or texts them. When you are ready, tick
          the ones to call (or tick the page, then <strong>Select all</strong> for the whole list), click{' '}
          <strong>Start outreach</strong> and choose Start now or Schedule. A single lead can be started from its own
          page. If a saved lead fills in one of your connected forms again, they are called right away, because they
          just asked to be contacted. A cancelled schedule puts its leads back in Saved only.
        </p>
        <h3>Following a batch on the Outreach page</h3>
        <p>
          Every batch you start or schedule (a file, an approval in Import Review or Needs review, a connected app,
          or leads started from Saved only) shows up on <strong>Outreach</strong>, named after where it came from.
          Each one counts who <strong>talked</strong> with the AI, who went to <strong>voicemail</strong>, who
          didn't pick up, which calls <strong>failed</strong>, who is still <strong>waiting</strong>, and how many
          booked an appointment. Click a count, or <strong>View leads</strong>, to see those leads and open any of
          them. A scheduled batch can be moved or cancelled there until it starts. Leads from forms and webhooks
          are called one by one as they arrive, so they are not batches: their calls are in Call History.
        </p>
      </>
    ),
  },
  {
    id: 'review',
    title: 'Review new leads',
    body: (
      <>
        <h3>Import Review</h3>
        <Fig
          name="18-import-review"
          alt="Import Review with four imported leads, three of them selected"
          caption={<>Imported leads waiting for review. Clean rows are already selected.</>}
        />
        <p>Import Review has three tabs:</p>
        <ul>
          <li>
            <strong>Waiting for review:</strong> rows from your uploaded files. Select the ones to keep and click{' '}
            <strong>Approve</strong>, or click <strong>Reject</strong>. Both ask you to confirm first. When you
            approve many at once you choose Start now, Schedule or Save only. A lead with no phone number stays paused after you approve it.
          </li>
          <li>
            <strong>Rejected:</strong> rows you turned down. They are closed and never contacted.
          </li>
          <li>
            <strong>Consent needed:</strong> leads added by hand without consent. Click{' '}
            <strong>Mark consent given</strong> only if they gave prior express written consent to be called and
            texted, including by an AI assistant.
          </li>
        </ul>
        <p>
          <strong>History</strong> lists every file you imported. <strong>Remove import</strong> rejects that file's
          rows that are still waiting and keeps the ones already approved.
        </p>
        <Note>
          <p>
            If file import is turned off, this page is called <strong>Consent Review</strong> and only appears in
            the sidebar while a lead is waiting for consent.
          </p>
        </Note>
        <h3>Duplicates</h3>
        <Fig
          name="19-duplicates"
          alt="Duplicates page showing two Luis Ortega leads with the same phone number"
          caption={<>Two leads that look like the same person. Choose which one to keep, then Merge.</>}
        />
        <p>
          When a new entry comes in with a phone or email you already have, it is added to the existing lead on its
          own. The Duplicates page is for the rest:
        </p>
        <ul>
          <li>
            Same phone number or same email is a <strong>strong match</strong>. The same inbox written differently
            (dots or a +tag) is a <strong>likely match</strong>. The same number with a different country code is a{' '}
            <strong>possible match</strong>. Names are never used.
          </li>
          <li>
            Pick the lead to keep, then click <strong>Merge</strong> twice. Texts, calls, meetings and sources move
            to the kept lead, blanks are filled and nothing is overwritten. You can undo the latest merge from the kept
            lead.
          </li>
          <li>
            <strong>Not the same person</strong> dismisses the pair. <strong>Scan now</strong> looks for new pairs
            right away. A scan also runs every night.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'work-leads',
    title: 'Work your leads',
    body: (
      <>
        <Fig
          name="15-leads"
          alt="All Leads list with temperature, budget, source, assigned agent and status columns"
          caption={<>All Leads, newest first. Use the tabs, the search box and the source and agent filters to narrow the list.</>}
        />
        <ul>
          <li>
            The tabs show all leads, hot, warm and cold leads, new leads, and leads with a booked appointment.
          </li>
          <li>Search finds a lead by name, phone, email or location.</li>
          <li>
            <strong>Temperature:</strong> every new lead starts as Cold. The AI moves it to Warm or Hot from what
            the lead tells it.
          </li>
          <li>
            A shield icon next to a name means something needs a person: a review, a possible duplicate, a phone
            that can't be dialed, or a time zone to check. Hover it to see why.
          </li>
          <li>Under the status you can see where outreach stands, for instance "Outreach paused".</li>
        </ul>
        <h3>Lead statuses</h3>
        <div className="lp-guide-table">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Meaning</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>New</td><td>Just arrived. Outreach has not started yet.</td></tr>
              <tr><td>Contacting</td><td>The AI is working through the outreach steps.</td></tr>
              <tr><td>Engaged</td><td>The lead replied or talked with the AI.</td></tr>
              <tr><td>Follow-up</td><td>Not ready yet, with the reason (no answer, not ready, callback requested, needs time, appointment canceled, no-show or other).</td></tr>
              <tr><td>Interested</td><td>Qualified and wants to talk.</td></tr>
              <tr><td>Appointment requested</td><td>Asked for a meeting that is not booked yet.</td></tr>
              <tr><td>Appointment booked</td><td>Has a meeting on the calendar.</td></tr>
              <tr><td>Not interested</td><td>Said no, or opted out.</td></tr>
              <tr><td>Unresponsive</td><td>Never replied after the follow-up ended.</td></tr>
              <tr><td>Closed</td><td>Finished with.</td></tr>
              <tr><td>Invalid</td><td>Wrong number or not a real lead.</td></tr>
            </tbody>
          </table>
        </div>
        <h3>The lead window</h3>
        <p>Click a lead to open its window.</p>
        <Fig
          name="17-lead-window"
          alt="A lead window with buttons, the flow bar and the lead's details"
          caption={<>The lead window. The <b>Flow</b> bar shows where the lead is in your outreach strategy.</>}
        />
        <ul>
          <li>
            <strong>Edit lead</strong> corrects the name, contact details and what they are looking for.
          </li>
          <li>
            <strong>Assign agent</strong> (or <strong>Reassign agent</strong>) shows each agent's current load.
            Agents at their lead capacity can't be picked.
          </li>
          <li>
            <strong>Pause outreach</strong> shows exactly what will stop before you confirm. If the lead texts while
            paused, the AI still answers. <strong>Resume outreach</strong> starts it again.
          </li>
          <li>
            <strong>Start AI Outreach</strong> appears when outreach has not started yet for this lead.
          </li>
          <li>
            The tabs show the lead's details, their texts, their AI calls (with recording, summary and transcript),
            their appointments, and a History of everything the outreach did for them and why.
          </li>
        </ul>
        <Fig
          name="17b-lead-notes"
          alt="The lower part of the lead window with the time zone, team notes and a booked meeting"
          caption={<>Further down: the lead's time zone, team notes, and the meeting they booked.</>}
        />
        <ul>
          <li>
            <strong>Team notes</strong> are for your team, and the AI reads the newest five before it calls or
            texts the lead. A note can be up to 500 characters.
          </li>
          <li>
            Under <strong>Book a meeting</strong>, click one of the assigned agent's event types to open the
            booking page with the lead's name and email filled in. The lead needs an agent who is linked to the
            calendar.
          </li>
          <li>
            A lead waiting for review shows a banner: "Waiting for review — not called or texted until approved".
            Click <strong>Approve and start outreach</strong> when it looks right.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'texts-calls',
    title: 'Texts and AI calls',
    body: (
      <>
        <h3>Chat History</h3>
        <Fig
          name="20-conversations"
          alt="Chat History with a list of text threads and one thread open"
          caption={<>Every text thread: what was sent, what came back, and who asked to stop.</>}
        />
        <ul>
          <li>
            For owners this page is read-only. The <strong>agent</strong> badge means an agent has taken over that
            chat and the AI is off for that lead. The <strong>stop</strong> badge means the lead opted out.
          </li>
          <li>
            Only the lead's assigned agent can take over a chat, from Chat History (see{' '}
            <a href="#agent-app">The agent's app</a>).
          </li>
        </ul>
        <Note title="When a lead says stop">
          <p>
            If a lead replies STOP, or something like "unsubscribe" or "remove me", that phone number is opted out
            for every lead that uses it. All outreach and follow-ups stop, a lead who was still being worked is
            marked Not interested, and they get one confirmation text. If they reply START later they can get texts again, but automated
            outreach stays paused. An opt-out cannot be undone from inside RealtyVA.
          </p>
        </Note>
        <h3>Call History</h3>
        <Fig
          name="21-calls"
          alt="Call History with stats, filters, a list of calls and one call's recording and lead qualification"
          caption={<>Call History. Pick a call to hear the recording and see how the AI scored the lead. The AI summary and the transcript are further down.</>}
        />
        <ul>
          <li>The tiles show total calls, how many connected, the average length and appointments booked.</li>
          <li>Filter by lead name or number, outcome, temperature, agent and date.</li>
          <li>
            <strong>Lead qualification</strong> shows the score and each reason that added or took away points.
          </li>
          <li>
            The recording arrives about a minute after the call, and the transcript a minute or two after it.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'follow-ups',
    title: 'Follow-ups',
    body: (
      <>
        <p>
          A follow-up sequence keeps in touch with leads who need a follow-up, with texts and AI calls over days
          or weeks. Leads join a sequence by themselves: you pick the lead categories it is for, such as "No response",
          "Warm lead" or "Cold lead".
        </p>
        <Fig
          name="22-followups"
          alt="Follow-ups page with sequence cards showing who each one is for, its steps and lead counts"
          caption={<>Each card shows who the sequence is for, its steps as a row of call and text icons, and how many leads are in it or finished.</>}
        />
        <h3>When the lead responds</h3>
        <ul>
          <li>
            <strong>Answers the AI call.</strong> The AI talks to them and the sequence stops. What they said
            decides what's next: a hot lead goes to an agent, a warm or cold lead joins the sequence for it. If
            that is the sequence they were in, it goes on from the step they were on, not from the start.
          </li>
          <li>
            <strong>Asks for a call or text at a time,</strong> on a call or by text ("call me in 5 minutes"). The
            AI sets it, and nothing else is sent before then. If they miss that call, they go back to the sequence
            they were in, at the step they were on.
          </li>
          <li>
            <strong>Texts back.</strong> The AI replies, and the next step waits until the chat goes quiet. If they
            only chatted, the steps then carry on as planned. A "text them if they don't pick up" is skipped when
            they have already texted you since that call. With AI texting off, the sequence pauses and your team
            is told.
          </li>
          <li>
            <strong>Asks for an agent, or is ready to buy.</strong> They become a hot lead, the sequence stops and
            your team is told.
          </li>
          <li>
            <strong>Books a meeting.</strong> Everything stops.
          </li>
          <li>
            <strong>Says STOP or not interested,</strong> on a call or by text. Everything stops.
          </li>
          <li>
            <strong>Texts you when no sequence is running.</strong> The AI replies, and the lead is flagged so an
            agent reaches out.
          </li>
          <li>
            <strong>Never responds.</strong> After the last step they get a little time to reply, then are marked
            Unresponsive. If none of the texts was delivered and no call went through, they are not marked
            Unresponsive: the lead is flagged so you can check the number or your texting setup.
          </li>
        </ul>
        <p>
          Steps follow the same contact hours and daily limits as outreach, on the lead's own clock. A step due
          outside them waits. A new office has no sequences, so create one for each case you want covered.
        </p>
        <h3>Create a sequence</h3>
        <Fig
          name="23-sequence-editor"
          alt="The sequence page in three parts: who gets it, the follow-up steps by day with one step open for editing, and what happens if they never reply"
          caption={<>One page, three parts: who gets it, the steps by day (click one to edit it and see what the lead gets), and what happens if they never reply.</>}
        />
        <Steps>
          <li>
            On <strong>Follow-ups</strong>, click <strong>New sequence</strong> (<strong>Create a sequence</strong>{' '}
            when you have none yet).
          </li>
          <li>
            Click <strong>Start from scratch</strong>, or pick a playbook. Each playbook shows its steps, such as "Day 1 ·
            Call, Day 1 · Text if missed, Day 3 · Call", and fills in the page. You can change everything after.
          </li>
          <li>
            <strong>Who gets it:</strong> pick one or more lead categories. The page shows how many leads match now.
          </li>
          <li>
            <strong>Follow-up steps:</strong> click <strong>Add step</strong> for an AI call or a text. Click a step to
            open it: the day it goes out, the message (for a text) or a note for the AI and what to do on voicemail (for
            a call). The right side shows what the lead gets. On a call, <strong>Text them if they don't pick up</strong>{' '}
            adds a text that goes the same day, only if the call was missed.
          </li>
          <li>
            <strong>If they never reply:</strong> how long to wait after the last step, and whether to mark them
            Unresponsive or leave them in Follow-up.
          </li>
          <li>
            Click <strong>Launch</strong>. Choose whether only new leads join from now on, or the leads that match today
            start too, then click <strong>Launch</strong> again.
          </li>
        </Steps>
        <p>
          Day 0 is the day a lead joins. The first step you add is on Day 0, and each new step two days after the last;
          change the day in the step. Until you launch, the sequence is a draft and saves by itself ("Draft · saved" next
          to the name). If Launch can't be clicked yet, the text next to it says what is missing, such as "Pick who gets
          it to launch". Click the name to rename it.
        </p>
        <p>
          Each lead category can be in only one live sequence at a time. If another live sequence already has it, the
          page says which one; click <strong>Move it here</strong> to take it over when you launch. A lead who replied or
          talked on a call is never marked Unresponsive; if nothing was booked, the lead is flagged for an agent to reach
          out.
        </p>
        <p>
          To pause a live sequence or make it live again, use the switch on its card. Paused sends nothing: new leads
          don't join, and leads already in it wait where they are. Make it live again and they carry on from there. To
          change a live sequence, click <strong>Edit</strong>; your changes reach leads only when you click{' '}
          <strong>Save changes</strong>. If you edit the steps while leads are in it, each lead keeps its place and never
          gets a step twice. A draft's card has <strong>Continue</strong> instead. To remove a sequence, click the bin
          icon: every lead in it stops getting it, and the leads table keeps their history.
        </p>
      </>
    ),
  },
  {
    id: 'appointments',
    title: 'Appointments',
    body: (
      <>
        <Fig
          name="24-appointments"
          alt="Scheduled Appointments page with three upcoming meetings"
          caption={<>Meetings booked with your leads, by your team or by the AI.</>}
        />
        <ul>
          <li>
            Switch between upcoming, past, canceled and all meetings. When meetings involve more than one agent,
            you can also filter by agent.
          </li>
          <li>
            <strong>Join Link</strong> opens the video call. <strong>View Lead Profile</strong> opens the lead.
          </li>
          <li>
            A meeting is linked to a lead when the AI booked it, when it was booked through the lead's own booking
            link, or by the email the invitee used. Settings → Calendar → Meetings also lists meetings that are not
            linked to a lead.
          </li>
          <li>
            When a lead books, they move to Appointment booked and their outreach and follow-ups stop. If they cancel
            and have no other meeting coming up, they move to Follow-up, and join your sequence for canceled
            meetings if you have one.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'assistant',
    title: 'Ask RealtyVA',
    body: (
      <>
        <p>
          Ask RealtyVA is an assistant that knows your leads, calls, texts, calendar and team. Ask in plain words,
          the way you would ask a colleague.
        </p>
        <Fig
          name="26-assistant-chat"
          alt="An Ask RealtyVA chat with an answer about today's leads and an approval card to assign a lead"
          caption={<>An answer with its sources underneath, and a change waiting for approval.</>}
        />
        <ul>
          <li>
            Under each answer you can see where it came from, such as lead records or office activity, and rate it
            with a thumbs up or down.
          </li>
          <li>
            When you ask for a change to your leads or office, the assistant shows an <strong>approval card</strong>{' '}
            first. Nothing changes until you click <strong>Approve</strong>. A card expires after 10 minutes.
          </li>
          <li>
            A change to more than 10 leads at once asks you to type the number of leads to confirm, and needs the
            bulk permission. Up to 500 leads can be changed at a time.
          </li>
          <li>
            On every other page, the round button at the bottom right opens a small chat. Tap it to type. In
            browsers that support speech input, you can also hold it to speak.
          </li>
          <li>
            Earlier chats are under <strong>Your chats</strong> on the Ask RealtyVA page (on wide screens), with{' '}
            <strong>New chat</strong> at the top of the list, and behind the <strong>Past chats</strong> icon in the
            small chat. After 8 hours away, a new chat starts,
            with a link to carry on the old one. A chat is deleted after 90 days without a new message.
          </li>
          <li>
            The assistant can remember things you ask it to, up to 50 items. Saving or forgetting these happens
            straight away, without a card.
          </li>
        </ul>
        <p>
          <strong>Settings → Ask RealtyVA</strong> turns it on or off for the office, sets a monthly limit and shows
          its activity log. Who can use it is set per role in Roles &amp; Permissions, with the "Use Ask RealtyVA"
          permission.
        </p>
      </>
    ),
  },
  {
    id: 'slack-gmail',
    title: 'Slack and Gmail',
    body: (
      <>
        <h3>Slack</h3>
        <p>
          Connect your office's Slack workspace on Integrations. The alert settings open right after you connect.
          Later, click <strong>Set up</strong> or <strong>Alerts</strong> on the connected account.
        </p>
        <ul>
          <li>
            Pick a channel for each alert, or leave it off. The alerts are: a lead replied by text (when the AI is
            not answering that lead), a lead was assigned, a lead turned hot, a meeting was booked, a meeting was canceled, nobody took a live transfer,
            a connection stopped working, and a daily summary.
          </li>
          <li>
            Channel posts show the lead's name and what happened, never their phone, email or texts. To use a
            private channel, invite the RealtyVA app to it in Slack first.
          </li>
          <li>
            Agents can also get alerts about their own leads as a direct message, in the Slack account they linked.
            An agent who has not linked one is found by the email they sign in to RealtyVA with.
          </li>
          <li>
            Team members can chat with Ask RealtyVA in a Slack direct message once they link their own Slack account:
            with the link the RealtyVA app sends when they message it in Slack (it works for 30 minutes), or with
            <strong> Connect my Slack account</strong> on the Slack card in Integrations. Their Slack email can be different from their RealtyVA email: they sign in to
            Slack and confirm. Admins see who is linked on the Slack card and can unlink someone, but never link anyone.
            Only the person who asked can approve a change.
          </li>
          <li>
            <strong>Assistant in channels</strong> lets the assistant answer @mentions in channels. It is off until
            you turn it on, because everyone in the channel can see the answers.
          </li>
        </ul>
        <h3>Gmail</h3>
        <ul>
          <li>
            Once connected, Ask RealtyVA can read, search and send email for the person who connected Gmail. Every
            email is shown to you for approval before it is sent.
          </li>
          <li>
            Lead import is optional: choose a label, how far back to start (7 to 90 days) and, if you like, a search
            such as <code>from:realtor.com</code>. Use Preview to check, then Save. You choose when leads from Gmail
            are called, like other app leads.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'agent-app',
    title: "The agent's app",
    body: (
      <>
        <p>
          Agents use the same app as the owner, with the pages their role allows. The Agent role starts with Ask
          RealtyVA, the Dashboard, Leads, Chat History, Call History, Appointments and Availability, each showing
          only the leads assigned to them. The owner can add more on the Roles &amp; Permissions page.
        </p>
        <h3>Taking over a chat</h3>
        <Steps>
          <li>
            In <strong>Chat History</strong>, open your lead's thread and click <strong>Take over chat</strong>, then
            confirm.
          </li>
          <li>
            The AI stops answering that lead, and every automated call and text to them stops. The lead gets a short
            text saying you are taking over, unless the owner turned that greeting off.
          </li>
          <li>Type your reply and press Enter to send. Shift+Enter adds a new line.</li>
          <li>
            Click <strong>Hand back to AI</strong> when you are done. The AI answers their texts again, but automated
            outreach stays off.
          </li>
        </Steps>
        <h3>Availability</h3>
        <Fig
          name="30-agent-availability"
          alt="Availability with the agent's calendar link status and working hours"
          caption={<>Availability shows whether the agent is linked to the office calendar, and their working hours.</>}
        />
        <p>
          Bookable times come from the agent's own Calendly or Cal.com availability. Working hours here are in the
          agent's own time zone, and live transfers only ring them inside these hours.
        </p>
      </>
    ),
  },
  {
    id: 'good-to-know',
    title: 'Good to know',
    body: (
      <>
        <div className="lp-guide-split">
          <div>
            <h4>The AI does</h4>
            <ul>
              <li>Texts and calls each new lead, inside their own calling hours.</li>
              <li>Asks your questions and scores the lead.</li>
              <li>Answers the lead's texts.</li>
              <li>Books meetings in Calendly.</li>
              <li>Follows up with leads who are not ready, through your sequences.</li>
            </ul>
          </div>
          <div>
            <h4>Your team does</h4>
            <ul>
              <li>Approves imported leads and records consent.</li>
              <li>Assigns hot leads that have no agent.</li>
              <li>Takes over chats and takes live transfers.</li>
              <li>Meets the lead and closes the deal.</li>
              <li>Approves the changes Ask RealtyVA suggests.</li>
            </ul>
          </div>
        </div>
        <ul>
          <li>Calls and texts follow each lead's local time, and the do-not-contact list always wins.</li>
          <li>
            Bulk leads (file uploads and what is already in an app when you connect it) wait until you choose when to
            call them, or are saved only until you start them. New form responses and webhook leads are called right away, unless something needs a fix first.
          </li>
          <li>Leads you add by hand are only contacted once their consent is recorded.</li>
          <li>Everything the AI said on a call is in Call History, and every text is in Chat History.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'checklist',
    title: 'Quick-start checklist',
    body: (
      <>
        <ol className="lp-guide-check">
          <li>Create your account and confirm your email.</li>
          <li>Set your time zone and business hours in Settings → General.</li>
          <li>Connect Telnyx in Call Assistant and check that calls and texts are ready.</li>
          <li>Connect Calendly or Cal.com, and check that each agent's calendar email matches their RealtyVA email.</li>
          <li>Read through the Call Assistant: greeting, outreach steps, contact hours and questions.</li>
          <li>Add your agents on Team.</li>
          <li>Connect your lead sources, or set up a webhook.</li>
          <li>Create at least one follow-up sequence, for instance for leads who don't answer.</li>
          <li>
            Add yourself as a test lead with <strong>Lead agreed to be contacted</strong> and{' '}
            <strong>Start AI outreach now</strong> ticked, and watch the first text and call arrive.
          </li>
          <li>Approve leads waiting in Import Review, and leads from connected apps from their lead window.</li>
        </ol>
      </>
    ),
  },
];
