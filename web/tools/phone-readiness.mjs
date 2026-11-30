export const PHONE_READY_TARGET_MS = 2_000;

export function phoneReadiness(medianMs, expectedFailure) {
  if (!Number.isFinite(medianMs) || medianMs <= 0) throw new RangeError('Missing or invalid phone readiness measurement');
  if (medianMs > PHONE_READY_TARGET_MS) return expectedFailure ? 'XFAIL' : 'FAIL';
  return expectedFailure ? 'XPASS' : 'PASS';
}


// Playwright evaluates this function in the page, so its DOM dependencies stay inside it.
export function purchaseRequestsReady() {
  const kpis = document.querySelector('.o-po-kpis:not([aria-busy="true"])');
  const list = document.querySelector('.o-list-view .o-list-empty, .o-list-view .o-list__scroll:not([aria-busy="true"]) .o-list__row');
  if (!kpis || !list) return false;
  for (const element of [kpis, list]) {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  const values = [...kpis.querySelectorAll('.o-po-kpis__n, .o-po-kpis__value')];
  return values.length > 0 && values.every((element) => {
    const text = element.textContent.trim();
    return text.length > 0 && !text.includes('…');
  });
}
