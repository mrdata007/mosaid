// « Base de prix Mosaid »: one name for every figure; level label (Données clients / Référence / Estimation), range, unit,
// date; a public source only for official / CONVXA rows; never a provider name otherwise; « Utiliser » only when offered.
import type { CalcPriceBaseRow, z } from '@erp/contract';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import { BaseHint } from '../editor';

type Row = z.infer<typeof CalcPriceBaseRow>;
const row = (o: Partial<Row> = {}): Row => ({
  key: 'brique_8t',
  label: 'Brique 8 trous',
  labelAr: 'Brique 8 trous',
  family: 'maconnerie',
  unit: 'unité',
  minCentimes: 150,
  medianCentimes: 188,
  maxCentimes: 230,
  level: 'reference',
  date: '2026-10-31',
  nOwners: null,
  tax: 'ht',
  source: null,
  rateKey: null,
  rateCentimes: null,
  ...o,
});

afterEach(() => cleanup());

describe('BaseHint', () => {
  it('seed row: base name, Référence, unit, date, no source, no button', () => {
    const { container } = render(<BaseHint row={row()} />);
    const text = container.textContent ?? '';
    expect(text).toContain('Base de prix Mosaid');
    expect(text).toContain('Référence');
    expect(text).toContain('2026-10-31');
    expect(text).toContain('unité');
    expect(text).not.toMatch(/citurbarea|CC BY/i);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('official row names its source; client aggregate shows the owner count', () => {
    const a = render(<BaseHint row={row({ source: 'BO n° 7469' })} />);
    expect(a.container.textContent).toContain('BO n° 7469');
    cleanup();
    const b = render(<BaseHint row={row({ level: 'clients', nOwners: 7, minCentimes: null, maxCentimes: null })} />);
    expect(b.container.textContent).toContain('Données clients (7 entreprises)');
    cleanup();
    const c = render(<BaseHint row={row({ tax: 'ttc', source: 'Le360' })} />);
    expect(c.container.textContent).toContain('TTC');
  });

  it('estimation label and one tap to use', async () => {
    const onUse = vi.fn();
    render(<BaseHint row={row({ level: 'estimation' })} onUse={onUse} />);
    expect(screen.getByText('Estimation')).toBeTruthy();
    await userEvent.click(screen.getByRole('button'));
    expect(onUse).toHaveBeenCalledOnce();
  });
});
