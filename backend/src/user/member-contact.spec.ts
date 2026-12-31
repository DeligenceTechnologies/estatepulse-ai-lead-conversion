import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertHoursEditable, assertMemberAreas, assertMemberPhone, assertTransferPhone } from './member-contact';

describe('a team member’s contact details', () => {
  it('takes no phone, or one with its country code', () => {
    for (const none of [undefined, null, '', '   ']) expect(() => assertMemberPhone(none)).not.toThrow();
    for (const bad of ['98765 43210', '+12 34', 'abc']) expect(() => assertMemberPhone(bad)).toThrow(BadRequestException);
    expect(() => assertMemberPhone('+91 98765 43210')).not.toThrow();
  });

  it('takes live transfers only with a phone that can be dialed', () => {
    for (const none of [undefined, null, '', '   ', '98765 43210']) {
      expect(() => assertTransferPhone(true, none)).toThrow('Add a phone number to take live transfers');
      expect(() => assertTransferPhone(false, none)).not.toThrow();
      expect(() => assertTransferPhone(undefined, none)).not.toThrow();
    }
    expect(() => assertTransferPhone(true, '+15125550100')).not.toThrow();
  });

  it('lets working hours be changed only for a member made in RealtyVA', () => {
    expect(() => assertHoursEditable('web')).not.toThrow();
    expect(() => assertHoursEditable('calendly')).toThrow('come from Calendly and cannot be changed in RealtyVA');
    expect(() => assertHoursEditable('cal')).toThrow('come from Cal.com and cannot be changed in RealtyVA');
  });

  it('needs at least one area they cover', () => {
    for (const bad of [undefined, null, [], ['', '  '], [' , ']]) {
      expect(() => assertMemberAreas(bad)).toThrow(BadRequestException);
    }
    expect(() => assertMemberAreas(['78704'])).not.toThrow();
  });
});
