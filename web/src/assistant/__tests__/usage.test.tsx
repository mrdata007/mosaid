// 1521: the usage bar's pure helpers (percent, level, reset day) and the bar itself (role, fill, tone, RTL).
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UsageMeter } from '../UsageMeter';
import { formatResetDay, nextMonthStart, usageLevelOf, usagePercent } from '../usage';

/** YYYY-MM-DD of an instant on the Casablanca calendar (read from Intl, with Casablanca's own offset). */
function casablancaDay(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit', numberingSystem: 'latn' }).format(d);
}

/** Offset of Casablanca from UTC at an instant, in minutes (built from Date.UTC only: no machine zone involved). */
function casablancaOffsetMin(d: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Casablanca',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(d);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((wall - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}

/** The instant showing this wall-clock time in Casablanca (whatever offset the runtime's zone data gives). */
function casablancaInstant(y: number, mo: number, d: number, h: number, mi: number, s: number): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = new Date(guess - casablancaOffsetMin(new Date(guess)) * 60_000);
  return new Date(guess - casablancaOffsetMin(first) * 60_000);
}

describe('usage helpers', () => {
  it('usagePercent floors, caps at 100 and reads a 0 quota as full', () => {
    expect(usagePercent(0, 200)).toBe(0);
    expect(usagePercent(47, 200)).toBe(23);
    expect(usagePercent(199, 200)).toBe(99);
    expect(usagePercent(200, 200)).toBe(100);
    expect(usagePercent(250, 200)).toBe(100);
    expect(usagePercent(-3, 200)).toBe(0);
    expect(usagePercent(5, 0)).toBe(100);
    expect(usagePercent(Number.NaN, 10)).toBe(100);
  });

  it('usageLevelOf: ok below 80, near from 80, exhausted at 100', () => {
    expect(usageLevelOf(0)).toBe('ok');
    expect(usageLevelOf(79)).toBe('ok');
    expect(usageLevelOf(80)).toBe('near');
    expect(usageLevelOf(99)).toBe('near');
    expect(usageLevelOf(100)).toBe('exhausted');
  });

  it('nextMonthStart uses Casablanca time and rolls the year in December', () => {
    // Far from any midnight: the same answer whatever Casablanca's offset (+01 before 2026-09-20, +00 since)
    expect(nextMonthStart(new Date('2026-12-14T10:00:00Z'))).toBe('2027-01-01');
    expect(nextMonthStart(new Date('2026-02-10T10:00:00Z'))).toBe('2026-03-01');
    expect(nextMonthStart(new Date('2026-12-31T21:00:00Z'))).toBe('2027-01-01');
    expect(nextMonthStart(new Date('2027-01-01T02:00:00Z'))).toBe('2027-02-01');
  });

  it('nextMonthStart at the Casablanca year boundary (last second of 31 Dec, first second of 1 Jan)', () => {
    const lastDec = casablancaInstant(2026, 12, 31, 23, 59, 59);
    const firstJan = casablancaInstant(2027, 1, 1, 0, 0, 0);
    expect(firstJan.getTime() - lastDec.getTime()).toBe(1000);
    expect(nextMonthStart(lastDec)).toBe('2027-01-01');
    expect(nextMonthStart(firstJan)).toBe('2027-02-01');
  });

  it('nextMonthStart at a month end 23:30 UTC follows the Casablanca calendar day', () => {
    // 30 Nov 23:30 UTC: 30 Nov in Casablanca at +00, already 1 Dec at +01. The expectation follows the
    // Casablanca day of this runtime's time zone data, never the machine's own zone.
    const at = new Date('2026-11-30T23:30:00Z');
    expect(nextMonthStart(at)).toBe(casablancaDay(at).startsWith('2026-12') ? '2027-01-01' : '2026-12-01');
    // 31 Jan 23:30 UTC (+00 and +01 alike): next reset 1 Feb or 1 Mar, never anything else
    const jan = new Date('2027-01-31T23:30:00Z');
    expect(nextMonthStart(jan)).toBe(casablancaDay(jan).startsWith('2027-02') ? '2027-03-01' : '2027-02-01');
  });

  it('formatResetDay writes DD/MM/YYYY and leaves anything else as is', () => {
    expect(formatResetDay('2027-01-01')).toBe('01/01/2027');
    expect(formatResetDay('bad')).toBe('bad');
  });
});

describe('UsageMeter', () => {
  it('is a labelled progress bar whose fill and value follow the percent', () => {
    const { container } = render(
      <UsageMeter percent={42} level="ok" label="Mosaid IA ce mois-ci">
        <p>ligne</p>
      </UsageMeter>,
    );
    const bar = screen.getByRole('progressbar', { name: 'Mosaid IA ce mois-ci' });
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(bar).toHaveAttribute('aria-valuetext', '42 %');
    expect(container.querySelector('.mo-usage')).toHaveAttribute('data-level', 'ok');
    expect((container.querySelector('.mo-usage__fill') as HTMLElement).style.inlineSize).toBe('42%');
    expect(screen.getByText('ligne')).toBeInTheDocument();
  });

  it('clamps the value and carries the level for the tone and icon', () => {
    const { container } = render(<UsageMeter percent={140} level="exhausted" label="x" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(container.querySelector('.mo-usage')).toHaveAttribute('data-level', 'exhausted');
    expect(container.querySelector('.mo-usage__icon')).not.toBeNull();
    expect(container.querySelector('.mo-usage__text')).toBeNull();
  });

  it('keeps the figure in Western digits, isolated left-to-right (Arabic pages)', () => {
    const { container } = render(<UsageMeter percent={85} level="near" label="x" />);
    const pct = container.querySelector('bdi.mo-usage__pct');
    expect(pct).toHaveAttribute('dir', 'ltr');
    expect(pct?.textContent).toBe('85 %');
  });
});
