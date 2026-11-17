import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { applyDirection, directionFromSearch } from './direction';
import { formatMoney } from './format';
import { i18n } from './index';
import { Money } from './Money';

const plain = (s: string) => s.replace(/\s/g, ' ');

describe('formatMoney', () => {
  it.each([
    [9072000, '90 720,00 MAD'],
    [0, '0,00 MAD'],
    [5, '0,05 MAD'],
    [100, '1,00 MAD'],
    [99999, '999,99 MAD'],
    [123456789, '1 234 567,89 MAD'],
    [-150050, '-1 500,50 MAD'],
    [2366543554, '23 665 435,54 MAD'],
  ])('%i centimes -> %s', (centimes, shown) => {
    expect(plain(formatMoney(centimes))).toBe(shown);
  });

  it('uses no-break spaces, so an amount never wraps', () => {
    expect(formatMoney(9072000)).toBe('90 720,00 MAD');
  });

  it('refuses non-integer centimes', () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
  });
});

describe('Money', () => {
  it('is isolated left-to-right', () => {
    render(<Money centimes={9072000} />);
    const el = screen.getByText((t) => plain(t) === '90 720,00 MAD');
    expect(el).toHaveAttribute('dir', 'ltr');
    expect(el).toHaveClass('mo-money');
  });
});

describe('direction', () => {
  it('?rtl=1 -> rtl, anything else -> ltr', () => {
    expect(directionFromSearch('?rtl=1')).toBe('rtl');
    expect(directionFromSearch('?x=2&rtl=1')).toBe('rtl');
    expect(directionFromSearch('')).toBe('ltr');
    expect(directionFromSearch('?rtl=0')).toBe('ltr');
  });

  it('sets dir on <html>', () => {
    applyDirection(document, '?rtl=1');
    expect(document.documentElement.dir).toBe('rtl');
    applyDirection(document, '');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('i18n', () => {
  it('reads the French catalogue', () => {
    expect(i18n.t('states.retry')).toBe('Réessayer');
    expect(i18n.t('status.draft')).toBe('Brouillon');
  });
});
