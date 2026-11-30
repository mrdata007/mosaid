import { afterEach, describe, expect, it, vi } from 'vitest';
import { isIos, isStandalone } from './platform';

const originalUserAgent = navigator.userAgent;
const originalPlatform = navigator.platform;
const originalMaxTouchPoints = navigator.maxTouchPoints;

function setNav(props: { userAgent?: string; platform?: string; maxTouchPoints?: number; standalone?: boolean }) {
  if ('userAgent' in props) {
    Object.defineProperty(navigator, 'userAgent', { value: props.userAgent, configurable: true });
  }
  if ('platform' in props) {
    Object.defineProperty(navigator, 'platform', { value: props.platform, configurable: true });
  }
  if ('maxTouchPoints' in props) {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: props.maxTouchPoints, configurable: true });
  }
  if ('standalone' in props) {
    Object.defineProperty(navigator, 'standalone', { value: props.standalone, configurable: true });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true });
  Object.defineProperty(navigator, 'platform', { value: originalPlatform, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: originalMaxTouchPoints, configurable: true });
  delete (navigator as Navigator & { standalone?: boolean }).standalone;
});

describe('pwa/platform', () => {
  describe('isStandalone', () => {
    it('returns false in normal browser mode', () => {
      vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
      expect(isStandalone()).toBe(false);
    });

    it('returns true when display-mode: standalone matches', () => {
      const mm = vi.fn((q: string) => ({ matches: q === '(display-mode: standalone)' }));
      vi.stubGlobal('matchMedia', mm);
      expect(isStandalone()).toBe(true);
      expect(mm).toHaveBeenCalledWith('(display-mode: standalone)');
    });

    it('returns true when iOS navigator.standalone is true', () => {
      vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
      setNav({ standalone: true });
      expect(isStandalone()).toBe(true);
    });

    it('returns false safely when matchMedia is absent', () => {
      vi.stubGlobal('matchMedia', undefined);
      expect(isStandalone()).toBe(false);
    });
  });

  describe('isIos', () => {
    it('detects iPhone, iPad, iPod', () => {
      setNav({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 });
      expect(isIos()).toBe(true);

      setNav({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 });
      expect(isIos()).toBe(true);

      setNav({ userAgent: 'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)', platform: 'iPod', maxTouchPoints: 5 });
      expect(isIos()).toBe(true);
    });

    it('detects desktop-class iPadOS Safari (MacIntel + touch)', () => {
      setNav({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      });
      expect(isIos()).toBe(true);
    });

    it('returns false for macOS desktop, Android, and Windows', () => {
      setNav({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      });
      expect(isIos()).toBe(false);

      setNav({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
      });
      expect(isIos()).toBe(false);

      setNav({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        platform: 'Win32',
        maxTouchPoints: 0,
      });
      expect(isIos()).toBe(false);
    });
  });
});
