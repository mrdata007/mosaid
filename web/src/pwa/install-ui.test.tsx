import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { InstallGuidePage } from './InstallGuidePage';
import { AccueilInstallCard } from './InstallCard';
import { PhoneAlsoHint, PhoneHint } from './PhoneHint';
import { captureInstallPrompt, resetInstallPromptForTests } from './install';

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const originalUa = navigator.userAgent;

const setUa = (ua: string) => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
const standalone = (on: boolean) => vi.stubGlobal('matchMedia', vi.fn((q: string) => ({ matches: on && q === '(display-mode: standalone)', addEventListener() {}, removeEventListener() {} })));
const inRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

afterEach(async () => {
  vi.unstubAllGlobals();
  setUa(originalUa);
  localStorage.clear();
  resetInstallPromptForTests();
  await setLanguage('fr');
});

describe('PhoneHint', () => {
  it('shows the sentence and the install link on a computer', () => {
    standalone(false);
    inRouter(<PhoneHint />);
    expect(screen.getByText('Cette fonction s’utilise avec l’application Mosaid sur votre téléphone.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Installer sur le téléphone' }).getAttribute('href')).toBe('/installer');
  });

  it('the small line is itself the install link, with no banner', () => {
    standalone(false);
    inRouter(<PhoneAlsoHint />);
    expect(screen.getByRole('link', { name: 'Scanner : aussi disponible sur le téléphone' }).getAttribute('href')).toBe('/installer');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows nothing when Mosaid runs installed', () => {
    standalone(true);
    inRouter(<PhoneHint />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('a closed note stays closed after a reload, per screen', async () => {
    standalone(false);
    const first = inRouter(<PhoneHint variant="note" id="pointage.appel" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('note')).toBeNull();
    first.unmount();
    inRouter(<PhoneHint variant="note" id="pointage.appel" />);
    expect(screen.queryByRole('note')).toBeNull();
    inRouter(<PhoneHint variant="note" id="fabrication.ordres" />);
    expect(screen.getByRole('note')).toBeTruthy();
  });
});

describe('Accueil install card', () => {
  it('shows on a phone, and closing it is remembered', async () => {
    setUa(ANDROID_CHROME);
    standalone(false);
    const first = inRouter(<AccueilInstallCard />);
    expect(screen.getByText('Installer Mosaid sur votre téléphone')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByText('Installer Mosaid sur votre téléphone')).toBeNull();
    first.unmount();
    inRouter(<AccueilInstallCard />);
    expect(screen.queryByText('Installer Mosaid sur votre téléphone')).toBeNull();
  });

  it('is hidden when already installed, and on a computer', () => {
    setUa(ANDROID_CHROME);
    standalone(true);
    const a = inRouter(<AccueilInstallCard />);
    expect(a.container.querySelector('[data-install-card]')).toBeNull();
    a.unmount();
    setUa(originalUa);
    standalone(false);
    const b = inRouter(<AccueilInstallCard />);
    expect(b.container.querySelector('[data-install-card]')).toBeNull();
  });
});

describe('Install guide page', () => {
  it('shows the iPhone steps first on iPhone Safari', () => {
    setUa(IPHONE_SAFARI);
    standalone(false);
    inRouter(<InstallGuidePage />);
    expect(screen.getByRole('tab', { name: 'iPhone / iPad' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Touchez le bouton Partager')).toBeTruthy();
    expect(screen.getByText('Touchez « Sur l’écran d’accueil »')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks to open Safari from another iOS browser', () => {
    setUa(IPHONE_CHROME);
    standalone(false);
    inRouter(<InstallGuidePage />);
    expect(screen.getByRole('alert').textContent).toContain('Safari');
  });

  it('switches to the other phones', async () => {
    setUa(ANDROID_CHROME);
    standalone(false);
    inRouter(<InstallGuidePage />);
    expect(screen.getByRole('tab', { name: 'Android' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Samsung' }));
    expect(screen.getByText('Touchez le menu ≡ en bas')).toBeTruthy();
  });

  it('shows the Installer button only when the browser offers its prompt, and runs it', async () => {
    setUa(ANDROID_CHROME);
    standalone(false);
    const target = new EventTarget();
    captureInstallPrompt(target as unknown as Window);
    inRouter(<InstallGuidePage />);
    expect(screen.queryByRole('button', { name: 'Installer' })).toBeNull();
    const prompt = vi.fn(() => Promise.resolve());
    await act(async () => {
      target.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) }));
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Installer' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Mosaid est installé.')).toBeTruthy();
  });

  it('speaks Arabic', async () => {
    setUa(ANDROID_CHROME);
    standalone(false);
    await setLanguage('ar');
    inRouter(<InstallGuidePage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('تثبيت Mosaid على الهاتف');
  });
});

describe('the assistant is Mosaid IA, never Said', () => {
  it('no French or Arabic catalogue string contains the word Said', () => {
    const dir = resolve(import.meta.dirname, '..', 'i18n');
    const bad: string[] = [];
    const walk = (v: unknown, where: string) => {
      if (typeof v === 'string') {
        if (/\bsaid\b/i.test(v)) bad.push(`${where}: ${v}`);
      } else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
      }
    };
    for (const lang of ['fr', 'ar']) {
      for (const f of readdirSync(join(dir, lang)).filter((n) => n.endsWith('.json'))) {
        walk(JSON.parse(readFileSync(join(dir, lang, f), 'utf8')), `${lang}/${f}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
