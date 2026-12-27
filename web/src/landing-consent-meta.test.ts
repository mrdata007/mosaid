// The Meta Pixel of the public site (landing/consent.js): nothing from Meta before "Accepter" or after "Refuser", then
// only the events written in the file, with no automatic events and nothing the visitor typed.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const code = readFileSync(resolve(__dirname, '../../landing/consent.js'), 'utf8');
const PIXEL = /META_PIXEL_ID = '([0-9]{5,25})'/.exec(code)?.[1];
const KEY = 'mosaid_cookie_choice';
type W = Window & { fbq?: { queue: ArrayLike<unknown>[] }; _fbq?: unknown; oaiq?: unknown; mosaidTrackLead: (n: string) => void; mosaidTrackTrial: () => void };
const w = window as unknown as W;

const open = (path: string) => {
  document.documentElement.lang = 'fr';
  window.history.replaceState(null, '', path);
  new Function(code)();
};
const scripts = () => [...document.querySelectorAll('script')].map((s) => s.src);
const events = () => (w.fbq ? w.fbq.queue.map((a) => Array.from(a)) : []);
const button = (text: string) => [...document.querySelectorAll('.ck button')].find((b) => b.textContent === text) as HTMLButtonElement;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  delete w.fbq;
  delete w._fbq;
  delete w.oaiq;
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('Meta Pixel in landing/consent.js', () => {
  it('has a pixel id', () => expect(PIXEL).toBeTruthy());

  it('loads nothing and counts nothing before a choice, and after "Refuser"', () => {
    open('/guide-2027/');
    w.mosaidTrackLead('guide-2027');
    w.mosaidTrackTrial();
    expect(scripts()).toEqual([]);
    expect(w.fbq).toBeUndefined();
    button('Refuser').click();
    w.mosaidTrackLead('guide-2027');
    expect(scripts()).toEqual([]);
    expect(w.fbq).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBe('refused');
  });

  it('after "Accepter": automatic events off, then PageView, one Lead and one StartTrial per tab, no personal detail', () => {
    open('/guide-2027/');
    button('Accepter').click();
    expect(scripts()).toContain('https://connect.facebook.net/en_US/fbevents.js');
    w.mosaidTrackLead('guide-2027');
    w.mosaidTrackLead('guide-2027');
    w.mosaidTrackTrial();
    w.mosaidTrackTrial();
    expect(events()).toEqual([
      ['set', 'autoConfig', false, PIXEL],
      ['init', PIXEL],
      ['track', 'PageView'],
      ['track', 'Lead', { content_name: 'guide-2027' }],
      ['track', 'StartTrial'],
    ]);
  });

  it('counts the pack and demo thank-you pages, not the guide one (its form already counted the Lead)', () => {
    localStorage.setItem(KEY, 'accepted');
    const leads = (path: string) => {
      delete w.fbq;
      open(path);
      return events().filter((e) => e[1] === 'Lead').length;
    };
    expect(leads('/pack-btp/merci/')).toBe(1);
    expect(leads('/merci.html')).toBe(1);
    expect(leads('/guide-2027/merci/')).toBe(0);
  });
});
