import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RemovalNotice, removalLines, type RemovalCheck } from './DeleteMemberDialog';

const none = { leads: 0, openLeads: 0, takenOverChats: 0, upcomingMeetings: 0 };

describe('removalLines', () => {
  it('says nothing for a member who holds nothing', () => {
    expect(removalLines(none)).toEqual([]);
  });

  it('counts the leads, and says which are open', () => {
    expect(removalLines({ ...none, leads: 12, openLeads: 5 })).toEqual(['12 leads will be unassigned (5 open).']);
    expect(removalLines({ ...none, leads: 1, openLeads: 1 })).toEqual(['1 open lead will be unassigned.']);
    expect(removalLines({ ...none, leads: 3, openLeads: 3 })).toEqual(['3 open leads will be unassigned.']);
    expect(removalLines({ ...none, leads: 3, openLeads: 0 })).toEqual(['3 closed leads will be unassigned.']);
  });

  it('says where taken-over chats and upcoming meetings go', () => {
    expect(removalLines({ ...none, takenOverChats: 2, upcomingMeetings: 1 })).toEqual(['2 chats they took over go back to the AI.', '1 upcoming meeting will have no host here.']);
    expect(removalLines({ ...none, takenOverChats: 1 })).toEqual(['1 chat they took over goes back to the AI.']);
  });
});

describe('RemovalNotice', () => {
  // React marks the joins between text and values with <!-- -->; they are not on the page.
  const notice = (check: RemovalCheck): string => renderToString(<RemovalNotice name="Asha Rao" check={check} />).replaceAll('<!-- -->', '');

  it('while checking: says it is checking, and warns of nothing yet', () => {
    const html = notice({ state: 'loading' });
    expect(html).toContain('Checking their leads');
    expect(html).toContain('Their account is deleted for good.');
    expect(html).not.toContain('will be unassigned');
  });

  it('with work: lists it and points at reassigning first', () => {
    const html = notice({ state: 'known', impact: { leads: 12, openLeads: 5, takenOverChats: 2, upcomingMeetings: 1 } });
    expect(html).toContain('12 leads will be unassigned (5 open).');
    expect(html).toContain('2 chats they took over go back to the AI.');
    expect(html).toContain('1 upcoming meeting will have no host here.');
    expect(html).toContain('Reassign them in Leads first');
  });

  it('with only a chat or a meeting: no advice about reassigning leads', () => {
    const html = notice({ state: 'known', impact: { ...none, upcomingMeetings: 3 } });
    expect(html).toContain('3 upcoming meetings will have no host here.');
    expect(html).not.toContain('Reassign them in Leads first');
  });

  it('with nothing: says nothing is left unassigned, and shows no warning', () => {
    const html = notice({ state: 'known', impact: none });
    expect(html).toContain('No leads, chats or meetings are affected.');
    expect(html).not.toContain('will be unassigned');
  });

  it('refused: says why, as an alert, and does not talk about deleting', () => {
    const html = notice({ state: 'refused', reason: 'An organization must keep at least one active owner' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Asha Rao can&#x27;t be deleted.');
    expect(html).toContain('An organization must keep at least one active owner');
    expect(html).not.toContain('deleted for good');
  });

  it('check failed: still warns in general', () => {
    const html = notice({ state: 'unknown' });
    expect(html).toContain('We couldn&#x27;t check their leads.');
  });
});
