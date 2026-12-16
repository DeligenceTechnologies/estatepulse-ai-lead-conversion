import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { SlackLinkPreview, SlackSignInResult } from '../../utils/slackApi';
import { describeSlackAccount } from '../../utils/slackApi';
import { SlackLinkView, stepAfterSignIn, viewForPreview, viewForSignInError, type View } from './SlackLinkPage';

const preview = (over: Partial<SlackLinkPreview> = {}): SlackLinkPreview => ({
  workspace: 'Abc Realty',
  linked: false,
  sameEmail: true,
  slack: { email: 'sunny@abc.com', name: 'Sunny P' },
  realtyvaEmail: 'sunny@abc.com',
  linkedToOther: false,
  replaces: null,
  signIn: true,
  ...over,
});

const result = (over: Partial<SlackSignInResult> = {}): SlackSignInResult => ({
  workspace: 'Abc Realty',
  slack: { email: 'rahul@gmail.com', name: 'Rahul S' },
  realtyvaEmail: 'rahul@abc.com',
  sameEmail: false,
  linked: false,
  linkedToOther: false,
  replaces: null,
  ...over,
});

const noop = () => undefined;
const render = (view: View) =>
  renderToString(
    <MemoryRouter>
      <SlackLinkView view={view} onLinkOneClick={noop} onSignIn={noop} onConfirm={noop} onLeave={noop} />
    </MemoryRouter>,
  ).replace(/<!-- -->/g, '');

describe('The bot’s link page', () => {
  it('same email: one click, no Slack sign-in', () => {
    const view = viewForPreview(preview());
    expect(view.kind).toBe('one-click');
    const html = render(view);
    expect(html).toContain('Link my account');
    expect(html).not.toContain('confirm with Slack');
  });

  it('different email: shows both emails and asks to confirm with Slack', () => {
    const view = viewForPreview(preview({ sameEmail: false, slack: { email: 'rahul@gmail.com', name: 'Rahul S' }, realtyvaEmail: 'rahul@abc.com' }));
    expect(view).toMatchObject({ kind: 'different', via: 'token' });
    const html = render(view);
    expect(html).toContain('Your Slack account uses a different email address than your RealtyVA account. Do you want to link this Slack account to your RealtyVA profile?');
    expect(html).toContain('rahul@gmail.com');
    expect(html).toContain('rahul@abc.com');
    expect(html).toContain('Yes, confirm with Slack');
    expect(html).not.toContain('Link my account');
  });

  it('different email on a server without Slack sign-in: says so instead of offering a button that cannot work', () => {
    const html = render(viewForPreview(preview({ sameEmail: false, signIn: false })));
    expect(html).toContain('not set up on this server');
    expect(html).not.toContain('Yes, confirm with Slack');
  });

  it('a Slack account linked to someone else, and one already linked to you', () => {
    expect(render(viewForPreview(preview({ linkedToOther: true })))).toContain('already linked');
    expect(render(viewForPreview(preview({ linked: true })))).toContain('You’re linked');
  });
});

describe('Back from Slack sign-in', () => {
  it('same email links at once, with no question', () => {
    expect(stepAfterSignIn(result({ sameEmail: true, slack: { email: 'sunny@abc.com', name: 'S' }, realtyvaEmail: 'sunny@abc.com' }), null)).toEqual({
      confirm: { differentEmail: false },
    });
  });

  it('different email asks for the explicit yes, showing both emails', () => {
    const step = stepAfterSignIn(result(), null);
    expect(step).toMatchObject({ view: { kind: 'different', via: 'result' } });
    const html = render((step as { view: View }).view);
    expect(html).toContain('Yes, link this Slack account');
    expect(html).toContain('rahul@gmail.com');
    expect(html).toContain('rahul@abc.com');
  });

  it('does not ask twice when the person agreed to exactly this Slack email on the bot’s link page', () => {
    expect(stepAfterSignIn(result(), 'rahul@gmail.com')).toEqual({ confirm: { differentEmail: true } });
    expect(stepAfterSignIn(result(), 'someone@else.com')).toMatchObject({ view: { kind: 'different' } });
  });

  it('asks before replacing the person’s earlier Slack account, even with the same email', () => {
    const step = stepAfterSignIn(result({ sameEmail: true, replaces: { email: 'old@abc.com', name: 'Old' } }), null);
    expect(step).toMatchObject({ view: { kind: 'replace' } });
    expect(render((step as { view: View }).view)).toContain('old@abc.com');
  });

  it('refuses a Slack account linked to someone else', () => {
    expect(stepAfterSignIn(result({ linkedToOther: true }), 'rahul@gmail.com')).toMatchObject({ view: { kind: 'taken' } });
  });

  it.each([
    ['wrong_workspace', 'different Slack workspace'],
    ['canceled', 'Nothing was linked'],
    ['expired', '30 minutes'],
    ['other_account', 'different Slack account'],
    ['anything-else', 'could not confirm'],
  ])('explains the "%s" error and offers to try again', (code, words) => {
    const html = render(viewForSignInError(code));
    expect(html).toContain(words);
    expect(html).toContain('Try again with Slack');
  });
});

describe('describeSlackAccount', () => {
  it('names the account with whatever Slack shared', () => {
    expect(describeSlackAccount({ name: 'Rahul S', email: 'rahul@gmail.com' })).toBe('Rahul S (rahul@gmail.com)');
    expect(describeSlackAccount({ slackName: null, slackEmail: 'r@g.com' })).toBe('r@g.com');
    expect(describeSlackAccount({ name: null, email: null })).toBe('this Slack account');
  });
});
