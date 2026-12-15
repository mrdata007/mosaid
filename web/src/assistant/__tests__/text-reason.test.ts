// The single reason the panel gives when writing to Mosaid IA is not possible (text-reason.ts), in priority order.
import { describe, expect, it } from 'vitest';
import { showsUsage, textBlock } from '../text-reason';

const status = (o: Partial<{ available: boolean; on: boolean; allowed: boolean; budgetBlocked: boolean; level: 'ok' | 'near' | 'exhausted' | null }> = {}) => ({
  available: o.available ?? true,
  on: o.on ?? true,
  allowed: o.allowed ?? true,
  budgetBlocked: o.budgetBlocked ?? false,
  inboxReaderAvailable: true,
  ...(o.level === null ? {} : { usage: { usedPercent: o.level === 'exhausted' ? 100 : 10, level: o.level ?? 'ok', resetsOn: '2027-01-01' } }),
});
const base = { failed: false, aiClosed: false, budgetHit: false };

describe('textBlock', () => {
  it('ranks the reasons: AI text, switch, role, used up, unavailable', () => {
    const worst = status({ on: false, allowed: false, budgetBlocked: true, level: 'exhausted' });
    expect(textBlock({ ...base, status: worst, aiClosed: true })).toBe('consent');
    expect(textBlock({ ...base, status: worst })).toBe('off');
    expect(textBlock({ ...base, status: status({ allowed: false, budgetBlocked: true, level: 'exhausted' }) })).toBe('role');
    expect(textBlock({ ...base, status: status({ budgetBlocked: true, level: 'exhausted' }) })).toBe('budget');
    expect(textBlock({ ...base, status: status({ budgetBlocked: true, level: 'ok' }) })).toBe('unavailable');
    expect(textBlock({ ...base, status: status({ available: false }) })).toBe('unavailable');
    expect(textBlock({ ...base, status: status() })).toBeNull();
  });

  it('a refused turn is the budget; a server without the share keeps reading budgetBlocked as used up', () => {
    expect(textBlock({ ...base, status: status({ level: 'near' }), budgetHit: true })).toBe('budget');
    expect(textBlock({ ...base, status: status({ budgetBlocked: true, level: null }) })).toBe('budget');
  });

  it('loading says nothing yet; a failed read is unavailable', () => {
    expect(textBlock({ ...base, status: undefined })).toBeNull();
    expect(textBlock({ ...base, status: undefined, failed: true })).toBe('unavailable');
    expect(textBlock({ ...base, status: undefined, aiClosed: true })).toBe('consent');
  });

  it('the bar shows only when writing works or the month is really used up', () => {
    expect(showsUsage(null)).toBe(true);
    expect(showsUsage('budget')).toBe(true);
    for (const b of ['consent', 'off', 'role', 'unavailable'] as const) expect(showsUsage(b)).toBe(false);
  });
});
