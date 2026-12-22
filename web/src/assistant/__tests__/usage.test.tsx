// 1521: the usage bar's pure helpers (percent, level, reset day) and the bar itself (role, fill, tone, RTL).
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UsageMeter } from '../UsageMeter';
import { formatResetDay, nextMonthStart, usageLevelOf, usagePercent } from '../usage';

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
    expect(nextMonthStart(new Date('2026-12-31T23:59:59Z'))).toBe('2027-01-01');
    expect(nextMonthStart(new Date('2027-01-01T00:00:00Z'))).toBe('2027-02-01');
  });

  it('nextMonthStart at a month end 23:30 UTC follows the Casablanca calendar day', () => {
    // Casablanca is on UTC+0 since 2026-09-20: still the last day of the month, whatever this runtime's zone data says.
    expect(nextMonthStart(new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01');
    expect(nextMonthStart(new Date('2027-01-31T23:30:00Z'))).toBe('2027-02-01');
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
