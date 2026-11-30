// PWA core contract shapes (0790–0792): header, short enrolment code, session pwa mode,
// devicesList.appSeenAt, install_app.status, company.set_install_app, short_code_paused.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  API_ERROR_CODES,
  API_ONLY_CODES,
  CreateEnrolmentAnswer,
  CreateEnrolmentBody,
  PwaMode,
  ShortEnrolCode,
  STANDALONE_HEADER,
  WebEnrolShortBody,
  WebSessionAnswer,
  WebSessionAnswerWithWelcome,
  companySetInstallApp,
  devicesList,
  installAppStatus,
} from '../src/index.js';

const UUID = '00000000-0000-4000-8000-000000000001';
const QR_CODE = 'A'.repeat(43);

describe('PWA core contract shapes', () => {
  it('exports STANDALONE_HEADER and short_code_paused error code', () => {
    expect(STANDALONE_HEADER).toBe('x-mosaid-display');
    expect(API_ONLY_CODES).toContain('short_code_paused');
    expect(API_ERROR_CODES).toContain('short_code_paused');
  });

  it('ShortEnrolCode and WebEnrolShortBody accept only 12 ASCII digits', () => {
    expect(ShortEnrolCode.safeParse('012345678901').success).toBe(true);
    expect(ShortEnrolCode.safeParse('000000000000').success).toBe(true);
    expect(ShortEnrolCode.safeParse('12345678901').success).toBe(false);
    expect(ShortEnrolCode.safeParse('1234567890123').success).toBe(false);
    expect(ShortEnrolCode.safeParse('1234 5678 9012').success).toBe(false);
    expect(ShortEnrolCode.safeParse('12345678901a').success).toBe(false);
    expect(WebEnrolShortBody.safeParse({ code: '012345678901' }).success).toBe(true);
    expect(WebEnrolShortBody.safeParse({ code: '012345678901', extra: 1 }).success).toBe(false);
  });

  it('CreateEnrolmentBody and CreateEnrolmentAnswer accept optional short code fields', () => {
    expect(CreateEnrolmentBody.safeParse({ forUserId: UUID, isShop: false, label: 'Phone' }).success).toBe(true);
    expect(CreateEnrolmentBody.safeParse({ forUserId: UUID, isShop: false, label: 'Phone', withShortCode: true }).success).toBe(true);
    expect(CreateEnrolmentBody.safeParse({ forUserId: UUID, isShop: false, label: 'Phone', withShortCode: 'yes' }).success).toBe(false);

    expect(CreateEnrolmentAnswer.safeParse({ enrolmentId: UUID, code: QR_CODE, expiresInSeconds: 600 }).success).toBe(true);
    expect(
      CreateEnrolmentAnswer.safeParse({ enrolmentId: UUID, code: QR_CODE, expiresInSeconds: 600, shortCode: '123456789012' }).success,
    ).toBe(true);
    expect(
      CreateEnrolmentAnswer.safeParse({ enrolmentId: UUID, code: QR_CODE, expiresInSeconds: 600, shortCode: '1234' }).success,
    ).toBe(false);
  });

  it('PwaMode and WebSessionAnswerWithWelcome accept optional pwa while WebSessionAnswer stays strict', () => {
    for (const mode of ['on', 'off', 'kill'] as const) {
      expect(PwaMode.safeParse(mode).success).toBe(true);
      expect(WebSessionAnswerWithWelcome.safeParse({ state: 'signed_in', pwa: mode }).success).toBe(true);
      expect(WebSessionAnswer.safeParse({ state: 'signed_in', pwa: mode }).success).toBe(false);
    }
    expect(PwaMode.safeParse('auto').success).toBe(false);
    expect(WebSessionAnswerWithWelcome.safeParse({ state: 'no_device', pwa: 'kill' }).success).toBe(true);
    expect(WebSessionAnswerWithWelcome.safeParse({ state: 'no_device' }).success).toBe(true);
  });

  it('devicesList accepts an optional withApp flag and optional nullable appSeenAt', () => {
    expect(devicesList.input.safeParse({}).success).toBe(true);
    expect(devicesList.input.safeParse({ withApp: true }).success).toBe(true);
    expect(devicesList.input.safeParse({ withApp: false }).success).toBe(true);
    expect(devicesList.input.safeParse({ withApp: 'true' }).success).toBe(false);
    expect(devicesList.input.safeParse({ extra: true }).success).toBe(false);

    const base = {
      id: UUID,
      label: 'iPhone',
      userId: UUID,
      displayName: 'Karim',
      isShop: false,
      kind: 'web' as const,
      enrolledAt: '2026-11-29T08:00:00Z',
      revokedAt: null,
      lastSessionAt: null,
    };
    expect(devicesList.output.safeParse([base]).success).toBe(true);
    expect(devicesList.output.safeParse([{ ...base, appSeenAt: null }]).success).toBe(true);
    expect(devicesList.output.safeParse([{ ...base, appSeenAt: '2026-11-29T08:05:00Z' }]).success).toBe(true);
    expect(devicesList.output.safeParse([{ ...base, appSeenAt: 0 }]).success).toBe(false);
    expect(devicesList.output.safeParse([{ ...base, extra: true }]).success).toBe(false);
  });

  it('registers install_app.status and company.set_install_app in ALL_OPS with expected flags', () => {
    expect(ALL_OPS).toContain(installAppStatus);
    expect(ALL_OPS).toContain(companySetInstallApp);
    expect(installAppStatus.shop).toBe(true);
    expect(companySetInstallApp.stepUp).toBeFalsy();
    expect(installAppStatus.output.safeParse({ available: true, on: false, isOwner: true }).success).toBe(true);
    expect(companySetInstallApp.input.safeParse({ on: true }).success).toBe(true);
    expect(companySetInstallApp.output.safeParse({ ok: true }).success).toBe(true);
  });
});
