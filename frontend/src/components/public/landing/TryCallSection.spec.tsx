import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { demoCallBody } from './DemoCallModal';
import { scenarioBySlug, scenarioIcon } from './demoScenarios';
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
  const list = [
    { slug: 'buyer-qualification', label: 'Buyer Qualification', description: 'd1', example: 'e1', icon: 'house' },
    { slug: 'live-agent-transfer', label: 'Live Agent Transfer', description: 'd2', example: 'e2', icon: 'phone-forwarded' },
  ];

  it('finds a scenario by slug, and picks none until the visitor chooses', () => {
    expect(scenarioBySlug(list, 'live-agent-transfer')?.label).toBe('Live Agent Transfer');
    expect(scenarioBySlug(list, '')).toBeUndefined();
    expect(scenarioBySlug(list, 'gone')).toBeUndefined();
    expect(scenarioBySlug([], 'x')).toBeUndefined();
  });

  it('draws a phone for an icon name it does not know', () => {
    expect(scenarioIcon('made-up')).toBe(scenarioIcon('phone'));
    expect(scenarioIcon('house')).not.toBe(scenarioIcon('phone'));
  });
});

describe('demo call request', () => {
  const form = {
    scenario: 'seller-valuation',
    firstName: '  Ryan ',
    lastName: '',
    country: 'US' as const,
    phone: '5125550142',
    company: ' Oakline Realty ',
    email: '',
    website: '',
  };

  it('sends the picked scenario with the details', () => {
    const body = demoCallBody(form, '+1 512 555 0142', 'token');
    expect(body).toEqual({
      firstName: 'Ryan',
      phone: '+1 512 555 0142',
      company: 'Oakline Realty',
      scenario: 'seller-valuation',
      captchaToken: 'token',
    });
  });

  it('leaves out empty optional fields and a missing captcha', () => {
    expect(demoCallBody({ ...form, company: '', scenario: '' }, '+1 512 555 0142', null)).toEqual({ firstName: 'Ryan', phone: '+1 512 555 0142' });
  });
});
