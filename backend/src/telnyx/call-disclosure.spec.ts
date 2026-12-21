import { describe, expect, it } from 'vitest';
import { disclosedScript, missingIdentity, spokenNumber } from './call-disclosure';

const OFF = { optOutNotice: false, numberNotice: false };

describe('what an AI call must say for itself', () => {
  it('passes a script that says it is an AI for the business in its first two sentences', () => {
    expect(missingIdentity('Hi Ana, this is the AI assistant for Oakline Realty. Got a minute?', 'Oakline Realty')).toEqual({ ai: false, business: false });
    expect(missingIdentity('Hello Ana! I am a virtual assistant with Oakline Realty.', 'Oakline Realty')).toEqual({ ai: false, business: false });
  });

  it('a name or the word AI only at the end does not count: it must come at the start', () => {
    const late = 'Hi Ana. Got a minute? We have new listings. This is an AI for Oakline Realty.';
    expect(missingIdentity(late, 'Oakline Realty')).toEqual({ ai: true, business: true });
  });

  it('does not take a name like Aidan, or a word like said, for the word AI', () => {
    expect(missingIdentity("Hi, it's Aidan from Oakline Realty, as I said.", 'Oakline Realty').ai).toBe(true);
  });

  it('matches the business name whatever its case or punctuation, never part of another word', () => {
    expect(missingIdentity('Hi, the AI assistant from OAKLINE-REALTY here.', 'Oakline Realty').business).toBe(false);
    expect(missingIdentity('Hi, the AI assistant from Oaklinerealty here.', 'Oakline Realty').business).toBe(true);
  });

  it('with no business name on file, only the AI part is checked', () => {
    expect(missingIdentity('Hi, this is an AI assistant.', '')).toEqual({ ai: false, business: false });
    expect(disclosedScript('Hi there!', { brokerage: '' }, OFF, 'live')).toEqual({ text: 'This is an AI assistant calling. Hi there!', added: ['ai_identity'] });
  });

  it('a number notice needs a number to say; without one it is left out, not said empty', () => {
    const r = disclosedScript('Hi, the AI for Oakline Realty.', { brokerage: 'Oakline Realty', fromNumber: null }, { optOutNotice: false, numberNotice: true }, 'live');
    expect(r).toEqual({ text: 'Hi, the AI for Oakline Realty.', added: [] });
  });

  it('a one-sentence question keeps the notices after it, so nothing is cut out of it', () => {
    const r = disclosedScript('Hi, the AI for Oakline Realty here, got a minute?', { brokerage: 'Oakline Realty' }, { optOutNotice: true, numberNotice: false }, 'live');
    expect(r.text).toBe("Hi, the AI for Oakline Realty here, got a minute? If you'd rather we didn't call, just say so and we'll stop.");
  });

  it('reads a North American number in groups', () => {
    expect(spokenNumber('+14165550188')).toBe('416-555-0188');
    expect(spokenNumber('+447700900123')).toBe('+447700900123');
  });
});
