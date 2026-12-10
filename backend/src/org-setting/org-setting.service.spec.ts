import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { UpdateOrgSettingDto } from './dto/update-org-setting.dto';
import { OrgSettingService } from './org-setting.service';

function setup() {
  const prisma = {
    organizationSetting: {
      findUnique: vi.fn(async () => ({ maxConcurrentCalls: 5 })),
      upsert: vi.fn(async ({ update }: any) => ({ id: 's-1', ...update })),
    },
  };
  return { service: new OrgSettingService(prisma as any), prisma };
}

const errorsFor = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateOrgSettingDto, body))).flatMap((e) => Object.values(e.constraints ?? {}));

describe('OrgSettingService: the countries the AI contacts', () => {
  it('saves known countries upper-cased, each once', async () => {
    const s = setup();
    await s.service.update('org-1', { contactCountries: ['us', 'CA', 'in', 'US'] });
    expect(s.prisma.organizationSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { contactCountries: ['US', 'CA', 'IN'] } }));
  });

  it('refuses a code that is not a country, and saves nothing', async () => {
    const s = setup();
    await expect(s.service.update('org-1', { contactCountries: ['US', 'ZZ'] })).rejects.toThrow('Not a country the AI can contact: ZZ.');
    expect(s.prisma.organizationSetting.upsert).not.toHaveBeenCalled();
  });

  it('leaves the list alone when it is not sent', async () => {
    const s = setup();
    await s.service.update('org-1', { dailySummaryEnabled: false });
    expect(s.prisma.organizationSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { dailySummaryEnabled: false } }));
  });

  it('needs at least one country, and two-letter codes', async () => {
    expect(await errorsFor({ contactCountries: [] })).toContain('Pick at least one country the AI may contact.');
    expect(await errorsFor({ contactCountries: ['USA'] })).toContain('Countries are two-letter codes, like US or CA.');
    expect(await errorsFor({ contactCountries: 'US' })).not.toEqual([]);
    expect(await errorsFor({ contactCountries: ['US', 'IN'] })).toEqual([]);
  });
});
