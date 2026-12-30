import { describe, expect, it } from 'vitest';
import { badPlaceholders } from './sequenceSteps';

/** QA M-8: a placeholder we cannot fill in is named and blocks the save, in the Outreach editor too. */
describe('badPlaceholders', () => {
  it('lets the details we fill in through', () => {
    expect(badPlaceholders('Hi {{firstName}}, {{ brokerage }} here')).toEqual([]);
  });
  it('names an unknown {{name}} and a single-brace {Name} as typed, each once', () => {
    expect(badPlaceholders('Hi {{nope}} {{nope}}')).toEqual(['{{nope}}']);
    expect(badPlaceholders('Hi {Foo}, {{brokerage}}')).toEqual(['{Foo}']);
  });
});
