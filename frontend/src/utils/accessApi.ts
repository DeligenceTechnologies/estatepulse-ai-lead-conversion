import { apiFetch } from '../lib/api';

/** GET /access: how long the office may use RealtyVA. */
export interface OrgAccess {
  /** none: no trial started. subscribed: a paid plan. granted: RealtyVA gave them time after a demo. */
  state: 'none' | 'subscribed' | 'trial' | 'granted' | 'ended';
  endsAt: string | null;
  daysLeft: number | null;
  /** The server refuses changes right now. It decides; this only tells the screen. */
  locked: boolean;
  /** A plan can be bought in the app right now. False: the way forward is a demo with the team. */
  plansOpen?: boolean;
}

export const accessApi = {
  get: () => apiFetch<OrgAccess>('/access', { auth: true }),
  /** Lets RealtyVA know they want a demo. Never in the way of opening the calendar. */
  demoClicked: () => void apiFetch('/access/demo-click', { method: 'POST', auth: true }).catch(() => undefined),
};

/** `action`: what the owner's button does. plan: open Plans & Billing. demo: book a call. */
export type AccessBanner = { tone: 'info' | 'warn' | 'danger'; text: string; action: 'plan' | 'demo' };

const DAYS_WARN = 7;

/** The strip above the page, or null for none. Members other than the owner see it only once things stop. */
export function accessBanner(access: OrgAccess | null, isOwner: boolean): AccessBanner | null {
  if (!access) return null;
  const action = access.plansOpen ? 'plan' : 'demo';
  if (access.locked) {
    return {
      tone: 'danger',
      action,
      text: isOwner
        ? 'Your free trial has ended. Calls, texts and changes are paused.'
        : `Your office’s free trial has ended. Calls, texts and changes are paused. Ask your office owner to ${access.plansOpen ? 'choose a plan' : 'book a demo'}.`,
    };
  }
  if (!isOwner) return null;
  if (access.state === 'ended') {
    return { tone: 'warn', action, text: `Your free trial has ended. ${access.plansOpen ? 'Choose a plan' : 'Book a demo'} to keep using RealtyVA.` };
  }
  if (access.daysLeft === null) return null;
  const days = access.daysLeft === 1 ? 'Last day' : `${access.daysLeft} days left`;
  const tone = access.daysLeft <= DAYS_WARN ? 'warn' : 'info';
  if (access.state === 'trial') return { tone, action, text: `Free trial: ${days.toLowerCase()}` };
  // Time given after a demo: said only when it is about to run out.
  return access.state === 'granted' && access.daysLeft <= DAYS_WARN ? { tone, action, text: `RealtyVA access: ${days.toLowerCase()}` } : null;
}
