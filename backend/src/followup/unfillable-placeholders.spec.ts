import { describe, expect, it } from 'vitest';
import { unfillablePlaceholders, unfillableSkipReason } from './journey';

/** QA M-8 at send time: texts saved before the save check must not reach a lead with a raw placeholder. */
describe('unfillablePlaceholders', () => {
  const given = { firstName: 'Ana', brokerage: 'Maple Realty', agentName: 'Sam' };
  it('finds a single-brace placeholder, which would go out exactly as typed', () => {
    expect(unfillablePlaceholders('Hi {Foo}, still looking?', given)).toEqual(['{Foo}']);
    expect(unfillablePlaceholders('Hi {First name}', given)).toEqual(['{First name}']);
  });
  it('finds a {{name}} that is neither known nor given a value', () => {
    expect(unfillablePlaceholders('Hi {{nope}} and {{first_name}}', given)).toEqual(['{{nope}}', '{{first_name}}']);
  });
  it('lets a known detail through even when this lead has no value for it: it is dropped as before', () => {
    expect(unfillablePlaceholders('Hi {{firstName}}, budget {{budget}}', given)).toEqual([]);
  });
  it('lets through a name the sender does have a value for, so texts that worked keep working', () => {
    expect(unfillablePlaceholders('Hi, this is {{agentName}}', given)).toEqual([]);
  });
  it('a plain text has nothing to find', () => {
    expect(unfillablePlaceholders('Hi there. Reply STOP to opt out.', given)).toEqual([]);
  });
  it('names the placeholder in the reason the lead history shows', () => {
    expect(unfillableSkipReason(['{Foo}'])).toContain('{Foo}');
  });
});
