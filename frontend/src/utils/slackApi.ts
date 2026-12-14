import { apiFetch } from '../lib/api';

/** How Slack proved the account is the person's: the same email, or Sign in with Slack. */
export type SlackLinkMethod = 'email_match' | 'slack_sign_in';

export interface SlackAccount {
  email: string | null;
  name: string | null;
}

/** The office's Slack workspace and the signed-in person's own link to it. */
export interface SlackStatus {
  /** Null until an admin connects the office's Slack. */
  workspace: { teamId: string; name: string; connected: boolean; url: string | null; botUserId: string | null } | null;
  link: { slackUserId: string; slackEmail: string | null; slackName: string | null; method: SlackLinkMethod; linkedAt: string } | null;
  /** Sign in with Slack is set up on the server (needed when the emails differ). */
  signIn: boolean;
}

/** The bot's DM link page, before the click. */
export interface SlackLinkPreview {
  workspace: string;
  linked: boolean;
  sameEmail: boolean;
  slack: SlackAccount;
  realtyvaEmail: string;
  linkedToOther: boolean;
  replaces: SlackAccount | null;
  signIn: boolean;
}

/** After Sign in with Slack: the Slack account Slack vouched for, waiting for the person's yes. */
export interface SlackSignInResult {
  workspace: string;
  slack: SlackAccount;
  realtyvaEmail: string;
  sameEmail: boolean;
  linked: boolean;
  linkedToOther: boolean;
  replaces: SlackAccount | null;
}

export interface SlackLinkedMember {
  userId: string;
  name: string;
  email: string;
  active: boolean;
  slackUserId: string;
  slackEmail: string | null;
  slackName: string | null;
  sameEmail: boolean;
  method: SlackLinkMethod;
  linkedAt: string;
}

export const slackApi = {
  status: () => apiFetch<SlackStatus>('/v1/slack/me', { auth: true }),
  unlinkSelf: () => apiFetch<{ unlinked: boolean }>('/v1/slack/me/link', { method: 'DELETE', auth: true }),
  preview: (token: string) => apiFetch<SlackLinkPreview>(`/v1/slack/link?token=${encodeURIComponent(token)}`, { auth: true }),
  confirmLink: (token: string) => apiFetch<{ workspace: string }>('/v1/slack/link', { method: 'POST', body: { token }, auth: true }),
  /** Slack's sign-in address; the browser goes there and comes back to /slack/connect. */
  startSignIn: (linkToken?: string) => apiFetch<{ url: string }>('/v1/slack/sign-in', { method: 'POST', body: linkToken ? { linkToken } : {}, auth: true }),
  signInResult: (id: string) => apiFetch<SlackSignInResult>(`/v1/slack/sign-in/result?id=${encodeURIComponent(id)}`, { auth: true }),
  confirmSignIn: (id: string, confirmDifferentEmail: boolean) =>
    apiFetch<{ workspace: string }>('/v1/slack/sign-in/confirm', { method: 'POST', body: { id, confirmDifferentEmail }, auth: true }),
  members: () => apiFetch<{ members: SlackLinkedMember[] }>('/v1/slack/members', { auth: true }),
  unlinkMember: (userId: string) => apiFetch<{ unlinked: boolean }>(`/v1/slack/members/${encodeURIComponent(userId)}`, { method: 'DELETE', auth: true }),
};

/**
 * Set before the browser goes to Slack from the bot's link page, once the person has seen both
 * emails and chose to link: back from Slack with that same account, the question is not asked twice.
 */
export const SLACK_AGREED_KEY = 'slack-link-agreed';

/**
 * Sends the browser to Slack's sign-in. `agreedEmail`: the Slack email the person already agreed to
 * link (the bot's link page showed it). Resolves only if it could not go.
 */
export async function goToSlackSignIn(linkToken?: string, agreedEmail?: string | null): Promise<void> {
  if (agreedEmail !== undefined) sessionStorage.setItem(SLACK_AGREED_KEY, agreedEmail ?? '');
  else sessionStorage.removeItem(SLACK_AGREED_KEY);
  try {
    const { url } = await slackApi.startSignIn(linkToken);
    window.location.assign(url);
  } catch (e) {
    sessionStorage.removeItem(SLACK_AGREED_KEY);
    throw e;
  }
}

/** The server's error code, for the Slack codes this client has no type for. */
export const slackErrorCode = (e: unknown): string | null => (e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : null);

/** "Rahul Sharma (rahul@gmail.com)", or whichever part is known. */
export const describeSlackAccount = (a: SlackAccount | { slackName: string | null; slackEmail: string | null }): string => {
  const name = 'name' in a ? a.name : a.slackName;
  const email = 'email' in a ? a.email : a.slackEmail;
  return name && email ? `${name} (${email})` : name ?? email ?? 'this Slack account';
};

/** The office's workspace in Slack on the web (the app is under Apps in its sidebar). */
export const slackWorkspaceUrl = (w: NonNullable<SlackStatus['workspace']>): string | null => (w.url?.startsWith('https://') ? w.url : null);
