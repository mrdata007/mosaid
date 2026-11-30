import { describe, expect, it } from 'vitest';
import { phoneReadiness, purchaseRequestsReady } from './phone-readiness.mjs';

describe('the 2,000 ms cold-phone release target', () => {
  it.each([
    [2_001, true, 'XFAIL'],
    [2_000, true, 'XPASS'],
    [1_999, true, 'XPASS'],
    [2_001, false, 'FAIL'],
    [2_000, false, 'PASS'],
  ])('classifies %i ms with expectedFailure=%s as %s', (measurement, expectedFailure, status) => {
    expect(phoneReadiness(measurement, expectedFailure)).toBe(status);
  });

  it.each([undefined, NaN, Infinity, 0, -1])('rejects an invalid observation even with an expected failure', (measurement) => {
    expect(() => phoneReadiness(measurement, true)).toThrow(RangeError);
  });
});


describe('purchase requests on a cold phone', () => {
  const empty = '<div class="o-list-empty">Aucune demande</div>';
  const table = '<table><tbody><tr class="o-list__row"><td>DA-001</td></tr></tbody></table>';

  it.each([
    ['empty list', empty, '0', true],
    ['populated list', '<div class="o-list__scroll">' + table + '</div>', '60', true],
    ['placeholder rows', '<div class="o-list__scroll" aria-busy="true">' + table + '</div>', '60', false],
    ['loading list', '<div aria-busy="true"></div>', '60', false],
    ['loading KPIs', empty, '…', false],
    ['hidden empty state', '<div class="o-list-empty" hidden></div>', '0', false],
  ])('%s', (_label, body, value, ready) => {
    document.body.innerHTML = '<section class="o-po-kpis"><b class="o-po-kpis__n">' + value + '</b></section><div class="o-list-view">' + body + '</div>';
    expect(purchaseRequestsReady()).toBe(ready);
  });
});
