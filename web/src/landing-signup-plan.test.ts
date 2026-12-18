// 1574: the public sign-up form (landing/inscription/, FR + AR) asks the plan of the trial ("Formule": Basic / Pro /
// Marchés, Pro checked). Each card repeats the pricing page word for word (name, monthly HT price, the "who" line, its
// items); the pricing page's "Essai gratuit" buttons pass ?formule=; landing/inscription/signup.js pre-selects it (an
// unknown value leaves Pro) and sends formule=. The site has no test runner of its own: jsdom, real HTML, real script.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const LANDING = resolve(__dirname, '../../landing');
const read = (f: string) => readFileSync(join(LANDING, f), 'utf8');
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const PLANS = ['basic', 'pro', 'marches'] as const;

/** The pricing page's card of one plan: name, monthly number + unit, who line, caps and features (plain text). */
function pricingCard(page: string, plan: (typeof PLANS)[number]) {
  const html = read(page);
  const card = new RegExp(`<article class="plan[^"]*" aria-labelledby="plan-${plan}">([\\s\\S]*?)</article>`).exec(html)![1]!;
  const monthly = /<p class="plan__row price-row is-m"><span class="plan__num">([\s\S]*?)<\/span><span class="plan__unit">([\s\S]*?)<\/span>/.exec(card)!;
  return {
    name: text(/<h3 class="plan__name"[^>]*>([\s\S]*?)<\/h3>/.exec(card)![1]!),
    num: text(monthly[1]!),
    unit: text(monthly[2]!),
    who: text(/<p class="plan__who">([\s\S]*?)<\/p>/.exec(card)![1]!),
    items: [...card.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => text(m[1]!)),
    button: /class="btn btn--lg btn--(?:dark|primary) plan__btn" href="([^"]+)"/.exec(card)![1]!,
  };
}

describe.each([
  ['inscription/index.html', 'tarifs.html', 'inscription/'],
  ['inscription/ar.html', 'ar-tarifs.html', 'inscription/ar.html'],
] as const)('%s: the plan cards match %s', (form, pricing, signupPath) => {
  const html = read(form);

  it('three required radios named formule, Pro checked, nothing else', () => {
    const radios = [...html.matchAll(/<input[^>]*name="formule"[^>]*>/g)].map((m) => m[0]);
    expect(radios.map((r) => /value="([^"]+)"/.exec(r)![1])).toEqual([...PLANS]);
    expect(radios.every((r) => r.includes('type="radio"') && r.includes(' required'))).toBe(true);
    expect(radios.filter((r) => r.includes(' checked')).map((r) => /value="([^"]+)"/.exec(r)![1])).toEqual(['pro']);
  });

  it.each(PLANS)('%s: name, monthly HT price, who line and items word for word from the pricing page; its button links here', (plan) => {
    const p = pricingCard(pricing, plan);
    const card = new RegExp(`<label class="signup-plan__card" for="s-f-${plan}">([\\s\\S]*?)</label>`).exec(html)![1]!;
    expect(text(/<span class="signup-plan__name">([\s\S]*?)<\/span>/.exec(card)![1]!)).toBe(p.name);
    expect(text(/<span class="signup-plan__price">([\s\S]*?)<\/span><\/span>/.exec(card)![1]!)).toBe(`${p.num} ${p.unit}`);
    expect(text(/<span class="signup-plan__who">([\s\S]*?)<\/span>/.exec(card)![1]!)).toBe(p.who);
    const items = [.../<span class="signup-plan__items">([\s\S]*)<\/span><\/span>\s*$/.exec(card)![1]!.matchAll(/<span>([\s\S]*?)<\/span>/g)].map((m) => text(m[1]!));
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(3);
    for (const item of items) expect(p.items).toContain(item);
    expect(p.button).toBe(`${signupPath}?formule=${plan}`);
  });

  it('Western digits only, no Arabic-Indic digits in the cards', () => {
    const block = /<fieldset class="fld signup-plan"[\s\S]*?<\/fieldset>/.exec(html)![0];
    expect(block).not.toMatch(/[٠-٩۰-۹]/);
  });
});

function mount(page: 'inscription/index.html' | 'inscription/ar.html', search: string) {
  const html = read(page);
  const main = /<main[\s\S]*?<\/main>/.exec(html)![0];
  document.documentElement.lang = page.endsWith('ar.html') ? 'ar' : 'fr';
  document.body.innerHTML = main;
  window.history.replaceState(null, '', `/${page.replace('index.html', '')}${search}`);
  new Function(read('inscription/signup.js'))();
  return document.getElementById('signup-form') as HTMLFormElement;
}
const checked = (form: HTMLFormElement) => (form.querySelector('input[name="formule"]:checked') as HTMLInputElement | null)?.value;
const set = (form: HTMLFormElement, name: string, value: string) => {
  (form.querySelector(`[name="${name}"]`) as HTMLInputElement).value = value;
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

describe.each(['inscription/index.html', 'inscription/ar.html'] as const)('signup.js on %s', (page) => {
  const status = () => ({ ok: false, status: 404, json: async () => ({}) });

  it.each([
    ['?formule=basic', 'basic'],
    ['?formule=marches', 'marches'],
    ['?formule=pro&source=tarifs', 'pro'],
    ['?formule=entreprise', 'pro'],
    ['?formule=atelier', 'pro'],
    ['', 'pro'],
  ])('link %j pre-selects %s', (search, want) => {
    vi.stubGlobal('fetch', vi.fn(async () => status()));
    expect(checked(mount(page, search))).toBe(want);
  });

  it('the chosen plan is sent as formule=, and a change by the visitor wins over the link', async () => {
    const fetch = vi.fn(async (url: string) => (String(url).endsWith('/status') ? status() : { ok: true, status: 200, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '?formule=marches');
    (form.querySelector('input[name="formule"][value="basic"]') as HTMLInputElement).checked = true;
    set(form, 'entreprise', 'Exemple Travaux SARL');
    set(form, 'ice', '001535275000040');
    (form.querySelector('[name="metier"]') as HTMLSelectElement).value = 'btp';
    set(form, 'ville', 'Casablanca');
    set(form, 'nom_complet', 'Salma Bennani');
    set(form, 'email', 'salma@exemple.test');
    set(form, 'telephone', '06 12 34 56 78');
    (form.querySelector('#s-cgu') as HTMLInputElement).checked = true;
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await vi.waitFor(() => expect(fetch.mock.calls.some((c) => String(c[0]).endsWith('/v1/public/signup'))).toBe(true));
    const call = fetch.mock.calls.find((c) => String(c[0]).endsWith('/v1/public/signup')) as unknown as [string, { body: string }];
    expect(new URLSearchParams(call[1].body).get('formule')).toBe('basic');
    // after a successful send the form resets to the plan of the link
    await vi.waitFor(() => expect(checked(form)).toBe('marches'));
  });

  it('no plan checked (someone unticked it with dev tools) -> not sent, the field says why', () => {
    const fetch = vi.fn(async (_url: string) => status());
    vi.stubGlobal('fetch', fetch);
    const form = mount(page, '');
    for (const r of form.querySelectorAll<HTMLInputElement>('input[name="formule"]')) r.checked = false;
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    expect(fetch.mock.calls.some((c) => String(c[0]).endsWith('/v1/public/signup'))).toBe(false);
    expect(document.getElementById('err-formule')!.textContent).not.toBe('');
  });
});
