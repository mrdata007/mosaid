// 1610: the free guide 2027 ad landing pages (landing/guide-2027/ FR + AR, merci/ FR + AR) and their script guide.js.
// Static rules (the site CSP and Ali's rules): no inline script or style, noindex, no tracking tag in the HTML (the form
// pages load consent.js, which asks first; the merci pages do not), no CNDP or certification wording, no hosting claim,
// Western digits only, the consent box unticked, every field labelled.
// Behaviour (jsdom, real HTML, real script): utm_* of the address go into the hidden fields, the checks in plain words,
// the POST body, the success state, and the error answers. The site has no test runner of its own.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    expect(html).not.toMatch(/googletagmanager|gtag|fbq|facebook\.net|connect\.facebook|pixel|openai\.com/i);
    // Measurement only through consent.js: nothing loads before "Accepter", and the choice can be changed from the footer.
    const form = (FORMS as readonly string[]).includes(page);
    expect(/<script src="\.\.\/consent\.js\?v=[0-9a-f]{8}" defer><\/script>/.test(html)).toBe(form);
    expect(/<button type="button" class="ck__m" data-ck-open>/.test(html)).toBe(form);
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

describe.each([
  ['guide-2027/index.html', 'fr_FR', 'https://mosaid.ma/guide-2027/', 'og-guide-2027.png', 'Le guide 2027 du dirigeant de PME marocaine, gratuit'],
  ['guide-2027/ar.html', 'ar_MA', 'https://mosaid.ma/guide-2027/ar.html', 'og-guide-2027-ar.png', 'دليل 2027 لمسيّر المقاولة الصغرى والمتوسطة بالمغرب، مجاناً'],
] as const)('%s: share preview (Open Graph)', (page, locale, url, image, title) => {
  const html = read(page);
  const meta = (key: string) => new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`).exec(html)?.[1];

  it('has the Open Graph and Twitter tags with an absolute same-site image', () => {
    expect(meta('og:type')).toBe('website');
    expect(meta('og:url')).toBe(url);
    expect(meta('og:title')).toBe(title);
    expect(meta('og:description')).toMatch(/PDF/);
    expect(meta('og:image')).toBe(`https://mosaid.ma/guide-2027/${image}`);
    expect(meta('og:image:width')).toBe('1200');
    expect(meta('og:image:height')).toBe('627');
    expect(meta('og:locale')).toBe(locale);
    expect(meta('twitter:card')).toBe('summary_large_image');
  });

  it('the image exists in landing/guide-2027/, is a 1200x627 PNG under 300 KB', () => {
    const file = join(LANDING, 'guide-2027', image);
    const buf = readFileSync(file);
    expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([1200, 627]);
    expect(statSync(file).size).toBeLessThan(300 * 1024);
  });
});

it('the thanks pages carry no share preview (not meant to be shared)', () => {
  for (const p of ['guide-2027/merci/index.html', 'guide-2027/merci/ar.html']) expect(read(p)).not.toMatch(/og:|twitter:/);
});

describe.each(['guide-2027/merci/index.html', 'guide-2027/merci/ar.html'] as const)('%s', (page) => {
  it('links the PDF and the 7-day trial', () => {
    const html = read(page);
    expect(html).toContain('href="/guide-2027-fr.pdf"');
    if (page.endsWith('ar.html')) expect(html).toContain('النسخة الحالية من الدليل بالفرنسية، والنسخة العربية في الطريق.');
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
const reply = (status: number, body: unknown = {}) => {
  const r = { ok: status >= 200 && status < 300, status, json: async () => body, clone: () => r };
  return r;
};
const TOKEN_URL = 'https://api.mosaid.ma/v1/public/guide-leads/token';
const POST_URL = 'https://api.mosaid.ma/v1/public/guide-leads';
/** fetch stub: the token route answers a new token each time (or `token`), the form route `answers` in turn (last repeats). */
function api(answers: (ReturnType<typeof reply> | Error)[], token: ReturnType<typeof reply> | Error | null = null) {
  let n = 0;
  let k = 0;
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === TOKEN_URL) {
      if (token instanceof Error) throw token;
      k += 1;
      return token ?? reply(200, { token: `tok-${k}` });
    }
    const a = answers[Math.min(n, answers.length - 1)]!;
    n += 1;
    if (a instanceof Error) throw a;
    return a;
  });
}
const posts = (f: ReturnType<typeof api>) => f.mock.calls.filter((c) => c[0] === POST_URL).map((c) => Object.fromEntries(new URLSearchParams(String(c[1]!.body))));

let fakeNow = 1_700_000_000_000;
beforeEach(() => {
  // each read of the clock moves 5 s: the script's 3-second token wait never really sleeps in these tests
  vi.spyOn(Date, 'now').mockImplementation(() => (fakeNow += 5_000));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

describe.each(FORMS)('guide.js on %s', (page) => {
  const lang = page.endsWith('ar.html') ? 'ar' : 'fr';

  it('copies utm_* and source of the address into the hidden fields (cut, control characters dropped)', () => {
    vi.stubGlobal('fetch', api([reply(200)]));
    const form = mount(page, `?utm_source=facebook&utm_medium=paid&utm_campaign=${'c'.repeat(150)}&utm_content=a%0Ab&source=meta-btp`);
    expect(val(form, 'utm_source')).toBe('facebook');
    expect(val(form, 'utm_medium')).toBe('paid');
    expect(val(form, 'utm_campaign')).toHaveLength(100);
    expect(val(form, 'utm_content')).toBe('a b');
    expect(val(form, 'source')).toBe('meta-btp');
  });

  it('empty form: nothing posted, each field says what to do, focus on the first', () => {
    const fetch = api([reply(200)]);
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '');
    submit(form);
    expect(posts(fetch)).toHaveLength(0);
    for (const f of ['prenom', 'email', 'secteur', 'consentement']) {
      expect(document.getElementById(`err-${f}`)!.textContent).not.toBe('');
      expect(form.querySelector(`[name="${f}"]`)!.getAttribute('aria-invalid')).toBe('true');
    }
    expect(document.activeElement).toBe(form.querySelector('[name="prenom"]'));
  });

  it.each(['Cliquez http://evil.example', 'Salma 2', 'www.evil.ma', 'x'.repeat(41)])('first name %j refused before sending', (bad) => {
    const fetch = api([reply(200)]);
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '');
    fill(form);
    set(form, 'prenom', bad);
    submit(form);
    expect(posts(fetch)).toHaveLength(0);
    expect(document.getElementById('err-prenom')!.textContent).not.toBe('');
  });

  it('gets a token when the page opens, posts it as jeton (form-urlencoded, no cookies); success shows "check your inbox"', async () => {
    const fetch = api([reply(200, { ok: true, status: 'pending' })]);
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '?utm_source=instagram&utm_campaign=guide-atelier');
    expect(fetch.mock.calls[0]![0]).toBe(TOKEN_URL);
    fill(form);
    set(form, 'prenom', lang === 'ar' ? ' سلمى ' : ' Salma ');
    submit(form);
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    const call = fetch.mock.calls.find((c) => c[0] === POST_URL)!;
    expect(call[1]!.credentials).toBe('omit');
    expect((call[1]!.headers as Record<string, string>).accept).toBe('application/json');
    expect(posts(fetch)[0]).toEqual({
      prenom: lang === 'ar' ? 'سلمى' : 'Salma',
      email: 'salma@exemple-test.ma',
      secteur: 'atelier',
      langue: lang,
      consentement: 'oui',
      site_web: '',
      js: '1',
      source: 'guide-2027',
      utm_source: 'instagram',
      utm_campaign: 'guide-atelier',
      jeton: 'tok-1',
    });
    const done = document.getElementById('gd-done')!;
    expect(done.hidden).toBe(false);
    expect(document.activeElement).toBe(done);
  });

  it('counts one Lead when the form is accepted, without any typed detail; none when it is refused', async () => {
    const lead = vi.fn();
    vi.stubGlobal('mosaidTrackLead', lead);
    vi.stubGlobal('fetch', api([reply(400, { code: 'invalid_input', fields: ['email'] }), reply(200, { ok: true })]));
    const form = mount(page, '');
    fill(form);
    submit(form);
    await vi.waitFor(() => expect(document.getElementById('err-email')!.textContent).not.toBe(''));
    expect(lead).not.toHaveBeenCalled();
    submit(form);
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    expect(lead.mock.calls).toEqual([['guide-2027']]);
  });

  it('token refused (form_expired): a new token and ONE more try; twice refused -> "reload the page"', async () => {
    const ok = api([reply(400, { code: 'form_expired' }), reply(200, { ok: true })]);
    vi.stubGlobal('fetch', ok);
    let form = mount(page, '');
    fill(form);
    submit(form);
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    expect(posts(ok).map((b) => b.jeton)).toEqual(['tok-1', 'tok-2']);

    document.body.innerHTML = '';
    const ko = api([reply(400, { code: 'form_expired' })]);
    vi.stubGlobal('fetch', ko);
    form = mount(page, '');
    fill(form);
    submit(form);
    const msg = document.getElementById('gd-msg')!;
    await vi.waitFor(() => expect(msg.classList.contains('is-bad')).toBe(true));
    expect(posts(ko)).toHaveLength(2);
    expect(msg.textContent).toMatch(lang === 'ar' ? /تحميلها/ : /Rechargez/);
  });

  it('API errors in plain words: bad fields, too many tries, form off, server down', async () => {
    const cases: [ReturnType<typeof api>, (m: string) => void][] = [
      [api([reply(400, { code: 'invalid_input', fields: ['email'] })]), () => expect(document.getElementById('err-email')!.textContent).not.toBe('')],
      [api([reply(429, { code: 'rate_limited' })]), (m) => expect(m).toMatch(lang === 'ar' ? /ساعة/ : /une heure/)],
      [api([reply(200)], reply(404, { code: 'not_found' })), (m) => expect(m).toContain('contact@mosaid.ma')],
      [api([new Error('offline')], new Error('offline')), (m) => expect(m).not.toBe('')],
    ];
    for (const [fetch, check] of cases) {
      document.body.innerHTML = '';
      vi.stubGlobal('fetch', fetch);
      const form = mount(page, '');
      const msg = document.getElementById('gd-msg')!;
      fill(form);
      submit(form);
      await vi.waitFor(() => expect(msg.classList.contains('is-bad')).toBe(true));
      check(msg.textContent ?? '');
      expect(form.hidden).toBe(false);
      expect((document.getElementById('gd-submit') as HTMLButtonElement).disabled).toBe(false);
    }
  });
});
