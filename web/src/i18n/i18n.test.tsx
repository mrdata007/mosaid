import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { applyDirection, directionFromSearch, storedLanguage } from './direction';
import { formatLongDate, formatMoney, formatNumber0, formatPhone } from './format';
import { i18n, setLanguage } from './index';
import { Money } from './Money';

const plain = (s: string) => s.replace(/\s/g, ' ');

describe('formatNumber0 and formatLongDate', () => {
  it('whole numbers group with a space, never a dot (chart axis 400 000, not 400.000)', () => {
    expect(plain(formatNumber0(400000))).toBe('400 000');
    expect(plain(formatNumber0(350000))).toBe('350 000');
    expect(plain(formatNumber0(0))).toBe('0');
  });
  it('the header date follows the language: French day-month-year, an Arabic date in Arabic', () => {
    const day = new Date('2026-11-18T12:00:00Z');
    expect(formatLongDate(day, 'fr')).toBe('18 novembre 2026');
    const ar = formatLongDate(day, 'ar');
    expect(ar).toMatch(/[\u0600-\u06FF]/);
    expect(ar).not.toMatch(/novembre/);
  });
});

describe('formatMoney', () => {
  it.each([
    [9072000, '90 720,00 DH'],
    [0, '0,00 DH'],
    [5, '0,05 DH'],
    [100, '1,00 DH'],
    [99999, '999,99 DH'],
    [123456789, '1 234 567,89 DH'],
    [-150050, '-1 500,50 DH'],
    [2366543554, '23 665 435,54 DH'],
  ])('%i centimes -> %s', (centimes, shown) => {
    expect(plain(formatMoney(centimes))).toBe(shown);
  });

  it('uses no-break spaces, so an amount never wraps', () => {
    expect(formatMoney(9072000)).toBe('90 720,00 DH');
  });

  it('refuses non-integer centimes', () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
  });
});

describe('formatPhone', () => {
  it.each([
    ['0612345678', '06 12 34 56 78'],
    ['+212612345678', '+212 6 12 34 56 78'],
    ['00212(6)12345678', '00212 6 12 34 56 78'],
    ['+33 6 12 34 56 78', '+33 6 12 34 56 78'],
    ['123 ext 42', '123 ext 42'],
  ])('displays %s as %s', (raw, shown) => expect(formatPhone(raw)).toBe(shown));
});

describe('Money', () => {
  it('is isolated left-to-right', () => {
    render(<Money centimes={9072000} />);
    const el = screen.getByText((t) => plain(t) === '90 720,00 DH');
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

  it('keeps ?lang=ar preview temporary without persisting to localStorage (BUG-020)', async () => {
    localStorage.clear();
    try {
      await setLanguage('ar', document, '?lang=ar', { persist: false });
      expect(i18n.language).toBe('ar');
      expect(document.documentElement.dir).toBe('rtl');
      expect(storedLanguage()).toBeNull();

      await setLanguage('ar', document, '');
      expect(storedLanguage()).toBe('ar');
    } finally {
      localStorage.clear();
      await setLanguage('fr', document, '', { persist: false });
    }
  });

  it('uses professional read-only wording in views.settings.readOnly (BUG-023)', () => {
    expect(i18n.getResource('fr', 'views', 'settings.readOnly')).toBe('Paramètre en lecture seule.');
    expect(i18n.getResource('ar', 'views', 'settings.readOnly')).toBe('إعداد للقراءة فقط.');
  });
});
