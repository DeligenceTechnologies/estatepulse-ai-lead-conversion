import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { checkContactForm, ContactSection, type ContactFormValues } from './ContactSection';

const filled: ContactFormValues = {
  topic: 'demo',
  name: 'Jordan Lee',
  email: 'jordan@oaklinerealty.com',
  company: '',
  phone: '',
  message: 'We get about 200 leads a month.',
  website: '',
};

describe('Contact us form', () => {
  const html = renderToString(
    <MemoryRouter>
      <ContactSection />
    </MemoryRouter>,
  );

  it('is the #contact section, with the demo button and the form side by side', () => {
    expect(html).toContain('id="contact"');
    expect(html).toContain('Book a demo');
    expect(html).toContain('Send message');
    expect(html).toContain('sales@deligence.com');
  });

  it('labels every field it shows', () => {
    for (const name of ['topic', 'name', 'email', 'company', 'phone', 'message']) {
      const tag = html.match(new RegExp(`<(?:input|select|textarea)[^>]*name="${name}"[^>]*>`))?.[0] ?? '';
      const id = tag.match(/id="([^"]+)"/)?.[1];
      expect(id, name).toBeTruthy();
      expect(html).toContain(`for="${id}"`);
    }
  });

  it('keeps the bot trap away from people: hidden from screen readers and out of the tab order', () => {
    expect(html).toMatch(/class="lp-cf-trap" aria-hidden="true"/);
    const trap = html.match(/<input[^>]*name="website"[^>]*>/)?.[0] ?? '';
    expect(trap).toContain('tabindex="-1"');
  });

  it('accepts a filled-in form, with company and phone left blank', () => {
    expect(checkContactForm(filled)).toEqual({});
  });

  it('asks for a topic, a name, a real email and a message', () => {
    const errors = checkContactForm({ ...filled, topic: '', name: ' ', email: 'jordan@', message: '  ' });
    expect(Object.keys(errors).sort()).toEqual(['email', 'message', 'name', 'topic']);
  });

  it('checks a phone number only when one is given, and wants its country code', () => {
    expect(checkContactForm({ ...filled, phone: '+1 (512) 555-0142' })).toEqual({});
    expect(checkContactForm({ ...filled, phone: '(512) 555-0142' }).phone).toMatch(/country code/);
    expect(checkContactForm({ ...filled, phone: 'after 6pm' })).toHaveProperty('phone');
  });

  it('refuses a name with digits, a placeholder domain and a throwaway inbox', () => {
    expect(checkContactForm({ ...filled, name: 'Jordan 2' }).name).toBe('Name cannot contain numbers.');
    expect(checkContactForm({ ...filled, email: 'abc@xyz.com' }).email).toMatch(/placeholder domain/);
    expect(checkContactForm({ ...filled, email: 'jordan@mailinator.com' }).email).toMatch(/Temporary email/);
  });
});
