import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureInstallPrompt, detectInstallDevice, dismissCard, installTabFor, isCardDismissed, isPhone, resetInstallPromptForTests, runInstallPrompt, showsInstallCard } from './install';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1';
const IPHONE_FIREFOX = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/130.0 Mobile/15E148 Safari/605.1.15';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36';
const ANDROID_FIREFOX = 'Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0';
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 14; SM-X900) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const originalUa = navigator.userAgent;

function setUa(userAgent: string) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
}

function setStandalone(on: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((q: string) => ({ matches: on && q === '(display-mode: standalone)' })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  setUa(originalUa);
  localStorage.clear();
  resetInstallPromptForTests();
});

describe('detectInstallDevice', () => {
  it('tells iPhone Safari from the other iOS browsers', () => {
    expect(detectInstallDevice({ userAgent: IPHONE_SAFARI })).toBe('ios-safari');
    expect(detectInstallDevice({ userAgent: IPHONE_CHROME })).toBe('ios-other');
    expect(detectInstallDevice({ userAgent: IPHONE_FIREFOX })).toBe('ios-other');
  });

  it('knows an iPad that asks for the desktop site', () => {
    expect(detectInstallDevice({ userAgent: DESKTOP.replace('Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X 10_15_7'), platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios-safari');
  });

  it('tells Chrome, Samsung Internet and other Android browsers apart', () => {
    expect(detectInstallDevice({ userAgent: ANDROID_CHROME })).toBe('android-chrome');
    expect(detectInstallDevice({ userAgent: SAMSUNG })).toBe('samsung');
    expect(detectInstallDevice({ userAgent: ANDROID_FIREFOX })).toBe('android-other');
  });

  it('a computer is desktop', () => {
    expect(detectInstallDevice({ userAgent: DESKTOP })).toBe('desktop');
  });

  it('puts the right steps first', () => {
    expect(installTabFor('ios-safari')).toBe('iphone');
    expect(installTabFor('ios-other')).toBe('iphone');
    expect(installTabFor('samsung')).toBe('samsung');
    expect(installTabFor('android-chrome')).toBe('android');
    expect(installTabFor('android-other')).toBe('android');
    expect(installTabFor('desktop')).toBe('android');
  });
});

describe('isPhone', () => {
  it('is true for phones only (not tablets, not computers)', () => {
    expect(isPhone({ userAgent: IPHONE_SAFARI })).toBe(true);
    expect(isPhone({ userAgent: ANDROID_CHROME })).toBe(true);
    expect(isPhone({ userAgent: ANDROID_TABLET })).toBe(false);
    expect(isPhone({ userAgent: DESKTOP })).toBe(false);
  });
});

describe('the Accueil card', () => {
  it('shows on a phone in the browser', () => {
    setUa(IPHONE_SAFARI);
    setStandalone(false);
    expect(showsInstallCard()).toBe(true);
  });

  it('is hidden when Mosaid already runs installed (display-mode standalone)', () => {
    setUa(ANDROID_CHROME);
    setStandalone(true);
    expect(showsInstallCard()).toBe(false);
  });

  it('is hidden when the iOS home-screen app runs (navigator.standalone)', () => {
    setUa(IPHONE_SAFARI);
    setStandalone(false);
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    expect(showsInstallCard()).toBe(false);
    delete (navigator as Navigator & { standalone?: boolean }).standalone;
  });

  it('is hidden on a computer', () => {
    setUa(DESKTOP);
    setStandalone(false);
    expect(showsInstallCard()).toBe(false);
  });

  it('stays hidden once closed', () => {
    setUa(ANDROID_CHROME);
    setStandalone(false);
    expect(isCardDismissed()).toBe(false);
    dismissCard();
    expect(isCardDismissed()).toBe(true);
    expect(showsInstallCard()).toBe(false);
  });
});

describe('the browser install prompt', () => {
  it('has nothing to run before the browser offers it', async () => {
    expect(await runInstallPrompt()).toBe('unavailable');
  });

  it('keeps beforeinstallprompt for our button and runs it once', async () => {
    const target = new EventTarget();
    captureInstallPrompt(target as unknown as Window);
    const prompt = vi.fn(() => Promise.resolve());
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(await runInstallPrompt()).toBe('accepted');
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(await runInstallPrompt()).toBe('unavailable');
  });

  it('reports a refusal', async () => {
    const target = new EventTarget();
    captureInstallPrompt(target as unknown as Window);
    target.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: 'dismissed' as const }) }));
    expect(await runInstallPrompt()).toBe('dismissed');
  });
});
