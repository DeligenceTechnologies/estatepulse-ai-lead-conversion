import { describe, expect, it } from 'vitest';
import { cleanTool, timeoutError, toolProblem, transferTargetError } from './toolChecks';
import type { AssistantTool } from '../../utils/assistantApi';

const webhook = (patch: Partial<NonNullable<AssistantTool['webhook']>> = {}): AssistantTool => ({
  type: 'webhook',
  webhook: {
    name: 'report_qualification',
    description: 'Record how qualified the buyer is.',
    url: 'https://portal.com/api/leads/{{leadId}}/qualified',
    method: 'POST',
    timeout_ms: 5000,
    ...patch,
  },
});

const transfer = (targets: Array<{ name: string; to: string }>): AssistantTool => ({
  type: 'transfer',
  transfer: { targets },
});

describe('timeoutError', () => {
  it('takes whole milliseconds in range', () => {
    expect(timeoutError('5000')).toBeNull();
    expect(timeoutError('500')).toBeNull();
    expect(timeoutError('30000')).toBeNull();
  });

  it('refuses a blank box instead of saving 0', () => {
    expect(timeoutError('')).toMatch(/Enter a timeout/);
    expect(timeoutError('  ')).toMatch(/Enter a timeout/);
  });

  it('refuses negative, fractional and out-of-range values', () => {
    expect(timeoutError('-5')).toMatch(/whole number/);
    expect(timeoutError('2.5')).toMatch(/whole number/);
    expect(timeoutError('0')).toMatch(/500 to 30,000/);
    expect(timeoutError('60000')).toMatch(/500 to 30,000/);
  });
});

describe('transferTargetError', () => {
  it('takes a full number, a SIP address or a variable', () => {
    expect(transferTargetError('+1 416 555 0123')).toBeNull();
    expect(transferTargetError('sip:desk@office.example.com')).toBeNull();
    expect(transferTargetError('{{agent_phone}}')).toBeNull();
  });

  it('refuses a number with no country code', () => {
    expect(transferTargetError('416 555 0123')).toMatch(/country code/);
    expect(transferTargetError('')).toMatch(/required/);
  });
});

describe('toolProblem', () => {
  it('passes a complete webhook tool', () => {
    expect(toolProblem(webhook(), '5000')).toBeNull();
  });

  it('refuses a URL without a scheme', () => {
    expect(toolProblem(webhook({ url: 'portal.com/api/hook' }), '5000')).toMatch(/https:\/\//);
  });

  it('checks the timeout as typed', () => {
    expect(toolProblem(webhook(), '')).toMatch(/Enter a timeout/);
    expect(toolProblem(webhook(), '-100')).toMatch(/whole number/);
  });

  it('names the destination whose number is wrong', () => {
    expect(toolProblem(transfer([{ name: 'Front desk', to: '4165550123' }]))).toMatch(/^Front desk: .*country code/);
  });

  it('ignores blank destination rows but needs one real one', () => {
    expect(toolProblem(transfer([{ name: '', to: '' }]))).toMatch(/at least one number/);
    expect(toolProblem(transfer([{ name: 'Desk', to: '+1 416 555 0123' }, { name: '', to: '' }]))).toBeNull();
  });
});

describe('cleanTool', () => {
  it('writes transfer numbers in full and drops blank rows', () => {
    const t = cleanTool(transfer([{ name: ' Desk ', to: '+1 (416) 555-0123' }, { name: '', to: ' ' }]));
    expect(t.transfer?.targets).toEqual([{ name: 'Desk', to: '+14165550123' }]);
  });

  it('keeps SIP and variable destinations as typed', () => {
    const t = cleanTool(transfer([{ name: 'SIP', to: ' sip:desk@office.example.com ' }]));
    expect(t.transfer?.targets[0].to).toBe('sip:desk@office.example.com');
  });

  it('trims the webhook URL and name', () => {
    const t = cleanTool(webhook({ url: '  https://portal.com/x ', name: ' hook ' }));
    expect(t.webhook?.url).toBe('https://portal.com/x');
    expect(t.webhook?.name).toBe('hook');
  });
});
