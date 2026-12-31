import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Role, TeamMember } from '../../utils/usersApi';
import { MemberFormModal } from './MemberFormModal';

const noop = (): void => {};
const roles = [{ id: 'r1', name: 'Agent', description: null, isSystem: false, permissions: [] }] as unknown as Role[];
const member = (over: Partial<TeamMember>): TeamMember =>
  ({
    id: 'u1',
    firstName: 'Asha',
    lastName: 'Rao',
    email: 'asha@example.test',
    phone: null,
    timezone: 'America/Chicago',
    maxActiveLeads: 25,
    acceptsLiveTransfers: false,
    serviceAreas: ['78704'],
    extraPermissions: [],
    roles: [{ id: 'r1', name: 'Agent', isSystem: false }],
    ...over,
  }) as unknown as TeamMember;

const form = (m?: TeamMember): string => renderToString(<MemberFormModal orgId="o1" roles={roles} member={m} onClose={noop} onSaved={noop} />);
/** The live-transfer checkbox, as written in the page. */
const transferBox = (html: string): string => html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? '';

describe('the add and edit member form', () => {
  it('asks for a phone only as an option', () => {
    const html = form();
    expect(html).toContain('(optional)');
    expect(html).toContain('Only needed for live transfers.');
    expect(html.match(/<input[^>]*id="member-phone"[^>]*>/)?.[0]).not.toContain('required');
  });

  it('keeps live transfers off, and says why, while there is no phone', () => {
    for (const html of [form(), form(member({})), form(member({ acceptsLiveTransfers: true }))]) {
      expect(transferBox(html)).toContain('disabled=""');
      expect(transferBox(html)).not.toContain('checked=""');
      expect(html).toContain('Add a phone number to turn this on.');
    }
  });

  it('lets a member with a phone take live transfers', () => {
    const html = form(member({ phone: '+15125550100', acceptsLiveTransfers: true }));
    expect(transferBox(html)).not.toContain('disabled=""');
    expect(transferBox(html)).toContain('checked=""');
    expect(html).toContain('Rings their phone when a ready lead is on an AI call');
  });

  it('names the member in the header and lists the areas they cover', () => {
    const html = form(member({ serviceAreas: ['78704', 'austin'] }));
    expect(html).toContain('asha@example.test');
    expect(html).toContain('aria-label="2 areas"');
    expect(html).toContain('Lead capacity: the most leads they hold at once.');
    // Nothing is wrong, and nothing has changed, when the form opens.
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('Unsaved changes');
  });

  it('marks the hours of a member from a calendar as view only', () => {
    expect(form(member({ source: 'calendly' } as Partial<TeamMember>))).toContain('From <!-- -->Calendly<!-- --> · view only');
    expect(form(member({ source: 'web' } as Partial<TeamMember>))).not.toContain('view only');
  });

  it('shows working hours last, folded, with a one-line summary', () => {
    const html = form(member({}));
    expect(html).toContain('aria-controls="member-working-hours"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('America/Chicago');
    // Folded: the editor and its note are not on the page yet.
    expect(html).not.toContain('Copy Mon to all');
    expect(html).not.toContain('view only');
    expect(html.indexOf('Working hours')).toBeGreaterThan(html.indexOf('Extra permissions'));
  });
});
