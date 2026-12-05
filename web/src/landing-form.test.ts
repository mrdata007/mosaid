// 1360: the public site's "Demander une démo" form (landing/) asks a REQUIRED phone / WhatsApp number, FR and AR, on
// every page that posts to the demo-request API (the no-JavaScript post carries it too, as a named field), and
// landing/form.js checks it with the API's rule (contract adminPhone: 06…/05…/07…, 00…, +…, Arabic-Indic digits)
// and sends it normalised (+212…) with the page language. The site has no test runner of its own: this jsdom test
// loads the real HTML and the real form.js.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const LANDING = resolve(__dirname, '../../landing');
const read = (f: string) => readFileSync(join(LANDING, f), 'utf8');
const pages = (dir = ''): string[] =>
  readdirSync(join(LANDING, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (dir === '' && e.name === 'articles' ? pages('articles') : []) : e.name.endsWith('.html') ? [join(dir, e.name)] : [],
  );

describe('every demo form asks a required phone (FR + AR)', () => {
  const withForm = pages().filter((f) => read(f).includes('/v1/public/demo-request'));

  it('finds the forms', () => {
    expect(withForm.length).toBeGreaterThan(20);
  });

  it.each(withForm)('%s', (file) => {
    const html = read(file);
    const input = /<input[^>]*name="telephone"[^>]*>/.exec(html)?.[0] ?? '';
    expect(input).toContain('required');
    expect(input).toContain('type="tel"');
    const ar = /<html[^>]*lang="ar"/.test(html);
    expect(html).toContain(ar ? 'الهاتف (واتساب)' : 'Téléphone (WhatsApp)');
  });
});

function mount(page: 'index.html' | 'ar.html') {
  const html = read(page);
  const form = /<form[^>]*data-demo-form[\s\S]*?<\/form>/.exec(html)![0];
  document.documentElement.lang = page === 'ar.html' ? 'ar' : 'fr';
  document.body.innerHTML = form;
  // the real script, run as the page runs it
  new Function(read('form.js'))();
  return document.querySelector('form[data-demo-form]') as HTMLFormElement;
}
const set = (form: HTMLFormElement, name: string, value: string) => {
  const el = form.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLSelectElement;
  el.value = value;
};
function fillRest(form: HTMLFormElement) {
  set(form, 'prenom', 'Salma');
  set(form, 'nom', 'Bennani');
  set(form, 'email', 'salma@exemple.test');
  set(form, 'entreprise', 'Exemple Travaux SARL');
  set(form, 'taille', '11-50');
  set(form, 'ice', '001234567000089');
}
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe.each([
  ['index.html', 'fr', 'Champ obligatoire.', 'Numéro invalide'],
  ['ar.html', 'ar', 'هذا الحقل إلزامي.', 'رقم غير صحيح'],
] as const)('form.js on %s', (page, lang, requiredMsg, badMsg) => {
  it('an empty or bad phone blocks the send with the message; a good one (Arabic-Indic digits too) is sent as +212 with the language', async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, status: 'already_received' }) }));
    vi.stubGlobal('fetch', fetch);
    const form = mount(page);
    fillRest(form);
    const tel = form.querySelector('[name="telephone"]') as HTMLInputElement;
    const err = () => document.getElementById(tel.getAttribute('aria-describedby')!)!.textContent;

    submit(form);
    expect(fetch).not.toHaveBeenCalled();
    expect(err()).toBe(requiredMsg);
    expect(tel.getAttribute('aria-invalid')).toBe('true');

    set(form, 'telephone', '12 34');
    submit(form);
    expect(fetch).not.toHaveBeenCalled();
    expect(err()).toContain(badMsg);

    set(form, 'telephone', '٠٦ ١٢ ٣٤ ٥٦ ٧٨');
    submit(form);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const body = new URLSearchParams(String((fetch.mock.calls[0] as unknown as [string, { body: URLSearchParams }])[1].body));
    expect(body.get('telephone')).toBe('+212612345678');
    expect(body.get('langue')).toBe(lang);
    expect(body.get('ice')).toBe('001234567000089');
  });
});
