import { describe, expect, it } from 'vitest';
import { AGENT_FIELD, fallbackDestinationError, firstAgentProblem, type AgentFormValues } from './aiSettingsChecks';

const ok: AgentFormValues = {
  maxCallMins: 30,
  fallbackDestination: '',
  userIdleReplySecs: 10,
  userIdleSecs: 0,
  eotTimeoutMs: 5000,
  dynamicVarsWebhook: '',
  smsEnabled: false,
};

describe('firstAgentProblem', () => {
  it('passes the values a loaded agent has', () => {
    expect(firstAgentProblem(ok)).toBeNull();
  });

  it('names the tab and field of an out-of-range max call length', () => {
    const p = firstAgentProblem({ ...ok, maxCallMins: 150 });
    expect(p).toMatchObject({ tab: 'voice', field: AGENT_FIELD.maxCallMins });
    expect(p?.message).toMatch(/1 to 120/);
  });

  it('treats a cleared number box (0) and fractions as wrong', () => {
    expect(firstAgentProblem({ ...ok, maxCallMins: 0 })?.field).toBe(AGENT_FIELD.maxCallMins);
    expect(firstAgentProblem({ ...ok, userIdleReplySecs: 2.5 })?.field).toBe(AGENT_FIELD.idleReply);
  });

  it('opens Advanced for the fields folded under it', () => {
    expect(firstAgentProblem({ ...ok, userIdleSecs: -1 })).toMatchObject({ field: AGENT_FIELD.idleTimeout, advanced: true });
    expect(firstAgentProblem({ ...ok, eotTimeoutMs: 100 })).toMatchObject({ field: AGENT_FIELD.eotTimeout, advanced: true });
  });

  it('checks the lead details URL only while it is the owner’s', () => {
    expect(firstAgentProblem({ ...ok, dynamicVarsWebhook: 'portal.com/x' })).toMatchObject({ tab: 'data', field: AGENT_FIELD.variablesUrl });
    expect(firstAgentProblem({ ...ok, dynamicVarsWebhook: 'portal.com/x', smsEnabled: true })).toBeNull();
  });

  it('reports a fallback number with no country code', () => {
    expect(firstAgentProblem({ ...ok, fallbackDestination: '5125550147' })?.field).toBe(AGENT_FIELD.fallback);
  });
});

describe('fallbackDestinationError', () => {
  it('takes blank, a SIP address or a full number', () => {
    expect(fallbackDestinationError('')).toBeNull();
    expect(fallbackDestinationError('sip:desk@office.example.com')).toBeNull();
    expect(fallbackDestinationError('+1 512 555 0147')).toBeNull();
    expect(fallbackDestinationError('512 555 0147')).toMatch(/country code/);
  });
});
