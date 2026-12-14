import { describe, expect, it } from 'vitest';
import { telnyxReason } from './assistant.service';

describe("Telnyx's reason, as the AI Call Agent page shows it", () => {
  it("gives Telnyx's own one-line detail, never the raw JSON", () => {
    const body = JSON.stringify({ errors: [{ code: '10015', title: 'Bad Request', detail: "The 'voice' parameter is invalid" }] });
    expect(telnyxReason(body)).toBe("Telnyx said: The 'voice' parameter is invalid.");
  });

  it('falls back to the title when there is no detail', () => {
    expect(telnyxReason(JSON.stringify({ errors: [{ title: 'Unauthorized.' }] }))).toBe('Telnyx said: Unauthorized.');
  });

  it('says nothing for a body that is not Telnyx JSON, or a reason too long to read', () => {
    expect(telnyxReason('<html>502 Bad Gateway</html>')).toBeNull();
    expect(telnyxReason('')).toBeNull();
    expect(telnyxReason(JSON.stringify({ errors: [{ detail: 'x'.repeat(201) }] }))).toBeNull();
  });
});
