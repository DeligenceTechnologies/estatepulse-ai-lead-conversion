import { describe, expect, it } from 'vitest';
import { webhookNoticeText } from './MessagingWebhookNotice';

/** QA M-2: the warning names the problem and its cost, and stays away when there is nothing to say. */
describe('webhookNoticeText', () => {
  it('says nothing when replies arrive, or when it could not be checked', () => {
    expect(webhookNoticeText({ state: 'ours', profileName: 'Main', currentHost: '' })).toBeNull();
    expect(webhookNoticeText({ state: 'unknown', profileName: '', currentHost: '' })).toBeNull();
  });
  it('names the profile and the other system when replies go elsewhere', () => {
    const t = webhookNoticeText({ state: 'elsewhere', profileName: 'Main line', currentHost: 'crm.other.test' })!;
    expect(t.title).toContain('another system');
    expect(t.body).toContain('"Main line"');
    expect(t.body).toContain('crm.other.test');
    expect(t.body).toContain('STOP');
  });
  it('says replies are lost when the profile has no address', () => {
    const t = webhookNoticeText({ state: 'none', profileName: '', currentHost: '' })!;
    expect(t.title).toContain('not reaching RealtyVA');
    expect(t.body).toContain('lost');
  });
});
