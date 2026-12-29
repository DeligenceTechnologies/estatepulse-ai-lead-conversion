import { describe, expect, test } from 'vitest';
import { NO_PHONE_REASON, PHONE_NO_CODE_REASON, PHONE_UNPARSED_REASON, PHONE_UNREADABLE_REASON, liveReviewReasons } from './review-reasons';

const DNC = 'This contact previously opted out — imported as do-not-contact';

const lead = (over: Partial<Parameters<typeof liveReviewReasons>[0]> = {}) => ({
  firstName: null,
  lastName: null,
  phone: '9024848980',
  phoneValid: false,
  reviewReasons: [PHONE_UNPARSED_REASON],
  ...over,
});

describe('warnings a lead has outgrown', () => {
  test('the phone warning goes once the number can be dialled', () => {
    expect(liveReviewReasons(lead({ phone: '+919024848980', phoneValid: true }))).toEqual([]);
  });

  test('and once the number is gone altogether', () => {
    expect(liveReviewReasons(lead({ phone: null }))).toEqual([]);
  });

  test('but stays while the number still cannot be dialled', () => {
    expect(liveReviewReasons(lead())).toEqual([PHONE_NO_CODE_REASON]);
  });

  test('three checks complaining about one number become one short line', () => {
    const reasons = [
      'Phone: "9024848980" has no country code, so we cannot tell which country it is from — add one, e.g. +91 98765 43210',
      PHONE_UNPARSED_REASON,
    ];
    expect(liveReviewReasons(lead({ reviewReasons: [DNC, ...reasons] }))).toEqual([DNC, PHONE_NO_CODE_REASON]);
  });

  test('a number with a code that still cannot be read says so instead', () => {
    const reasons = ['Phone: "+91 00000 00000" is not a phone number we can read', PHONE_UNPARSED_REASON];
    expect(liveReviewReasons(lead({ phone: '+91 00000 00000', reviewReasons: reasons }))).toEqual([PHONE_UNREADABLE_REASON]);
  });

  test('the no-name warning goes once a name arrives', () => {
    const reasons = ['No name in HubSpot — check who this is before contacting them'];
    expect(liveReviewReasons(lead({ firstName: 'Manish', reviewReasons: reasons }))).toEqual([]);
    expect(liveReviewReasons(lead({ reviewReasons: reasons }))).toEqual(reasons);
  });

  test('a do-not-contact note is never dropped, and neither is anything unrecognised', () => {
    const reasons = [DNC, 'Imported from HubSpot — awaiting owner approval'];
    expect(liveReviewReasons(lead({ phoneValid: true, reviewReasons: reasons }))).toEqual(reasons);
  });

  test('"no phone" goes once a number that can be dialed is added', () => {
    expect(liveReviewReasons(lead({ phone: '+19024848980', phoneValid: true, reviewReasons: [NO_PHONE_REASON] }))).toEqual([]);
  });

  test('"no phone" stays while there is still none', () => {
    expect(liveReviewReasons(lead({ phone: null, reviewReasons: [NO_PHONE_REASON] }))).toEqual([NO_PHONE_REASON]);
  });

  test('a number added without its country code: the lead says that, never nothing', () => {
    expect(liveReviewReasons(lead({ phone: '9024848980', reviewReasons: [NO_PHONE_REASON] }))).toEqual([PHONE_NO_CODE_REASON]);
  });
});

/** QA L-13: "12345" was said to have "no country code". No code makes five digits a phone number. */
describe('a phone too short to be a number', () => {
  test('says it is too short, not that the country code is missing', async () => {
    const { PHONE_TOO_SHORT_REASON } = await import('./review-reasons');
    expect(liveReviewReasons(lead({ phone: '12345' }))).toEqual([PHONE_TOO_SHORT_REASON]);
    expect(liveReviewReasons(lead({ phone: '+1 23' }))).toEqual([PHONE_TOO_SHORT_REASON]);
  });
  test('a full number with no code still asks for the country code', () => {
    expect(liveReviewReasons(lead({ phone: '9024848980' }))).toEqual([PHONE_NO_CODE_REASON]);
  });
});
