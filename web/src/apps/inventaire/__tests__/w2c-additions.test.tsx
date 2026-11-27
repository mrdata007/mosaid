// W2-C additions from the Atelier Bois swarm (2026-11-26): STK-02 expired lot on a receipt asked first, STK-05
// inactive places not offered, STK-07 count sheet words and dates, STK-08 one receipt number.
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { summaryText, when } from '../comptages';
import { hasExpiredLot, receivingLocations } from '../receipt-lots';
import { receiptNumber } from '../receptions';

describe('STK-02 an already expired lot on a receipt', () => {
  const today = '2026-11-26';
  it('read from the typed draft first (jj/mm/aaaa), else from the saved receipt', () => {
    expect(hasExpiredLot(null, { lines: [{ expiryText: '01/11/2026' }] }, today)).toBe(true);
    expect(hasExpiredLot(null, { lines: [{ expiryText: '26/11/2026' }, { expiryText: '' }] }, today)).toBe(false);
    expect(hasExpiredLot(null, { lines: [{ expiryText: 'n/a' }] }, today)).toBe(false);
    // the draft wins over the saved receipt (a date just corrected on screen)
    expect(hasExpiredLot({ lines: [{ expiryDate: '2026-11-01' }] }, { lines: [{ expiryText: '01/12/2026' }] }, today)).toBe(false);
    expect(hasExpiredLot({ lines: [{ expiryDate: '2026-11-01' }] }, null, today)).toBe(true);
    expect(hasExpiredLot({ lines: [{ expiryDate: null }] }, { lines: [] }, today)).toBe(false);
  });
});

describe('STK-05 receiving places', () => {
  it('never the scrap place nor an inactive place', () => {
    const all = [
      { id: 'w', kind: 'warehouse', active: true },
      { id: 'd', kind: 'damaged', active: true },
      { id: 'x', kind: 'site', active: false },
      { id: 's', kind: 'site', active: true },
    ];
    expect(receivingLocations(all).map((l) => l.id)).toEqual(['w', 's']);
  });
});

describe('STK-07 count sheet words', () => {
  it('singular on 1, plural otherwise', () => {
    expect(summaryText({ counted: 1, total: 4, differences: 1, left: 3 })).toBe('1 compté sur 4 · 1 écart · 3 non comptés');
    expect(summaryText({ counted: 0, total: 1, differences: 0, left: 1 })).toBe('0 compté sur 1 · 0 écart · 1 non compté');
    expect(summaryText({ counted: 2, total: 2, differences: 2, left: 0 })).toBe('2 comptés sur 2 · 2 écarts · 0 non compté');
  });
  it('moments in Morocco time, day first (never raw UTC ISO)', () => {
    // Morocco is on UTC+0 since 2026-09-20 (tzdata 2026c); an older Node tz still says UTC+1
    const casaNewRule = (process.versions.tz ?? '') >= '2026c';
    expect(when('2026-11-26T19:16:00Z')).toBe(casaNewRule ? '26/11/2026 19:16' : '26/11/2026 20:16');
    expect(when(null)).toBeNull();
  });
});

describe('STK-08 one receipt number', () => {
  it('the printed number when the database gives it, year/number otherwise, Brouillon before', () => {
    expect(receiptNumber({ number: 3, year: 2026, displayNumber: 'BRF-2026-0003' })).toBe('BRF-2026-0003');
    expect(receiptNumber({ number: 3, year: 2026 })).toBe('2026/0003');
    expect(receiptNumber({ number: null, year: null, displayNumber: null })).toBe('Brouillon');
  });
});
