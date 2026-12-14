import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Link2, Loader2, XCircle } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { goToSlackSignIn, SLACK_AGREED_KEY, slackApi, slackErrorCode, type SlackAccount, type SlackLinkPreview, type SlackSignInResult } from '../../utils/slackApi';
import { AuthLayout } from '../auth/AuthLayout';
import { Button } from '../common/Button';

/** Why the page shows an error after Slack (the callback's `error`), in the person's words. */
const SIGN_IN_ERRORS: Record<string, { title: string; text: string }> = {
  canceled: { title: 'Slack sign-in canceled', text: 'Nothing was linked. You can try again whenever you like.' },
  expired: { title: 'This sign-in has expired', text: 'Slack sign-ins work for 30 minutes and only once. Start again from RealtyVA.' },
  wrong_workspace: {
    title: 'That’s a different Slack workspace',
    text: 'You signed in to a Slack workspace your office has not connected. Try again, and choose your office’s workspace on Slack’s page.',
  },
  other_account: {
    title: 'That’s a different Slack account',
    text: 'You signed in to Slack as someone other than the person the RealtyVA app sent the link to. Sign in to Slack as yourself, or send the RealtyVA app a message from your own Slack account for a new link.',
  },
  failed: { title: 'Slack could not confirm your account', text: 'Nothing was linked. Try again in a minute.' },
};

export type View =
  | { kind: 'loading'; text: string }
  /** The bot's link, same email: one click. */
  | { kind: 'one-click'; workspace: string; slack: SlackAccount; replaces: SlackAccount | null }
  /** The emails differ. From the bot's link: confirm with Slack first. After Slack: the explicit yes. */
  | { kind: 'different'; via: 'token' | 'result'; workspace: string; slack: SlackAccount; realtyvaEmail: string; replaces: SlackAccount | null; canSignIn: boolean }
  /** After Slack, same email, but it replaces the person's earlier Slack account. */
  | { kind: 'replace'; workspace: string; slack: SlackAccount; replaces: SlackAccount }
  | { kind: 'busy'; text: string }
  | { kind: 'linked'; workspace: string }
  | { kind: 'taken'; workspace: string }
  | { kind: 'failed'; title: string; text: string; retry: boolean };

/** The bot's link page, from the server's preview. */
export function viewForPreview(p: SlackLinkPreview): View {
  if (p.linked) return { kind: 'linked', workspace: p.workspace };
  if (p.linkedToOther) return { kind: 'taken', workspace: p.workspace };
  if (p.sameEmail) return { kind: 'one-click', workspace: p.workspace, slack: p.slack, replaces: p.replaces };
  return { kind: 'different', via: 'token', workspace: p.workspace, slack: p.slack, realtyvaEmail: p.realtyvaEmail, replaces: p.replaces, canSignIn: p.signIn };
}

/**
 * Back from Slack: link at once (`confirm`, saying whether the emails differ) when the email is the
 * same, or the person already agreed to this Slack email on the bot's link page; otherwise ask.
 * `agreed` is the Slack email they agreed to, if any.
 */
export function stepAfterSignIn(r: SlackSignInResult, agreed: string | null): { confirm: { differentEmail: boolean } } | { view: View } {
  if (r.linked) return { view: { kind: 'linked', workspace: r.workspace } };
  if (r.linkedToOther) return { view: { kind: 'taken', workspace: r.workspace } };
  if (!r.replaces && (r.sameEmail || (agreed !== null && agreed === (r.slack.email ?? '')))) return { confirm: { differentEmail: !r.sameEmail } };
  if (!r.sameEmail) {
    return { view: { kind: 'different', via: 'result', workspace: r.workspace, slack: r.slack, realtyvaEmail: r.realtyvaEmail, replaces: r.replaces, canSignIn: true } };
  }
  return { view: { kind: 'replace', workspace: r.workspace, slack: r.slack, replaces: r.replaces! } };
}

/** The page after Slack sent the browser back with an error code. */
export const viewForSignInError = (code: string): View => ({ kind: 'failed', ...(SIGN_IN_ERRORS[code] ?? SIGN_IN_ERRORS.failed), retry: true });

/**
 * Where a person links their own Slack account to RealtyVA. Signed in (RequireAuth brings them back
 * here after logging in). Two ways in:
 *
 * - /slack/link?token=… : the "Link my account" button the RealtyVA app sends in a Slack DM. The
 *   same email links in one click; a different one is confirmed by signing in to Slack.
 * - /slack/connect?result=… or ?error=… : where the browser lands after Sign in with Slack, from
 *   here or from "Connect my Slack account" on the Slack card in Integrations.
 *
 * The server decides everything (which Slack account, which workspace, whose sign-in it was); this
 * page only shows it and asks for the yes when the emails differ.
 */
export const SlackLinkPage: React.FC = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const result = params.get('result') ?? '';
  const signInError = params.get('error') ?? '';
  const [view, setView] = useState<View>({ kind: 'loading', text: 'Checking the link…' });
  const started = useRef(false);

  const fail = useCallback((e: unknown) => {
    const code = slackErrorCode(e);
    if (code === 'SLACK_ACCOUNT_LINKED_ELSEWHERE') {
      setView({ kind: 'taken', workspace: 'your Slack workspace' });
      return;
    }
    setView({ kind: 'failed', title: code === 'SLACK_LINK_EXPIRED' ? 'This link has expired' : 'Could not link your account', text: messageFor(e), retry: true });
  }, []);

  const confirmResult = useCallback(
    async (id: string, differentEmail: boolean) => {
      setView({ kind: 'busy', text: 'Linking your Slack account…' });
      try {
        const r = await slackApi.confirmSignIn(id, differentEmail);
        sessionStorage.removeItem(SLACK_AGREED_KEY);
        setView({ kind: 'linked', workspace: r.workspace });
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    if (signInError) {
      setView(viewForSignInError(signInError));
      return;
    }

    if (result) {
      void slackApi
        .signInResult(result)
        .then((r) => {
          const step = stepAfterSignIn(r, sessionStorage.getItem(SLACK_AGREED_KEY));
          if ('confirm' in step) void confirmResult(result, step.confirm.differentEmail);
          else setView(step.view);
        })
        .catch(fail);
      return;
    }

    if (!token) {
      setView({ kind: 'failed', title: 'Could not link your account', text: 'This link is missing its code. Send the RealtyVA app a message in Slack to get a new one.', retry: true });
      return;
    }
    void slackApi
      .preview(token)
      .then((p) => setView(viewForPreview(p)))
      .catch(fail);
  }, [token, result, signInError, fail, confirmResult]);

  const linkOneClick = async () => {
    setView({ kind: 'busy', text: 'Linking your Slack account…' });
    try {
      const r = await slackApi.confirmLink(token);
      setView({ kind: 'linked', workspace: r.workspace });
    } catch (e) {
      fail(e);
    }
  };

  /**
   * To Slack's sign-in. From the bot's link page it stays bound to the Slack member the link was
   * sent to; a retry after an error starts fresh, for any Slack account of the office's workspace.
   */
  const signInWithSlack = async (fromLink: boolean, agreedEmail?: string | null) => {
    setView({ kind: 'busy', text: 'Opening Slack…' });
    try {
      await goToSlackSignIn(fromLink && token ? token : undefined, agreedEmail);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <SlackLinkView
      view={view}
      onLinkOneClick={() => void linkOneClick()}
      onSignIn={(fromLink, agreedEmail) => void signInWithSlack(fromLink, agreedEmail)}
      onConfirm={(differentEmail) => void confirmResult(result, differentEmail)}
      onLeave={() => navigate('/assistant')}
    />
  );
};

/** The page for one state. Every action goes back to SlackLinkPage. */
export const SlackLinkView: React.FC<{
  view: View;
  onLinkOneClick: () => void;
  /** To Slack's sign-in; `fromLink` keeps it bound to the bot's link. */
  onSignIn: (fromLink: boolean, agreedEmail?: string | null) => void;
  onConfirm: (differentEmail: boolean) => void;
  onLeave: () => void;
}> = ({ view, onLinkOneClick, onSignIn, onConfirm, onLeave }) => {
  const leave = onLeave;
  return (
    <AuthLayout title="Slack" subtitle="Chat with RealtyVA in Slack" footer={null}>
      <div className="space-y-3" role="status" aria-live="polite" data-view={view.kind}>
        <div className="flex justify-center">
          {view.kind === 'loading' || view.kind === 'busy' ? (
            <Loader2 className="w-6 h-6 text-emerald-400 animate-spin" />
          ) : view.kind === 'linked' ? (
            <CheckCircle2 className="w-6 h-6 text-emerald-400" />
          ) : view.kind === 'failed' || view.kind === 'taken' ? (
            <XCircle className="w-6 h-6 text-rose-400" />
          ) : view.kind === 'different' ? (
            <AlertTriangle className="w-6 h-6 text-amber-400" />
          ) : (
            <Link2 className="w-6 h-6 text-sky-400" />
          )}
        </div>

        {(view.kind === 'loading' || view.kind === 'busy') && <p className="text-sm text-slate-400 text-center">{view.text}</p>}

        {view.kind === 'one-click' && (
          <>
            <h2 className="text-base font-bold text-white text-center">Link your Slack account</h2>
            <p className="text-sm text-slate-400 text-center">
              The RealtyVA assistant will answer you in a direct message in <strong className="text-white">{view.workspace}</strong>, as you: it sees what
              you can see in RealtyVA, and asks before it changes anything. Your own lead alerts come there too.
            </p>
            <Accounts workspace={view.workspace} slack={view.slack} replaces={view.replaces} />
            <Actions>
              <Button onClick={onLinkOneClick}>Link my account</Button>
              <Button variant="secondary" onClick={leave}>
                Not now
              </Button>
            </Actions>
          </>
        )}

        {view.kind === 'different' && (
          <>
            <h2 className="text-base font-bold text-white text-center">Your Slack email is different</h2>
            <p className="text-sm text-slate-400 text-center">
              Your Slack account uses a different email address than your RealtyVA account. Do you want to link this Slack account to your RealtyVA
              profile?
            </p>
            <Accounts workspace={view.workspace} slack={view.slack} realtyvaEmail={view.realtyvaEmail} replaces={view.replaces} highlightEmails />
            {view.via === 'token' ? (
              view.canSignIn ? (
                <>
                  <p className="text-2xs text-slate-500 text-center">To keep your account safe, Slack will ask you to sign in and confirm this is you.</p>
                  <Actions>
                    <Button onClick={() => onSignIn(true, view.slack.email)}>Yes, confirm with Slack</Button>
                    <Button variant="secondary" onClick={leave}>
                      Cancel
                    </Button>
                  </Actions>
                </>
              ) : (
                <p className="text-sm text-amber-200 text-center">
                  Linking a Slack account with a different email needs Slack sign-in, which is not set up on this server yet. Ask your administrator.
                </p>
              )
            ) : (
              <Actions>
                <Button onClick={() => onConfirm(true)}>Yes, link this Slack account</Button>
                <Button variant="secondary" onClick={leave}>
                  Cancel
                </Button>
              </Actions>
            )}
          </>
        )}

        {view.kind === 'replace' && (
          <>
            <h2 className="text-base font-bold text-white text-center">Switch your Slack account?</h2>
            <p className="text-sm text-slate-400 text-center">You already linked another Slack account. Linking this one unlinks the other.</p>
            <Accounts workspace={view.workspace} slack={view.slack} replaces={view.replaces} />
            <Actions>
              <Button onClick={() => onConfirm(false)}>Link this account</Button>
              <Button variant="secondary" onClick={leave}>
                Keep the old one
              </Button>
            </Actions>
          </>
        )}

        {view.kind === 'linked' && (
          <>
            <h2 className="text-base font-bold text-white text-center">You’re linked</h2>
            <p className="text-sm text-slate-400 text-center">
              Open Slack, find <strong className="text-white">RealtyVA</strong> under Apps in <strong className="text-white">{view.workspace}</strong>, and
              send it a message. It answers as you.
            </p>
            <Actions>
              <Button variant="secondary" onClick={leave}>
                Open RealtyVA
              </Button>
            </Actions>
          </>
        )}

        {view.kind === 'taken' && (
          <>
            <h2 className="text-base font-bold text-white text-center">This Slack account is already linked</h2>
            <p className="text-sm text-slate-400 text-center">
              It is linked to another RealtyVA user, so it can’t be linked to you. If it’s yours, ask an admin to
              unlink it in Integrations → Slack, then try again.
            </p>
            <Actions>
              <Button variant="secondary" onClick={leave}>
                Open RealtyVA
              </Button>
            </Actions>
          </>
        )}

        {view.kind === 'failed' && (
          <>
            <h2 className="text-base font-bold text-white text-center">{view.title}</h2>
            <p className="text-sm text-slate-400 text-center">{view.text}</p>
            <Actions>
              {view.retry && <Button onClick={() => onSignIn(false)}>Try again with Slack</Button>}
              <Button variant="secondary" onClick={leave}>
                Open RealtyVA
              </Button>
            </Actions>
          </>
        )}
      </div>
    </AuthLayout>
  );
};

const Actions: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="flex flex-wrap justify-center gap-2 pt-2">{children}</div>;

/** The two accounts side by side, so the person sees exactly what gets linked. */
const Accounts: React.FC<{
  workspace: string;
  slack: SlackAccount;
  realtyvaEmail?: string;
  replaces?: SlackAccount | null;
  highlightEmails?: boolean;
}> = ({ workspace, slack, realtyvaEmail, replaces, highlightEmails = false }) => {
  const email = highlightEmails ? 'text-amber-200 font-semibold' : 'text-slate-200';
  return (
    <dl className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs space-y-1.5" data-testid="slack-accounts">
      {realtyvaEmail && (
        <Row label="RealtyVA email">
          <span className={email}>{realtyvaEmail}</span>
        </Row>
      )}
      <Row label="Slack account">
        <span className="text-slate-200">{slack.name ?? 'Slack member'}</span>
        {' · '}
        <span className={email}>{slack.email ?? 'email not shared by Slack'}</span>
      </Row>
      <Row label="Workspace">
        <span className="text-slate-200">{workspace}</span>
      </Row>
      {replaces && (
        <Row label="Replaces">
          <span className="text-slate-400">
            {replaces.name ?? 'Slack member'}
            {replaces.email ? ` · ${replaces.email}` : ''}
          </span>
        </Row>
      )}
    </dl>
  );
};

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex gap-3">
    <dt className="w-28 shrink-0 text-slate-500">{label}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </div>
);
