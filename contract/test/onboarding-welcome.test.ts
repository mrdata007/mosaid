import { describe, expect, it } from 'vitest';
import {
  onboardingWelcomeOnce, SessionAnswer, SessionAnswerWithWelcome, WebLoginAnswer, WebSessionAnswer, WebSessionAnswerWithWelcome,
} from '../src/index.js';

describe('optional welcome negotiation', () => {
  it('accepts ordinary server replies in opted-in clients and preserves old strict schemas', () => {
    const browser = { state: 'signed_in', displayName: 'Sample' };
    const phone = { token: 'A'.repeat(43), expiresInSeconds: 43_200 };
    expect(WebSessionAnswerWithWelcome.parse(browser)).toEqual(browser);
    expect(SessionAnswerWithWelcome.parse(phone)).toEqual(phone);
    expect(WebSessionAnswer.safeParse({ ...browser, welcomePending: true }).success).toBe(false);
    expect(SessionAnswer.safeParse({ ...phone, welcomePending: true }).success).toBe(false);
    expect(WebLoginAnswer.safeParse({ expiresInSeconds: 43_200, welcomePending: true }).success).toBe(false);
    expect(WebSessionAnswerWithWelcome.safeParse({ ...browser, welcomePending: true, welcomeRole: 'workshop' }).success).toBe(true);
    expect(WebSessionAnswerWithWelcome.safeParse({ ...browser, welcomePending: 'true' }).success).toBe(false);
    expect(SessionAnswerWithWelcome.safeParse({ ...phone, unknown: true }).success).toBe(false);
  });

  it('takes no caller-controlled identities and returns only the decision', () => {
    expect(onboardingWelcomeOnce.input.parse({})).toEqual({});
    expect(onboardingWelcomeOnce.input.safeParse({ sessionId: 'forged' }).success).toBe(false);
    expect(onboardingWelcomeOnce.output.parse({ show: true })).toEqual({ show: true });
    expect(onboardingWelcomeOnce.output.safeParse({ show: true, userId: 'unexpected' }).success).toBe(false);
  });
});
