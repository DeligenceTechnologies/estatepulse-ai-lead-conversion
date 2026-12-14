import { describe, expect, it } from 'vitest';
import { webUrlError } from './webUrl';

describe('webUrlError', () => {
  it('accepts http(s) addresses, with variables anywhere', () => {
    expect(webUrlError('https://your-portal.com/api/leads')).toBeNull();
    expect(webUrlError('http://crm.example.org/hook?x=1')).toBeNull();
    expect(webUrlError('https://portal.com/api/leads/{{leadId}}/qualified')).toBeNull();
    expect(webUrlError('https://{{tenant}}/hook')).toBeNull();
  });

  it('refuses an address without a scheme', () => {
    expect(webUrlError('your-portal.com/api')).toMatch(/must start with https:\/\//);
    expect(webUrlError('ftp://files.com/x')).toMatch(/must start with https:\/\//);
  });

  it('refuses spaces, broken addresses and bare host names', () => {
    expect(webUrlError('https://portal.com/a b')).toMatch(/spaces/);
    expect(webUrlError('https://')).toMatch(/complete/);
    expect(webUrlError('http://localhost:4000/hook')).toMatch(/full domain name/);
  });

  it('is blank-friendly only when not required', () => {
    expect(webUrlError('  ', { label: 'Webhook URL' })).toBe('Webhook URL is required.');
    expect(webUrlError('', { required: false })).toBeNull();
  });
});
