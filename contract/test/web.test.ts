// Plan 4b W4: browser login shapes. No body carries a secret or a token; bad_origin is a known code.
import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  WEB_HEADER,
  WebEnrolAnswer,
  WebEnrolBody,
  WebLoginAnswer,
  WebLoginBody,
  WebPinBody,
  WebSessionAnswer,
} from '../src/index.js';

const code = 'A'.repeat(43);

describe('web login shapes', () => {
  it('bodies take only the code or the PIN (a device secret or token in the body is refused)', () => {
    expect(WebEnrolBody.safeParse({ code }).success).toBe(true);
    expect(WebEnrolBody.safeParse({ code, deviceSecret: code }).success).toBe(false);
    expect(WebEnrolBody.safeParse({ code: '12345678' }).success).toBe(false); // QR-length codes only
    expect(WebPinBody.safeParse({ pin: '482913' }).success).toBe(true);
    expect(WebLoginBody.safeParse({ pin: '482913', deviceSecret: code }).success).toBe(false);
    expect(WebLoginBody.safeParse({ pin: '48291' }).success).toBe(false);
  });

  it('answers carry no secret or token', () => {
    expect(WebEnrolAnswer.safeParse({ needsPin: true, deviceSecret: code }).success).toBe(false);
    expect(WebLoginAnswer.safeParse({ expiresInSeconds: 43200, token: code }).success).toBe(false);
    expect(WebLoginAnswer.safeParse({ expiresInSeconds: 43200 }).success).toBe(true);
  });

  it('session answer: the four states only', () => {
    for (const state of ['no_device', 'needs_pin', 'signed_out', 'signed_in']) {
      expect(WebSessionAnswer.safeParse({ state }).success).toBe(true);
    }
    expect(WebSessionAnswer.safeParse({ state: 'locked' }).success).toBe(false);
    expect(WebSessionAnswer.safeParse({ state: 'signed_in', displayName: 'Nadia' }).success).toBe(true);
  });

  it('bad_origin is an API code; the header name is lower case', () => {
    expect(API_ERROR_CODES).toContain('bad_origin');
    expect(WEB_HEADER).toBe('x-mosaid-web');
  });
});
