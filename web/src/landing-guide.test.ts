// 1591: the free guide 2027 ad landing pages (landing/guide-2027/ FR + AR, merci/ FR + AR) and their script guide.js.
// Static rules (the site CSP and Ali's rules): no inline script or style, noindex, no tracking script, no CNDP or
// certification wording, no hosting claim, Western digits only, the consent box unticked, every field labelled.
// Behaviour (jsdom, real HTML, real script): utm_* of the address go into the hidden fields, the checks in plain words,
// the POST body, the success state, and the error answers. The site has no test runner of its own.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const LANDING = resolve(__dirname, '../../landing');
const read = (f: string) => readFileSync(join(LANDING, f), 'utf8');
const PAGES = ['guide-2027/index.html', 'guide-2027/ar.html', 'guide-2027/merci/index.html', 'guide-2027/merci/ar.html'] as const;
const FORMS = ['guide-2027/index.html', 'guide-2027/ar.html'] as const;

describe.each(PAGES)('%s: static rules', (page) => {
  const html = read(page);
  const visible = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ');

  it('noindex, no inline script / style / handler, no tracking, no other host but the API', () => {
    expect(html).toMatch(/<meta name="robots" content="noindex">/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+="/);
    expect(html).not.toMatch(/consent\.js|googletagmanager|gtag|fbq|facebook\.net|connect\.facebook|pixel|openai\.com/i);
    for (const m of html.matchAll(/(?:src|href|action)="(https?:\/\/[^"]+)"/g)) {
      expect(m[1]).toMatch(/^https:\/\/(mosaid\.ma\/|api\.mosaid\.ma\/v1\/public\/guide-leads$)/);
    }
  });

  it('never mentions CNDP, a certification or hosting in Morocco; never "Said"; Western digits only', () => {
    expect(visible).not.toMatch(/CNDP|certifi|homologu|hébergé|héberg|استضاف|مستضاف|شهادة|معتمد/i);
    expect(visible).not.toMatch(/\bSaid\b/);
    expect(html).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('every local CSS / JS link carries the asset stamp', () => {
    for (const m of html.matchAll(/(?:href|src)="([^"]+\.(?:css|js)[^"]*)"/g)) expect(m[1]).toMatch(/\?v=[0-9a-f]{8}$/);
  });
});

describe.each(FORMS)('%s: the form', (page) => {
  const html = read(page);

  it('posts to the API, the consent box is unticked and required, every visible field has a label, honeypot hidden', () => {
    expect(html).toContain('action="https://api.mosaid.ma/v1/public/guide-leads" method="post"');
    const consent = /<input id="g-consent"[^>]*>/.exec(html)![0];
    expect(consent).not.toMatch(/\schecked/);
    expect(consent).toMatch(/\srequired/);
    for (const id of ['g-prenom', 'g-email', 'g-secteur', 'g-consent']) expect(html).toContain(`for="${id}"`);
    expect(html).toMatch(/<div class="hp" aria-hidden="true">\s*<label>[^<]*<input name="site_web" tabindex="-1"/);
    const sectors = [...html.matchAll(/<option value="([a-z]+)">/g)].map((m) => m[1]);
    expect(sectors).toEqual(['btp', 'atelier', 'negoce', 'marches', 'autre']);
  });

  it('says what Ali asked, word for word', () => {
    if (page.endsWith('ar.html')) {
      expect(html).toContain('نعم، أريد التوصل بالدليل وبالنشرة الأسبوعية لـ Mosaid. يمكنني إلغاء الاشتراك في أي وقت.');
      expect(html).toContain('النسخة الحالية من الدليل بالفرنسية');
    } else {
      expect(html).toContain('Le guide 2027 du dirigeant de PME marocaine');
      expect(html).toContain('Oui, je veux recevoir le guide et la newsletter hebdomadaire de Mosaid. Je peux me désinscrire à tout moment.');
      expect(html).toContain('Recevoir le guide gratuit');
      expect(html).toContain('Vérifiez votre boîte e-mail');
      expect(html).toMatch(/cliquez sur le lien de confirmation pour recevoir le guide/i);
      expect(html).toMatch(/spam/);
    }
  });
});

describe.each(['guide-2027/merci/index.html', 'guide-2027/merci/ar.html'] as const)('%s', (page) => {
  it('links the PDF and the 7-day trial', () => {
    const html = read(page);
    expect(html).toContain('href="/guide-2027-fr.pdf"');
    expect(html).toMatch(/href="\.\.\/\.\.\/inscription\/(ar\.html)?\?source=guide-2027"/);
  });
});

function mount(page: (typeof FORMS)[number], search: string) {
  const html = read(page);
  const main = /<main[\s\S]*?<\/main>/.exec(html)![0];
  document.documentElement.lang = page.endsWith('ar.html') ? 'ar' : 'fr';
  document.body.innerHTML = main;
  window.history.replaceState(null, '', `/${page.replace('index.html', '')}${search}`);
  new Function(read('guide-2027/guide.js'))();
  return document.getElementById('gd-form') as HTMLFormElement;
}
const val = (form: HTMLFormElement, name: string) => (form.querySelector(`[name="${name}"]`) as HTMLInputElement).value;
const set = (form: HTMLFormElement, name: string, value: string) => {
  (form.querySelector(`[name="${name}"]`) as HTMLInputElement).value = value;
};
const fill = (form: HTMLFormElement) => {
  set(form, 'prenom', ' Salma ');
  set(form, 'email', 'Salma@Exemple-Test.MA');
  (form.querySelector('[name="secteur"]') as HTMLSelectElement).value = 'atelier';
  (form.querySelector('#g-consent') as HTMLInputElement).checked = true;
};
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
const reply = (status: number, body: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

describe.each(FORMS)('guide.js on %s', (page) => {
  const lang = page.endsWith('ar.html') ? 'ar' : 'fr';

  it('copies utm_* and source of the address into the hidden fields (cut, control characters dropped)', () => {
    vi.stubGlobal('fetch', vi.fn());
    const form = mount(page, `?utm_source=facebook&utm_medium=paid&utm_campaign=${'c'.repeat(150)}&utm_content=a%0Ab&source=meta-btp`);
    expect(val(form, 'utm_source')).toBe('facebook');
    expect(val(form, 'utm_medium')).toBe('paid');
    expect(val(form, 'utm_campaign')).toHaveLength(100);
    expect(val(form, 'utm_content')).toBe('a b');
    expect(val(form, 'source')).toBe('meta-btp');
  });

  it('empty form: nothing sent, each field says what to do, focus on the first', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '');
    submit(form);
    expect(fetch).not.toHaveBeenCalled();
    for (const f of ['prenom', 'email', 'secteur', 'consentement']) {
      expect(document.getElementById(`err-${f}`)!.textContent).not.toBe('');
      expect(form.querySelector(`[name="${f}"]`)!.getAttribute('aria-invalid')).toBe('true');
    }
    expect(document.activeElement).toBe(form.querySelector('[name="prenom"]'));
  });

  it('posts form-urlencoded without cookies; success hides the form and shows "check your inbox"', async () => {
    const fetch = vi.fn(async (_u: string, _i: RequestInit) => reply(200, { ok: true, status: 'pending' }));
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '?utm_source=instagram&utm_campaign=guide-atelier');
    fill(form);
    submit(form);
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.mosaid.ma/v1/public/guide-leads');
    expect(init.credentials).toBe('omit');
    expect((init.headers as Record<string, string>).accept).toBe('application/json');
    const body = Object.fromEntries(new URLSearchParams(String(init.body)));
    expect(body).toEqual({
      prenom: 'Salma',
      email: 'salma@exemple-test.ma',
      secteur: 'atelier',
      langue: lang,
      consentement: 'oui',
      site_web: '',
      js: '1',
      source: 'guide-2027',
      utm_source: 'instagram',
      utm_campaign: 'guide-atelier',
    });
    const done = document.getElementById('gd-done')!;
    expect(done.hidden).toBe(false);
    expect(document.activeElement).toBe(done);
  });

  it('API errors in plain words: bad fields, too many tries, form off, server down', async () => {
    const form = mount(page, '');
    const msg = document.getElementById('gd-msg')!;
    const cases: [ReturnType<typeof reply> | Error, (m: string) => void][] = [
      [reply(400, { code: 'invalid_input', fields: ['email'] }), () => expect(document.getElementById('err-email')!.textContent).not.toBe('')],
      [reply(429, { code: 'rate_limited' }), (m) => expect(m).toMatch(lang === 'ar' ? /ساعة/ : /une heure/)],
      [reply(404, { code: 'not_found' }), (m) => expect(m).toContain('contact@mosaid.ma')],
      [new Error('offline'), (m) => expect(m).not.toBe('')],
    ];
    for (const [answer, check] of cases) {
      vi.stubGlobal('fetch', vi.fn(async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      }));
      fill(form);
      msg.textContent = '';
      submit(form);
      await vi.waitFor(() => expect(msg.classList.contains('is-bad')).toBe(true));
      check(msg.textContent ?? '');
      expect(form.hidden).toBe(false);
      expect((document.getElementById('gd-submit') as HTMLButtonElement).disabled).toBe(false);
    }
  });
});
