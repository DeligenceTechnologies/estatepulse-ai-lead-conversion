import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';
import { StrategyDto } from './dto/telnyx.dto';
import { StrategyStoreService, defaultStrategy, stepOffsets } from './strategy-store.service';

function store(saved: unknown) {
  const prisma = {
    organizationSetting: {
      findUnique: vi.fn(async () => (saved === undefined ? null : { outreachStrategy: saved })),
      upsert: vi.fn(async () => ({})),
    },
  };
  return { service: new StrategyStoreService(prisma as any), prisma };
}

const STEPS = [{ id: 's1', channel: 'sms', after: { value: 0, unit: 'minutes' }, message: 'hi' }];

describe('StrategyStoreService', () => {
  it('saving only the steps keeps the guardrails and name (the DTO carries unset fields as undefined)', async () => {
    const { service, prisma } = store(defaultStrategy());
    const body = plainToInstance(StrategyDto, { steps: STEPS });
    expect(Object.keys(body)).toContain('guardrails');

    await service.saveStrategy('org-1', body as any);
    const saved = (prisma.organizationSetting.upsert.mock.calls[0] as any)[0].update.outreachStrategy;
    expect(saved.steps).toEqual(STEPS);
    expect(saved.name).toBe(defaultStrategy().name);
    expect(saved.guardrails.quietHours).toEqual({ start: '21:00', end: '08:00' });
  });

  it('refuses a text with a placeholder we cannot fill in, names it and the step, and saves nothing (QA M-8)', async () => {
    for (const [message, named] of [['Hi {{nope}}', '{{nope}}'], ['Hi {Foo}, {{brokerage}} here', '{Foo}']] as const) {
      const { service, prisma } = store(defaultStrategy());
      const steps = [STEPS[0], { id: 's2', channel: 'sms', after: { value: 1, unit: 'days' }, message }];
      const error = await service.saveStrategy('org-1', { steps } as any).catch((e) => e);
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(error.message).toContain(`Step 2: ${named} is not a detail we can fill in`);
      expect(prisma.organizationSetting.upsert).not.toHaveBeenCalled();
    }
  });

  it('the default outreach saves as it is: its own placeholders are all ones we fill in', async () => {
    const { service, prisma } = store(defaultStrategy());
    await service.saveStrategy('org-1', { steps: defaultStrategy().steps });
    expect(prisma.organizationSetting.upsert).toHaveBeenCalledOnce();
  });

  it('the default first text is neutral: it does not thank a lead who never reached out (imported or added by hand, QA Q4)', () => {
    const first = defaultStrategy().steps[0].message ?? '';
    expect(first).not.toMatch(/thanks for reaching out/i);
    expect(first).toContain('{{brokerage}}');
  });

  it('refuses quiet hours that are not HH:MM, so a bad value can never mean "never quiet" (FU-01)', async () => {
    for (const quietHours of [{ start: 'x', end: 'y' }, { start: '25:00', end: '08:00' }, { start: '9:00', end: '08:00' }, null, '21:00']) {
      const { service, prisma } = store(defaultStrategy());
      await expect(service.saveStrategy('org-1', { guardrails: { quietHours } })).rejects.toThrow(/HH:MM/);
      expect(prisma.organizationSetting.upsert).not.toHaveBeenCalled();
    }
    const { service, prisma } = store(defaultStrategy());
    await service.saveStrategy('org-1', { guardrails: { quietHours: { start: '20:00', end: '09:30' } } });
    expect((prisma.organizationSetting.upsert.mock.calls[0] as any)[0].update.outreachStrategy.guardrails.quietHours).toEqual({ start: '20:00', end: '09:30' });
  });

  it('refuses contact hours outside 8 AM to 9 PM, and saves nothing (the page allows the same range)', async () => {
    // Stored as quiet hours: contact runs from `end` to `start`.
    const tooWide = [
      { start: '21:00', end: '07:59' }, // starts before 8 AM
      { start: '21:01', end: '08:00' }, // ends after 9 PM
      { start: '23:00', end: '06:00' }, // both
      { start: '08:00', end: '21:00' }, // turned around: contact from 9 PM to 8 AM
      { start: '12:00', end: '12:00' }, // no time at all
    ];
    for (const quietHours of tooWide) {
      const { service, prisma } = store(defaultStrategy());
      await expect(service.saveStrategy('org-1', { guardrails: { quietHours } } as any), JSON.stringify(quietHours)).rejects.toThrow(/8 AM or later.*9 PM or earlier/);
      expect(prisma.organizationSetting.upsert).not.toHaveBeenCalled();
    }
  });

  it('accepts the widest hours allowed and any narrower ones', async () => {
    for (const quietHours of [{ start: '21:00', end: '08:00' }, { start: '17:30', end: '09:00' }, { start: '20:59', end: '08:01' }]) {
      const { service } = store(defaultStrategy());
      await expect(service.saveStrategy('org-1', { guardrails: { quietHours } } as any)).resolves.toBeTruthy();
    }
  });

  it('a save that does not touch the hours goes through even when hours saved earlier are too wide (saved data is left alone)', async () => {
    const { service } = store({ ...defaultStrategy(), guardrails: { ...defaultStrategy().guardrails, quietHours: { start: '23:00', end: '06:00' } } });
    const saved = await service.saveStrategy('org-1', { guardrails: { skipDays: [0] } } as any);
    expect(saved.guardrails.quietHours).toEqual({ start: '23:00', end: '06:00' });
    expect(saved.guardrails.skipDays).toEqual([0]);
  });

  it('the old safety limit is gone: one stored before, or sent by an older page, is dropped and never stored again', async () => {
    const { service, prisma } = store({ ...defaultStrategy(), guardrails: { ...defaultStrategy().guardrails, maxVoiceAttempts: 3 } });
    for (const maxVoiceAttempts of [0, 5, '3']) {
      const saved = await service.saveStrategy('org-1', { guardrails: { maxVoiceAttempts, skipDays: [6] } } as any);
      expect(saved.guardrails).not.toHaveProperty('maxVoiceAttempts');
      expect(saved.guardrails.skipDays).toEqual([6]);
    }
    expect((prisma.organizationSetting.upsert.mock.calls[0] as any)[0].update.outreachStrategy.guardrails).not.toHaveProperty('maxVoiceAttempts');
  });

  it('fills in what a saved strategy lost, without overriding what it has', async () => {
    const lost = await store({ steps: STEPS }).service.getStrategy('org-1');
    expect(lost.steps).toEqual(STEPS);
    expect(lost.guardrails.quietHours).toEqual({ start: '21:00', end: '08:00' });

    const off = await store({ steps: STEPS, guardrails: { respectQuietHours: false } }).service.getStrategy('org-1');
    expect(off.guardrails.respectQuietHours).toBe(false);
  });

  it('the first step always runs: a condition stored on it before saving dropped those is not read back', async () => {
    const steps = [
      { ...STEPS[0], onlyIf: { noReply: true } },
      { id: 's2', channel: 'sms', after: { value: 5, unit: 'minutes' }, message: 'still there?', onlyIf: { noReply: true } },
    ];
    const read = (await store({ ...defaultStrategy(), steps }).service.getStrategy('org-1')).steps;
    expect(read[0]).toEqual(STEPS[0]);
    expect(read[1].onlyIf).toEqual({ noReply: true });
  });

  it('keeps a strategy whose steps were all removed', async () => {
    expect((await store({ steps: [] }).service.getStrategy('org-1')).steps).toEqual([]);
  });
});

describe('stepOffsets', () => {
  it('adds each wait to the ones before it', () => {
    expect(stepOffsets(defaultStrategy().steps)).toEqual([0, 60_000, 6 * 60_000]);
    expect(
      stepOffsets([
        { id: 'a', channel: 'sms', after: { value: 2, unit: 'hours' } },
        { id: 'b', channel: 'voice', after: { value: 30, unit: 'seconds' } },
        { id: 'c', channel: 'sms', after: { value: 1, unit: 'days' } },
      ]),
    ).toEqual([7_200_000, 7_230_000, 93_630_000]);
  });

  it('keeps a step\'s options only where they mean something', async () => {
    const { service, prisma } = store(defaultStrategy());
    await service.saveStrategy('org-1', {
      steps: [
        { id: 'a', channel: 'sms', after: { value: 0, unit: 'minutes' }, message: 'hi', voicemail: 'leave', context: 'x', onlyIf: { lastCallMissed: false, noReply: true } },
        { id: 'b', channel: 'voice', after: { value: 5, unit: 'minutes' }, voicemail: 'default', context: '  ' },
        { id: 'c', channel: 'voice', after: { value: 1, unit: 'days' }, voicemail: 'skip', context: ' Second try ', onlyIf: { lastCallMissed: true } },
      ],
    } as any);
    const saved = (prisma.organizationSetting.upsert.mock.calls[0] as any)[0].update.outreachStrategy;
    expect(saved.steps).toEqual([
      { id: 'a', channel: 'sms', after: { value: 0, unit: 'minutes' }, message: 'hi' },
      { id: 'b', channel: 'voice', after: { value: 5, unit: 'minutes' } },
      { id: 'c', channel: 'voice', after: { value: 1, unit: 'days' }, voicemail: 'skip', context: 'Second try', onlyIf: { lastCallMissed: true } },
    ]);
  });

  it('keeps only the condition about the step before: none on the first, a reply after a text, an answer after a call', async () => {
    const { service, prisma } = store(defaultStrategy());
    const both = { lastCallMissed: true, noReply: true };
    await service.saveStrategy('org-1', {
      steps: [
        { id: 'a', channel: 'sms', after: { value: 0, unit: 'minutes' }, message: 'hi', onlyIf: both },
        { id: 'b', channel: 'voice', after: { value: 5, unit: 'minutes' }, onlyIf: both },
        { id: 'c', channel: 'sms', after: { value: 2, unit: 'minutes' }, message: 'tried you', onlyIf: both },
        { id: 'd', channel: 'sms', after: { value: 1, unit: 'days' }, message: 'still there?', onlyIf: { lastCallMissed: true } },
      ],
    } as any);
    const saved = (prisma.organizationSetting.upsert.mock.calls[0] as any)[0].update.outreachStrategy;
    expect(saved.steps.map((st: any) => st.onlyIf)).toEqual([undefined, { noReply: true }, { lastCallMissed: true }, undefined]);
  });

  it('checks the contact limits and skip days it is given, and keeps the other guardrails', async () => {
    const { service, prisma } = store(defaultStrategy());
    await service.saveStrategy('org-1', { guardrails: { limits: { callsPerDay: 99, smsPerDay: 4, minGapMinutes: 15 }, skipDays: [0, 0, 8] } } as any);
    const saved = (prisma.organizationSetting.upsert.mock.calls[0] as any)[0].update.outreachStrategy;
    expect(saved.guardrails.limits).toEqual({ callsPerDay: 2, smsPerDay: 4, redialGapMinutes: 30, chatQuietMinutes: 30 });
    expect(saved.guardrails.skipDays).toEqual([0]);
    expect(saved.guardrails.quietHours).toEqual({ start: '21:00', end: '08:00' });
  });

  it('rejects a voicemail choice it does not know', async () => {
    const { validate } = await import('class-validator');
    const body = plainToInstance(StrategyDto, { steps: [{ id: 's1', channel: 'voice', after: { value: 0, unit: 'minutes' }, voicemail: 'shout' }] });
    const errors = await validate(body);
    expect(JSON.stringify(errors)).toContain('voicemail');
  });

  it('a new organization gets the daily limits and a tried-calling text that needs a missed call', () => {
    const d = defaultStrategy();
    expect(d.guardrails.limits).toEqual({ callsPerDay: 2, smsPerDay: 3, redialGapMinutes: 30, chatQuietMinutes: 30 });
    expect(d.steps.find((st) => st.id === 's3')?.onlyIf).toEqual({ lastCallMissed: true });
  });
});
