// Arabic i18n parity & RTL switching tests:
// 1. Every French catalogue file exists in ar/ with identical leaf keys, non-empty Arabic strings, and identical placeholders.
// 2. Switching language to Arabic sets document.documentElement.dir = "rtl" and lang = "ar", translates UI text, and persists.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import { createQueryClient } from '../api/query';
import { fixtureTransport } from '../api/transport';
import { SessionGate } from '../auth/SessionGate';
import { ToastProvider } from '../views/states/states';
import { initialLanguage, saveLanguage, storedLanguage } from './direction';
import { i18n, setLanguage } from './index';
import { LanguageButtons } from './LanguageSwitch';

const I18N_DIR = resolve(import.meta.dirname);
const FR_DIR = join(I18N_DIR, 'fr');
const AR_DIR = join(I18N_DIR, 'ar');

function flatten(obj: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const next = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string') out.set(next, v);
      else flatten(v, next, out);
    }
  }
  return out;
}

function placeholders(s: string): string[] {
  const found = s.match(/\{\{[^}]+\}\}|\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...found].sort();
}

describe('Arabic catalogue parity', () => {
  const frFiles = readdirSync(FR_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const arFiles = readdirSync(AR_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();

  it('has the exact same set of JSON files in fr/ and ar/', () => {
    expect(arFiles).toEqual(frFiles);
  });

  for (const file of frFiles) {
    it(`${file}: exact key parity, non-empty strings, and matching placeholders`, () => {
      const fr = flatten(JSON.parse(readFileSync(join(FR_DIR, file), 'utf8')));
      const ar = flatten(JSON.parse(readFileSync(join(AR_DIR, file), 'utf8')));

      const missingInAr = [...fr.keys()].filter((k) => !ar.has(k));
      const extraInAr = [...ar.keys()].filter((k) => !fr.has(k));
      expect(missingInAr, `${file}: missing in ar/`).toEqual([]);
      expect(extraInAr, `${file}: extra in ar/`).toEqual([]);

      const emptyInAr = [...ar.entries()].filter(([k, v]) => v.trim() === '' && (fr.get(k) ?? '').trim() !== '').map(([k]) => k);
      expect(emptyInAr, `${file}: empty strings in ar/`).toEqual([]);

      const badPlaceholders: string[] = [];
      for (const [k, fv] of fr.entries()) {
        const av = ar.get(k) ?? '';
        const fp = placeholders(fv);
        const ap = placeholders(av);
        if (JSON.stringify(fp) !== JSON.stringify(ap)) {
          badPlaceholders.push(`${k}: fr=${JSON.stringify(fp)} ar=${JSON.stringify(ap)}`);
        }
      }
      expect(badPlaceholders, `${file}: placeholder mismatch`).toEqual([]);
    });
  }
});

describe('Arabic language switch & RTL direction', () => {
  afterEach(async () => {
    await setLanguage('fr', document, '');
  });

  it('uses the browser language on first sign-in and honours an explicit choice', () => {
    localStorage.clear();
    expect(initialLanguage('', ['ar-MA', 'fr'])).toBe('ar');
    expect(initialLanguage('', ['de', 'fr-MA', 'ar'])).toBe('fr');
    saveLanguage('fr');
    expect(initialLanguage('', ['ar-MA'])).toBe('fr');
    expect(initialLanguage('?lang=ar', ['fr'])).toBe('ar');
  });

  it('starts a new Arabic phone in RTL and offers French before sign-in', async () => {
    localStorage.clear();
    expect(initialLanguage('', ['ar-MA', 'fr'])).toBe('ar');
    await setLanguage('ar', document, '');
    render(<SessionGate transport={fixtureTransport([], { 'GET /v1/web/session': { status: 200, body: { state: 'no_device' } } })} queryClient={createQueryClient()}><span /></SessionGate>);
    await userEvent.click(await screen.findByRole('button', { name: 'Français' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'));
    expect(initialLanguage('', ['ar-MA'])).toBe('fr');
  });

  it('setLanguage("ar") sets dir="rtl", lang="ar", translates keys, and persists; setLanguage("fr") restores ltr', async () => {
    await setLanguage('ar', document, '');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
    expect(storedLanguage()).toBe('ar');
    expect(i18n.language).toBe('ar');
    expect(i18n.t('status.draft')).not.toBe('Brouillon');
    expect(i18n.t('status.draft')).toMatch(/[\u0600-\u06FF]/);

    await setLanguage('fr', document, '');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('fr');
    expect(storedLanguage()).toBe('fr');
    expect(i18n.t('status.draft')).toBe('Brouillon');
  });

  it('LanguageButtons switches to Arabic and sets dir="rtl" on click', async () => {
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <LanguageButtons />
      </I18nextProvider>,
    );
    const arBtn = screen.getByRole('button', { name: 'العربية' });
    const frBtn = screen.getByRole('button', { name: 'Français' });
    expect(frBtn).toHaveAttribute('aria-pressed', 'true');
    expect(arBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(arBtn);
    await waitFor(() => {
      expect(document.documentElement.dir).toBe('rtl');
      expect(document.documentElement.lang).toBe('ar');
      expect(arBtn).toHaveAttribute('aria-pressed', 'true');
    });
  });
  it('the signed-in language switch saves the account preference for business emails', async () => {
    const user = userEvent.setup();
    const transport = fixtureTransport([], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in' } },
      'POST /v1/web/account/language': { status: 200, body: { ok: true } },
    });
    render(
      <I18nextProvider i18n={i18n}>
        <SessionGate transport={transport} queryClient={createQueryClient()}>
          <LanguageButtons />
        </SessionGate>
      </I18nextProvider>,
    );

    const arabic = await screen.findByRole('button', { name: 'العربية' });
    await user.click(arabic);
    await waitFor(() => expect(arabic).toHaveAttribute('aria-pressed', 'true'));
    const french = screen.getByRole('button', { name: 'Français' });
    await waitFor(() => expect(french).toBeEnabled());
    await user.click(french);
    await waitFor(() => expect(french).toHaveAttribute('aria-pressed', 'true'));
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/account/language').map((c) => c.input)).toEqual([
      { language: 'ar' }, { language: 'fr' },
    ]);
  });

  it('switches the interface and reports a failed account save when offline', async () => {
    const user = userEvent.setup();
    const transport = fixtureTransport([], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in' } },
      'POST /v1/web/account/language': { status: 0, body: null },
    });
    render(
      <I18nextProvider i18n={i18n}>
        <SessionGate transport={transport} queryClient={createQueryClient()}>
          <ToastProvider>
            <LanguageButtons />
          </ToastProvider>
        </SessionGate>
      </I18nextProvider>,
    );

    const arabic = await screen.findByRole('button', { name: 'العربية' });
    await user.click(arabic);
    await waitFor(() => expect(arabic).toHaveAttribute('aria-pressed', 'true'));
    expect(storedLanguage()).toBe('ar');
    expect(await screen.findByText('تعذر حفظ لغة رسائل البريد الإلكتروني.')).toBeInTheDocument();
  });

});
