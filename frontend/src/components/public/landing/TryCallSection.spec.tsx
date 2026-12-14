import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { demoCallBody } from './DemoCallModal';
import { DEFAULT_SCENARIO, SCENARIOS, scenarioById } from './demoScenarios';
import { TryCallSection } from './TryCallSection';

describe('Experience AI Agent section', () => {
  const html = renderToString(
    <MemoryRouter>
      <TryCallSection />
    </MemoryRouter>,
  );

  it('shows the new heading, the three steps and the button', () => {
    expect(html).toContain('id="try-call"');
    expect(html).toContain('AI Real Estate Assistant');
    for (const step of ['Choose your scenario', 'Enter your details', 'Receive your demo call']) expect(html).toContain(step);
    expect(html).toContain('Experience AI Agent');
  });
});

describe('demo scenarios', () => {
  it('lists the seven scenarios in order, each with its own description', () => {
    expect(SCENARIOS.map((s) => s.label)).toEqual([
      'Buyer Lead Qualification',
      'Seller Lead Qualification',
      'Lead Follow-up & Nurturing',
      'Appointment Scheduling',
      'Live Call Transfer to Agent',
      'Property-Specific Inquiry',
      'Real-Time Actions During Calls',
    ]);
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(7);
    expect(new Set(SCENARIOS.map((s) => s.description)).size).toBe(7);
  });

  it('opens on buyer qualification, the only scenario the demo call runs today', () => {
    expect(DEFAULT_SCENARIO).toBe('buyer-qualification');
    expect(SCENARIOS.filter((s) => s.live).map((s) => s.id)).toEqual(['buyer-qualification']);
    expect(scenarioById('call-transfer').label).toBe('Live Call Transfer to Agent');
  });
});

describe('demo call request', () => {
  const form = {
    scenario: 'seller-qualification' as const,
    firstName: '  Ryan ',
    lastName: '',
    country: 'US' as const,
    phone: '5125550142',
    company: ' Oakline Realty ',
    email: '',
    website: '',
  };

  it('sends only the fields the API accepts: never the scenario', () => {
    // The API refuses unknown fields (forbidNonWhitelisted), so a scenario in the body would fail every call.
    const body = demoCallBody(form, '+1 512 555 0142', 'token');
    expect(body).toEqual({
      firstName: 'Ryan',
      phone: '+1 512 555 0142',
      company: 'Oakline Realty',
      captchaToken: 'token',
    });
    expect(body).not.toHaveProperty('scenario');
  });

  it('leaves out empty optional fields and a missing captcha', () => {
    expect(demoCallBody({ ...form, company: '' }, '+1 512 555 0142', null)).toEqual({ firstName: 'Ryan', phone: '+1 512 555 0142' });
  });
});
