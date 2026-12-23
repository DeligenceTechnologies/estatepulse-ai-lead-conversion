import { describe, expect, test } from 'vitest';
import {
  arrivalPolicy,
  firstImportDone,
  heldRecordKey,
  heldRecords,
  importCapped,
  importFingerprint,
  keptSettings,
  readCallPlan,
  sourceKind,
} from './call-plan';

const later = (value: 'call' | 'review' | 'save') => ({ callPlan: { later: value, chosenAt: '2026-12-22T10:00:00.000Z', chosenBy: 'u1' } });
/** An app's own setup, as its saveSettings returns it. */
const openHouse = { formId: 'f-open', formName: 'Open house', fieldMap: { phone: 'q1', email: 'q2' } };
/** The setup with its first import marked done, as the sync worker stamps it. */
const done = (setup: Record<string, unknown>, held: string[] = []) => ({
  ...setup,
  firstImport: { doneAt: '2026-12-22T10:00:00.000Z', source: 'Tally · Open house', key: importFingerprint(setup), held },
});

describe('which apps are forms', () => {
  test('form apps call new responses; everything else is a list', () => {
    for (const p of ['tally', 'typeform', 'jotform', 'google-forms']) expect(sourceKind(p)).toBe('form');
    for (const p of ['hubspot', 'follow-up-boss', 'airtable', 'google-sheet', 'google-mail']) expect(sourceKind(p)).toBe('list');
  });
});

describe('what happens to a lead a sync creates', () => {
  test('the first import is held for the owner, form or list', () => {
    expect(arrivalPolicy('tally', openHouse)).toBe('hold');
    expect(arrivalPolicy('hubspot', later('call'))).toBe('hold');
  });

  test('after the first import a form response is called at once', () => {
    expect(arrivalPolicy('tally', done(openHouse))).toBe('call');
  });

  test('another form starts its own first import, even one with the same name', () => {
    const sameName = { ...openHouse, formId: 'f-other' };
    const settings = { ...sameName, firstImport: done(openHouse).firstImport };
    expect(firstImportDone(settings)).toBe(false);
    expect(arrivalPolicy('tally', settings)).toBe('hold');
  });

  test('a changed field map starts over: records the old map skipped are not new arrivals', () => {
    const remapped = { ...openHouse, fieldMap: { phone: 'q3', email: 'q2' } };
    expect(arrivalPolicy('tally', { ...remapped, firstImport: done(openHouse).firstImport })).toBe('hold');
  });

  test("RealtyVA's own keys do not change the setup: a checkpoint, the plan or the cap leave the first import done", () => {
    const settings = { ...done(openHouse), importCheckpoint: { historyId: '42' }, leadPush: { target: 'x' }, importCapped: { max: 1 }, ...later('call') };
    expect(firstImportDone(settings)).toBe(true);
  });

  test('the fingerprint ignores key order', () => {
    const reordered = { fieldMap: { email: 'q2', phone: 'q1' }, formName: 'Open house', formId: 'f-open' };
    expect(importFingerprint(reordered)).toBe(importFingerprint(openHouse));
  });

  test('a mark from before fingerprints (no key) reads as not done: held, the safe way', () => {
    expect(firstImportDone({ ...openHouse, firstImport: { doneAt: '2026-12-22T10:00:00.000Z', source: 'Tally · Open house' } })).toBe(false);
  });

  test('a list app calls later contacts only when the owner chose so', () => {
    const contacts = {};
    expect(arrivalPolicy('hubspot', done(contacts))).toBe('hold');
    expect(arrivalPolicy('hubspot', { ...done(contacts), ...later('review') })).toBe('hold');
    expect(arrivalPolicy('hubspot', { ...done(contacts), ...later('call') })).toBe('call');
  });

  test('a list app set to save keeps later contacts in Leads without calling; its first import still waits for the owner', () => {
    expect(arrivalPolicy('hubspot', { ...done({}), ...later('save') })).toBe('save');
    expect(arrivalPolicy('hubspot', later('save'))).toBe('hold');
  });
});

describe('records the first import could not read', () => {
  test('are named in the mark, and only while the setup is the same', () => {
    const key = heldRecordKey('tally:form', 'sub-9');
    expect(heldRecords(done(openHouse, [key])).has(key)).toBe(true);
    const remapped = { ...openHouse, fieldMap: { phone: 'q3' }, firstImport: done(openHouse, [key]).firstImport };
    expect(heldRecords(remapped).size).toBe(0);
  });

  test('their key is plain text that jsonb can store (no NUL)', () => {
    expect(heldRecordKey('airtable:tbl1', 'rec1')).not.toContain('\u0000');
    expect(heldRecordKey('a', 'x'.repeat(300)).length).toBe('a\t'.length + 255);
  });
});

describe('settings', () => {
  test('a bad call plan reads as none', () => {
    expect(readCallPlan({ callPlan: { later: 'sometimes' } })).toBeNull();
    expect(readCallPlan({ callPlan: 'call' })).toBeNull();
    expect(readCallPlan(later('call'))?.later).toBe('call');
  });

  test('the record limit reads only when set', () => {
    expect(importCapped({})).toBeNull();
    expect(importCapped({ importCapped: { max: 20000, at: 'x' } })).toBe(20000);
  });

  test('the plan and the first-import mark survive a save of the app setup; nothing else is carried', () => {
    const previous = { ...done(openHouse), ...later('call'), importCheckpoint: { at: 1 }, importCapped: { max: 5 } };
    expect(keptSettings(previous)).toEqual({ firstImport: previous.firstImport, ...later('call') });
    expect(keptSettings(null)).toEqual({});
  });
});
