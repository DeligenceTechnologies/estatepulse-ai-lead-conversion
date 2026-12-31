import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeactivationNotice, ReactivationNotice, deactivationLines, type DeactivationCheck } from './MemberStatusDialog';

const none = { leads: 0, openLeads: 0, takenOverChats: 0, upcomingMeetings: 0, calendar: null };
// React marks the joins between text and values with <!-- -->; they are not on the page.
const html = (node: React.ReactElement): string => renderToString(node).replaceAll('<!-- -->', '');

describe('deactivationLines', () => {
  it('says nothing for a member with nothing waiting', () => {
    expect(deactivationLines(none)).toEqual([]);
    // Closed leads need nobody: only open ones are mentioned.
    expect(deactivationLines({ ...none, leads: 8 })).toEqual([]);
  });

  it('says the open leads stay theirs and where to reassign them', () => {
    expect(deactivationLines({ ...none, leads: 9, openLeads: 5 })).toEqual(['5 open leads stay assigned to them, with nobody working them. Reassign them in Leads.']);
    expect(deactivationLines({ ...none, leads: 1, openLeads: 1 })).toEqual(['1 open lead stays assigned to them, with nobody working it. Reassign it in Leads.']);
  });

  it('says where their chats and meetings go', () => {
    expect(deactivationLines({ ...none, takenOverChats: 1, upcomingMeetings: 2 })).toEqual([
      '1 text chat they took over goes back to the AI, which answers that lead again. Automated calls and follow-ups stay off.',
      '2 upcoming meetings are still booked with them.',
    ]);
  });

  it('warns that the connected calendar can still book them, by its name', () => {
    const [line] = deactivationLines({ ...none, calendar: 'Calendly' });
    expect(line).toContain('They are still on your Calendly, which can keep booking meetings with them.');
    expect(line).toContain('Remove them from your booking page in Calendly');
    expect(line).toContain('A lead booked with them is not assigned to them.');
    expect(deactivationLines({ ...none, calendar: 'Cal.com' })[0]).toContain('still on your Cal.com');
  });
});

describe('DeactivationNotice', () => {
  const notice = (check: DeactivationCheck): string => html(<DeactivationNotice name="Asha Rao" check={check} />);

  it('always says what deactivating does, and that nothing of theirs is lost', () => {
    for (const check of [{ state: 'loading' }, { state: 'unknown' }, { state: 'known', impact: none }] as DeactivationCheck[]) {
      expect(notice(check)).toContain('can&#x27;t sign in until you reactivate them');
      expect(notice(check)).toContain('no new leads and no live transfers');
      expect(notice(check)).toContain('Their leads, notes and history stay in their name.');
    }
  });

  it('while checking: warns of nothing yet', () => {
    expect(notice({ state: 'loading' })).toContain('Checking their leads, chats and meetings');
    expect(notice({ state: 'loading' })).not.toContain('This still needs someone');
  });

  it('with work waiting: lists it', () => {
    const out = notice({ state: 'known', impact: { leads: 9, openLeads: 5, takenOverChats: 1, upcomingMeetings: 2, calendar: 'Calendly' } });
    expect(out).toContain('This still needs someone');
    expect(out).toContain('5 open leads stay assigned to them');
    expect(out).toContain('still on your Calendly');
  });

  it('with nothing waiting: says so, with no warning', () => {
    const out = notice({ state: 'known', impact: none });
    expect(out).toContain('nothing is left waiting');
    expect(out).not.toContain('This still needs someone');
  });

  it('refused: says why as an alert, and nothing about what deactivating does', () => {
    const out = notice({ state: 'refused', reason: 'An organization must keep at least one active owner' });
    expect(out).toContain('role="alert"');
    expect(out).toContain('Asha Rao can&#x27;t be deactivated.');
    expect(out).toContain('An organization must keep at least one active owner');
    expect(out).not.toContain('signed out');
  });

  it('check failed: still warns in general', () => {
    expect(notice({ state: 'unknown' })).toContain('We couldn&#x27;t check what Asha Rao is working on.');
  });
});

describe('ReactivationNotice', () => {
  it('says what reactivating does', () => {
    const out = html(<ReactivationNotice name="Asha Rao" suspendedByStaff={false} />);
    expect(out).toContain('They can sign in again with the same email and password');
    expect(out).toContain('count toward your plan');
    expect(out).not.toContain('role="alert"');
  });

  it('a member RealtyVA suspended: says the office cannot do it', () => {
    const out = html(<ReactivationNotice name="Asha Rao" suspendedByStaff />);
    expect(out).toContain('role="alert"');
    expect(out).toContain('Asha Rao can&#x27;t be reactivated here.');
    expect(out).toContain('Contact RealtyVA support');
  });
});
