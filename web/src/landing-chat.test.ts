// The public site's step-by-step demo request (landing/form.js "chat intake"): one question at a time, FR + AR,
// skip-logic, a summary with "Modifier", answers kept in sessionStorage, then ONE post that the API accepts
// (api/src/public/demo-request.ts DemoRequestSchema is strict: an unknown field is refused; mirrored by apiRefuses below).
// The site has no test runner of its own: this jsdom test loads the real HTML and the real form.js, with html.js set the
// way the page's <head> snippet sets it.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const LANDING = resolve(__dirname, '../../landing');
const read = (f: string) => readFileSync(join(LANDING, f), 'utf8');

type Page = 'demo.html' | 'ar-demo.html' | 'index.html';
const assign = vi.fn();

/** The API's rules for the body (DemoRequestSchema, 1360), mirrored: the refused fields (empty list = accepted). */
function apiRefuses(d: Record<string, string>): string[] {
  const bad: string[] = [];
  const allowed = ['prenom', 'nom', 'email', 'taille', 'entreprise', 'ice', 'role', 'source', 'telephone', 'ville', 'metier', 'tva', 'langue', 'depart', 'import_depuis', 'gerant', 'installe_seul', 'installateur_nom', 'installateur_tel', 'site_web', 'js'];
  for (const k of Object.keys(d)) if (!allowed.includes(k)) bad.push(`unknown:${k}`);
  const len = (k: string, min: number, max: number) => { const v = (d[k] ?? '').trim(); if (v.length < min || v.length > max) bad.push(k); };
  len('prenom', 1, 80); len('nom', 1, 80); len('entreprise', 2, 160);
  if (!/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/.test((d.email ?? '').trim().toLowerCase())) bad.push('email');
  if (!['1-10', '11-50', '51-200', '200+'].includes(d.taille ?? '')) bad.push('taille');
  if (!/^[0-9]{15}$/.test(d.ice ?? '')) bad.push('ice');
  const phone = (k: string) => { const v = d[k]; if (v !== undefined && v !== '' && !/^\+[1-9][0-9]{7,14}$/.test(v)) bad.push(k); };
  phone('telephone'); phone('installateur_tel');
  const oneOf = (k: string, vals: string[]) => { if (d[k] !== undefined && d[k] !== '' && !vals.includes(d[k])) bad.push(k); };
  oneOf('metier', ['negoce', 'btp', 'atelier', 'services', 'autre']); oneOf('langue', ['fr', 'ar']); oneOf('depart', ['zero', 'import']);
  oneOf('tva', ['oui', 'non']); oneOf('gerant', ['oui', 'non']); oneOf('installe_seul', ['oui', 'non']);
  const control = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`);
  for (const k of ['ville', 'import_depuis', 'installateur_nom']) if (control.test(d[k] ?? '')) bad.push(k);
  const second = d.installateur_nom !== undefined || d.installateur_tel !== undefined;
  if (d.installe_seul !== 'non' && second) bad.push('installe_seul');
  if (d.installe_seul === 'non' && (!d.installateur_nom || !d.installateur_tel)) bad.push('installateur');
  if (d.installateur_tel && d.installateur_tel === d.telephone) bad.push('installateur_tel');
  if (d.import_depuis !== undefined && d.depart !== 'import') bad.push('import_depuis');
  return bad;
}

function mount(page: Page) {
  const html = read(page);
  const form = /<form[^>]*data-demo-form[\s\S]*?<\/form>/.exec(html)![0];
  document.documentElement.lang = page.startsWith('ar') ? 'ar' : 'fr';
  document.documentElement.classList.add('js');
  document.body.innerHTML = form;
  vi.stubGlobal('location', { pathname: `/${page}`, search: '', hostname: 'mosaid.ma', assign });
  new Function(read('form.js'))(); // the real script, run as the page runs it
  return document.querySelector('form[data-demo-form]') as HTMLFormElement;
}
const q = () => document.getElementById('chat-q')?.textContent ?? '';
const count = () => document.querySelector('.chat__count')?.textContent ?? '';
const tick = () => vi.advanceTimersByTime(400); // the 250 ms double-tap guard
/** Type into the current text step (each field in order) and press Enter in the last one. */
function type(...values: string[]) {
  const inputs = [...document.querySelectorAll<HTMLInputElement>('.chat__step input')];
  expect(inputs.length).toBe(values.length);
  inputs.forEach((inp, i) => {
    inp.value = values[i]!;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  inputs[inputs.length - 1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}
function pick(label: string) {
  tick();
  const b = [...document.querySelectorAll<HTMLButtonElement>('.chat__chip')].find((x) => x.textContent === label);
  expect(b, `chip "${label}"`).toBeTruthy();
  b!.click();
}
const err = () => [...document.querySelectorAll('.chat__step .err')].map((e) => e.textContent).join('|');
const bodyOf = (fetch: ReturnType<typeof vi.fn>) =>
  new URLSearchParams(String((fetch.mock.calls[0] as unknown as [string, { body: URLSearchParams }])[1].body));
const SUMMARY_FR = 'Tout est bon ? Vérifiez votre demande avant de l’envoyer.';

const FR = {
  entreprise: 'Exemple Travaux SARL', ice: '001 234 567 000 089', ville: 'Casablanca', metier: 'BTP', taille: '11 à 50', tva: 'Oui',
  names: ['Salma', 'Bennani'], role: 'Gérante', gerant: 'Oui', tel: '06 12 34 56 78', email: 'Salma@Exemple.ma', langue: 'Français',
};
function answerCommon(f: typeof FR) {
  type(f.entreprise);
  type(f.ice);
  type(f.ville);
  pick(f.metier);
  pick(f.taille);
  pick(f.tva);
  type(...f.names);
  type(f.role);
  pick(f.gerant);
  type(f.tel);
  type(f.email);
  pick(f.langue);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  sessionStorage.clear();
  assign.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  document.documentElement.classList.remove('js');
});

describe('chat intake', () => {
  it('asks one question at a time, in order, with a progress count and no Back on the first one', () => {
    mount('demo.html');
    expect(q()).toBe('Comment s’appelle votre entreprise ?');
    expect(count()).toBe('1 / 14');
    expect((document.querySelector('.chat__back') as HTMLElement).hidden).toBe(true);
    expect(document.querySelectorAll('.chat__step input').length).toBe(1); // one question = one control
    type('Exemple Travaux SARL');
    expect(q()).toBe('Quel est l’ICE de l’entreprise ?');
    expect(count()).toBe('2 / 14');
    expect((document.querySelector('.chat__back') as HTMLElement).hidden).toBe(false);
    expect(document.querySelector('.chat__log')!.textContent).toContain('Exemple Travaux SARL');
    // the plain form stays in the page for the honeypot and the no-JS case
    expect(document.querySelector('input[name="site_web"]')).toBeTruthy();
    expect(document.querySelector('form.form--chat')).toBeTruthy();
  });

  it('refuses what the API refuses, with the message under the field and the focus on it', () => {
    mount('demo.html');
    type('   ');
    expect(err()).toBe('Champ obligatoire.');
    expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');
    type('A');
    expect(err()).toBe('2 caractères minimum.');
    type('Exemple Travaux SARL');
    type('12345678901234'); // 14 digits
    expect(err()).toContain('15 chiffres');
    type('001234567000089');
    expect(q()).toBe('Dans quelle ville se trouve l’entreprise ?');
  });

  it('FR: skip-logic (zero data, installs himself) -> summary -> one post the API accepts', async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, status: 'received' }) }));
    vi.stubGlobal('fetch', fetch);
    mount('demo.html');
    answerCommon(FR);
    expect(q()).toBe('Démarrez-vous de zéro, ou avez-vous déjà des données à reprendre ?');
    pick('Je démarre de zéro');
    expect(q()).toBe('Qui va installer Mosaid ?'); // "which software" skipped
    pick('Moi-même');
    expect(q()).toBe(SUMMARY_FR);
    expect(document.querySelectorAll('.chat__sum li').length).toBe(14);
    expect(document.querySelector('.chat__sum')!.textContent).toContain('+212612345678');
    expect((document.querySelector('.chat__prog') as HTMLProgressElement).value).toBe(14);
    (document.querySelector('.chat__send') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const body = bodyOf(fetch);
    expect(Object.fromEntries(body)).toEqual({
      prenom: 'Salma', nom: 'Bennani', email: 'Salma@Exemple.ma', taille: '11-50', entreprise: 'Exemple Travaux SARL', role: 'Gérante',
      ice: '001234567000089', telephone: '+212612345678', ville: 'Casablanca', metier: 'btp', tva: 'oui', langue: 'fr', depart: 'zero',
      gerant: 'oui', installe_seul: 'oui', source: 'page: /demo.html', site_web: '', js: '1',
    });
    expect(apiRefuses(Object.fromEntries(body))).toEqual([]);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/merci.html'));
    expect(sessionStorage.getItem('mosaid-demo-chat-v1')).toBeNull(); // answers dropped once sent
  });

  it('AR: Arabic labels, import + someone else installs', async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, status: 'received' }) }));
    vi.stubGlobal('fetch', fetch);
    mount('ar-demo.html');
    expect(q()).toBe('ما اسم مقاولتك؟');
    answerCommon({
      entreprise: 'شركة الأطلس', ice: '001234567000089', ville: 'الدار البيضاء', metier: 'الورشة والتصنيع', taille: 'من 51 إلى 200', tva: 'لا',
      names: ['سلمى', 'بناني'], role: 'محاسبة', gerant: 'لا', tel: '06 12 34 56 78', email: 'salma@exemple.ma', langue: 'العربية',
    });
    pick('لدي معطيات سابقة');
    expect(q()).toBe('ما هو البرنامج أو الملف الذي تستعمله اليوم؟');
    type('Excel');
    pick('شخص آخر');
    expect(q()).toBe('من هو هذا الشخص؟');
    type('كريم', '06 12 34 56 78'); // same number as the requester
    expect(err()).toContain('هذا رقمك');
    type('كريم', '07 11 22 33 44');
    expect(q()).toBe('هل كل شيء صحيح؟ راجع طلبك قبل إرساله.');
    expect(document.querySelectorAll('.chat__sum li').length).toBe(16);
    (document.querySelector('.chat__send') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const body = bodyOf(fetch);
    expect(body.get('ice')).toBe('001234567000089');
    expect(body.get('telephone')).toBe('+212612345678');
    expect(body.get('installateur_tel')).toBe('+212711223344');
    expect(body.get('installe_seul')).toBe('non');
    expect(body.get('depart')).toBe('import');
    expect(body.get('import_depuis')).toBe('Excel');
    expect(body.get('metier')).toBe('atelier');
    expect(body.get('langue')).toBe('ar');
    expect(apiRefuses(Object.fromEntries(body))).toEqual([]);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/ar-merci.html'));
  });

  it('paper users: one tap on "Papier / aucun logiciel" answers the software question (FR + AR)', () => {
    mount('demo.html');
    answerCommon(FR);
    pick('J’ai déjà des données');
    tick();
    (document.querySelector('.chat__quick') as HTMLButtonElement).click();
    tick();
    pick('Moi-même');
    expect(q()).toBe(SUMMARY_FR);
    expect(document.querySelector('.chat__sum')!.textContent).toContain('Papier / aucun logiciel');
    document.body.innerHTML = '';
    sessionStorage.clear();
    mount('ar-demo.html');
    expect(q()).toBe('ما اسم مقاولتك؟');
    type('شركة');
    type('001234567000089');
    type('الدار البيضاء');
    pick('التجارة والتوزيع');
    pick('من 1 إلى 10');
    pick('نعم');
    type('سلمى', 'بناني');
    type('مسيّرة');
    pick('نعم');
    type('0612345678');
    type('s@exemple.ma');
    pick('العربية');
    pick('لدي معطيات سابقة');
    expect((document.querySelector('.chat__quick') as HTMLButtonElement).textContent).toBe('ورقي / بدون برنامج');
  });

  it('"Modifier" jumps to the question, a changed branch asks its extra question, then back to the summary', () => {
    mount('demo.html');
    answerCommon(FR);
    pick('Je démarre de zéro');
    pick('Moi-même');
    expect(document.querySelectorAll('.chat__sum li').length).toBe(14);
    const edit = (label: string) => (document.querySelector(`.chat__edit[aria-label="Modifier : ${label}"]`) as HTMLButtonElement).click();
    edit('Ville');
    expect(q()).toBe('Dans quelle ville se trouve l’entreprise ?');
    expect((document.getElementById('cf-ville') as HTMLInputElement).value).toBe('Casablanca');
    type('Fès');
    expect(q()).toBe(SUMMARY_FR); // straight back
    expect(document.querySelector('.chat__sum')!.textContent).toContain('Fès');
    edit('Démarrage');
    pick('J’ai déjà des données');
    expect(q()).toBe('Quel logiciel ou quel fichier utilisez-vous aujourd’hui ?'); // the new question comes first
    expect(count()).toBe('14 / 15');
    type('Sage');
    expect(q()).toBe(SUMMARY_FR);
    expect(document.querySelectorAll('.chat__sum li').length).toBe(15);
    // Back from an edited question returns to the summary
    edit('Rôle');
    (document.querySelector('.chat__back') as HTMLButtonElement).click();
    expect(q()).toBe(SUMMARY_FR);
  });

  it('Back keeps the answers; a reload (new mount, same tab) resumes at the same question with the answers', () => {
    mount('demo.html');
    type('Exemple Travaux SARL');
    type('001234567000089');
    type('Casa');
    expect(q()).toBe('Quel est le métier principal de l’entreprise ?');
    (document.querySelector('.chat__back') as HTMLButtonElement).click();
    const inp = document.getElementById('cf-ville') as HTMLInputElement;
    expect(inp.value).toBe('Casa');
    inp.value = 'Casablanca'; // typed, "Continuer" not pressed yet
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.body.innerHTML = ''; // the page is reloaded: a new script run on the same tab
    mount('demo.html');
    expect(q()).toBe('Dans quelle ville se trouve l’entreprise ?');
    expect((document.getElementById('cf-ville') as HTMLInputElement).value).toBe('Casablanca');
    expect(document.querySelector('.chat__log')!.textContent).toContain('001234567000089');
  });

  it('a 400 from the API sends the visitor back to the question it names; a network error keeps the answers and offers e-mail + WhatsApp', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ code: 'invalid_input', fields: ['email'] }) })
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    mount('demo.html');
    answerCommon(FR);
    pick('Je démarre de zéro');
    pick('Moi-même');
    (document.querySelector('.chat__send') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(q()).toBe('Quel est votre e-mail professionnel ?'));
    expect(document.querySelector('.chat__msg')!.textContent).toContain('corriger');
    type('salma@exemple.ma');
    (document.querySelector('.chat__send') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('.form__fallback')).toBeTruthy());
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.form__fallback a')].map((a) => a.getAttribute('href')!);
    expect(links[0]).toMatch(/^mailto:contact@mosaid\.ma\?/);
    expect(decodeURIComponent(links[0]!)).toContain('Entreprise : Exemple Travaux SARL');
    expect(links[1]).toContain('wa.me/212660904166');
    expect(document.querySelector('.chat__sum')).toBeTruthy(); // still on the summary, answers intact
  });

  it('builds on the home page dialog too (every page uses the same form.js)', () => {
    mount('index.html');
    expect(q()).toBe('Comment s’appelle votre entreprise ?');
  });
});
