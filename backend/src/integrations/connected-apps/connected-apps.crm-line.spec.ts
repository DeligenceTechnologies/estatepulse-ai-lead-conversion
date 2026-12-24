import { describe, expect, it, vi } from 'vitest';
import { PRIMARY_FIELD_KEYS } from '../primary/primary-fields';
import { ConnectedAppsService } from './connected-apps.service';

const target = { v: 1, keys: [...PRIMARY_FIELD_KEYS], summary: 'x', app: { listId: '1' }, readAt: null };
const row = (over: object = {}) => ({ provider: 'hubspot', status: 'connected', primarySync: true, primaryTarget: target, primaryError: null, ...over });

function setup(rows: object[]) {
  const findMany = vi.fn(async (_: any) => rows);
  const all = [
    { provider: 'hubspot', displayName: 'HubSpot', primary: {} },
    { provider: 'followupboss', displayName: 'Follow Up Boss', primary: {} },
    { provider: 'airtable', displayName: 'Airtable', primary: {} },
    { provider: 'google-sheets', displayName: 'Google Sheets' },
  ];
  const adapters = { all: () => all, get: (p: string) => all.find((a) => a.provider === p) };
  return { service: new ConnectedAppsService({ integrationConnection: { findMany } } as any, adapters as any), findMany };
}

describe('ConnectedAppsService.crmLine: what the assistant is told about the CRM', () => {
  it('asks only for this office, and only for apps that can hold its leads', async () => {
    const s = setup([]);
    expect(await s.service.crmLine('org-1')).toContain('none connected');
    expect(s.findMany.mock.calls[0][0].where).toEqual({ orgId: 'org-1', provider: { in: ['hubspot', 'followupboss', 'airtable'] }, status: { not: 'disconnected' } });
  });

  it.each([
    ['hubspot', 'HubSpot', 'start with "RealtyVA"'],
    ['followupboss', 'Follow Up Boss', 'start with "RealtyVA"'],
    ['airtable', 'Airtable', '"RealtyVA Leads"'],
  ])('%s as the primary app: changes are copied, and where they show', async (provider, name, where) => {
    const line = await setup([row({ provider })]).service.crmLine('o');
    expect(line).toContain(`${name} holds the copy`);
    expect(line).toContain('copied there by themselves');
    expect(line).toContain(where);
    expect(line).not.toContain('Not copied');
  });

  it('names the fields the office chose not to copy', async () => {
    const keys = PRIMARY_FIELD_KEYS.filter((k) => k !== 'bedrooms' && k !== 'status');
    expect(await setup([row({ primaryTarget: { ...target, keys } })]).service.crmLine('o')).toContain("Not copied, by the office's choice: Bedrooms, Lead status.");
  });

  it('never says changes are copied when copying has stopped', async () => {
    for (const over of [{ status: 'reauth_required' }, { status: 'error' }, { primaryError: 'HubSpot refused the write.' }, { primaryTarget: null }]) {
      const line = await setup([row(over)]).service.crmLine('o');
      expect(line).toContain('copying has stopped');
      expect(line).not.toContain('copied there by themselves');
    }
  });

  it('a CRM that only brings leads in is said to be so', async () => {
    const line = await setup([row({ primarySync: false }), row({ provider: 'airtable', primarySync: false })]).service.crmLine('o');
    expect(line).toContain('HubSpot, Airtable: connected to bring leads in only');
    expect(line).toContain('An owner can turn copying on');
  });
});
