import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { IS_PUBLIC_KEY } from '@/auth/auth.constants';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { ContactController } from './contact.controller';
import { ContactService } from './contact.service';
import { CreateContactMessageDto } from './dto/create-contact-message.dto';

const valid = {
  topic: 'demo',
  name: '  Jordan Lee ',
  email: ' Jordan@OaklineRealty.COM ',
  company: ' Oakline Realty ',
  phone: '+1 (512) 555-0142',
  message: ' We get about 200 leads a month. ',
  page: '/contact',
};

async function check(body: Record<string, unknown>) {
  const dto = plainToInstance(CreateContactMessageDto, body);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return { dto, fields: errors.map((e) => e.property) };
}

function setup() {
  const create = vi.fn(async (_q: unknown) => ({ id: 'msg-1' }));
  const prisma = { contactMessage: { create } } as unknown as PrismaService;
  return { service: new ContactService(prisma), create };
}

describe('Contact us form', () => {
  it('accepts a full message and tidies it', async () => {
    const { dto, fields } = await check(valid);
    expect(fields).toEqual([]);
    expect(dto).toMatchObject({
      name: 'Jordan Lee',
      email: 'jordan@oaklinerealty.com',
      company: 'Oakline Realty',
      phone: '+15125550142',
      message: 'We get about 200 leads a month.',
    });
  });

  it('needs a topic, a name, a real email and a message', async () => {
    const { fields } = await check({ topic: 'lunch', name: ' ', email: 'not-an-email', message: '   ' });
    expect(fields.sort()).toEqual(['email', 'message', 'name', 'topic']);
  });

  it('treats blank optional fields as left out, and checks a phone number', async () => {
    const blank = await check({ ...valid, company: '  ', phone: '' });
    expect(blank.fields).toEqual([]);
    expect(blank.dto.company).toBeUndefined();
    expect(blank.dto.phone).toBeUndefined();
    expect((await check({ ...valid, phone: 'call me' })).fields).toEqual(['phone']);
    expect((await check({ ...valid, phone: '(512) 555-0142' })).fields).toEqual(['phone']);
  });

  it('refuses a name with digits, a placeholder email and a throwaway inbox', async () => {
    expect((await check({ ...valid, name: 'Jordan 2' })).fields).toEqual(['name']);
    expect((await check({ ...valid, email: 'abc@xyz.com' })).fields).toEqual(['email']);
    expect((await check({ ...valid, email: 'jordan@mailinator.com' })).fields).toEqual(['email']);
  });

  it('refuses fields the form does not have, and pages that are not paths', async () => {
    expect((await check({ ...valid, organizationId: 'x' })).fields).toEqual(['organizationId']);
    expect((await check({ ...valid, page: 'https://evil.test' })).fields).toEqual(['page']);
  });

  it('saves the message', async () => {
    const { service, create } = setup();
    const { dto } = await check(valid);
    await service.receive(dto);
    expect(create).toHaveBeenCalledWith({
      data: {
        topic: 'demo',
        name: 'Jordan Lee',
        email: 'jordan@oaklinerealty.com',
        company: 'Oakline Realty',
        phone: '+15125550142',
        message: 'We get about 200 leads a month.',
        page: '/contact',
      },
      select: { id: true },
    });
  });

  it('drops a message whose hidden field was filled in, without telling the sender', async () => {
    const { service, create } = setup();
    const { dto, fields } = await check({ ...valid, website: 'http://spam.test' });
    expect(fields).toEqual([]);
    await expect(service.receive(dto)).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it('is open without signing in and answers the same either way', async () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ContactController)).toBe(true);
    const { service } = setup();
    const { dto } = await check({ ...valid, website: 'x' });
    await expect(new ContactController(service).send(dto)).resolves.toEqual({ success: true });
  });
});
