import { describe, expect, it } from 'vitest';
import { cleanPhone, telHref, whatsappHref, whatsappNumber, whatsappText } from '../relances-quick';

describe('Relances quick links', () => {
  it('no phone, no link', () => {
    for (const p of [null, undefined, '', '  ', 'abc', '12']) {
      expect(telHref(p)).toBeNull();
      expect(whatsappHref(p, 'x')).toBeNull();
    }
    expect(cleanPhone(' 06 61-12.34 56 ')).toBe('0661123456');
  });

  it('turns a Moroccan number into international digits for wa.me', () => {
    expect(whatsappNumber('06 61 12 34 56')).toBe('212661123456');
    expect(whatsappNumber('+212 661 123 456')).toBe('212661123456');
    expect(whatsappNumber('00212661123456')).toBe('212661123456');
    expect(telHref('+212 661 123 456')).toBe('tel:+212661123456');
  });

  it('handles +212 (0)..., 9 digits without the 0, and Arabic-Indic digits', () => {
    expect(whatsappNumber('+212 (0)661 123 456')).toBe('212661123456');
    expect(telHref('+212 (0)661 123 456')).toBe('tel:+212661123456');
    expect(whatsappNumber('00212 (0)661123456')).toBe('212661123456');
    expect(whatsappNumber('661123456')).toBe('212661123456');
    expect(whatsappNumber('522123456')).toBe('212522123456');
    expect(whatsappNumber('٠٦٦١١٢٣٤٥٦')).toBe('212661123456');
    expect(telHref('٠٦٦١-١٢٣-٤٥٦')).toBe('tel:0661123456');
    expect(whatsappHref('+٢١٢ ٦٦١١٢٣٤٥٦', 'x')).toBe('https://wa.me/212661123456?text=x');
  });

  it('writes a short FR reminder with number and amount TTC, Western digits', () => {
    const t = whatsappText({ customerName: 'Atlas', lines: [{ number: 'FA-2026-0011', openCentimes: 450_000 }], language: 'fr' });
    expect(t).toContain('FA-2026-0011');
    expect(t).toMatch(/4\s?500,00.*TTC/);
    expect(t).not.toMatch(/[٠-٩]/);
    expect(t).not.toMatch(/https?:/);
  });

  it('writes the AR reminder with Western digits and the invoice number', () => {
    const t = whatsappText({ customerName: 'أطلس', lines: [{ number: 'FA-2026-0011', openCentimes: 450_000 }, { number: 'FA-2026-0012', openCentimes: 10_000 }], language: 'ar' });
    expect(t).toContain('FA-2026-0011');
    expect(t).toContain('FA-2026-0012');
    expect(t).toMatch(/4\s?600,00/);
    expect(t).not.toMatch(/[٠-٩]/);
    expect(t).toMatch(/[؀-ۿ]/);
  });

  it('lists at most three invoices then counts the rest', () => {
    const lines = [1, 2, 3, 4, 5].map((n) => ({ number: `F${n}`, openCentimes: 1000 }));
    const t = whatsappText({ customerName: 'X', lines, language: 'fr' });
    expect(t).toContain('F3');
    expect(t).not.toContain('F4');
    expect(t).toContain('2 autres');
  });

  it('UX-07(b): localizes Solde antérieur to رصيد افتتاحي in Arabic WhatsApp reminders', () => {
    const ar = whatsappText({ customerName: 'أطلس', lines: [{ number: 'Solde antérieur', openCentimes: 4_625_075 }], language: 'ar' });
    expect(ar).toContain('رصيد افتتاحي');
    expect(ar).not.toContain('Solde antérieur');
    const fr = whatsappText({ customerName: 'Atlas', lines: [{ number: 'Solde antérieur', openCentimes: 4_625_075 }], language: 'fr' });
    expect(fr).toContain('Solde d’ouverture');
  });
});
