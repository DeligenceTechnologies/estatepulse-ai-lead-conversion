import { describe, expect, it } from 'vitest';
import { appToolOwner, removeToolQuestion } from './appTools';
import type { AssistantTool } from './assistantApi';

const webhook = (name: string, url: string, shared = true): AssistantTool => ({ type: 'webhook', shared, webhook: { name, description: '', url, method: 'POST' } });

describe('telling the app’s own tools from the ones an office added', () => {
  it('knows the callback, text-back, outcome and meeting tools by name', () => {
    for (const name of ['schedule_callback', 'schedule_text', 'record_outcome', 'get_meeting']) {
      expect(appToolOwner(webhook(name, `https://api.example.com/tools/telnyx/outcome/${name}`))).toBe('callbacks');
    }
  });

  it('knows the live-transfer and booking tools', () => {
    expect(appToolOwner(webhook('transfer_to_agent', 'https://api.example.com/tools/telnyx/outcome/transfer'))).toBe('transfer');
    expect(appToolOwner(webhook('check_availability', 'https://api.example.com/tools/telnyx/booking/availability'))).toBe('booking');
    expect(appToolOwner(webhook('book_appointment', 'https://api.example.com/tools/telnyx/booking/book'))).toBe('booking');
  });

  it('knows one by its address too, on a host the app used before (an old tunnel)', () => {
    expect(appToolOwner(webhook('renamed_in_telnyx', 'https://old-tunnel.example.dev/tools/telnyx/outcome/record'))).toBe('callbacks');
  });

  it('knows the knowledge base tool and the hang-up tool', () => {
    expect(appToolOwner({ type: 'retrieval', retrieval: { bucket_ids: ['b1'] } })).toBe('knowledge');
    expect(appToolOwner({ type: 'hangup', hangup: { description: 'End the call.' } })).toBe('hangup');
  });

  it('leaves an office’s own tools alone, shared or not: they keep their delete button', () => {
    expect(appToolOwner(webhook('report_qualification', 'https://crm.example.com/api/leads/qualified', false))).toBeNull();
    expect(appToolOwner(webhook('lookup_listing', 'https://crm.example.com/tools/lookup'))).toBeNull();
    expect(appToolOwner({ type: 'transfer', transfer: { targets: [{ name: 'Front desk', to: '+14155550123' }] } })).toBeNull();
    expect(appToolOwner({ type: 'send_dtmf' })).toBeNull();
  });

  it('asks before an office’s own tool is removed, naming it', () => {
    expect(removeToolQuestion('Webhook: lookup_listing')).toBe('Remove "Webhook: lookup_listing"? The AI can no longer use it.');
  });
});
