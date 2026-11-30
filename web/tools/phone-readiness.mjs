export const PHONE_READY_TARGET_MS = 2_000;

export function phoneReadiness(medianMs, expectedFailure) {
  if (!Number.isFinite(medianMs) || medianMs <= 0) throw new RangeError('Missing or invalid phone readiness measurement');
  if (medianMs > PHONE_READY_TARGET_MS) return expectedFailure ? 'XFAIL' : 'FAIL';
  return expectedFailure ? 'XPASS' : 'PASS';
}
