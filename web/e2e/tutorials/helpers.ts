// Reusable gestures for the tutorial scripts. Nothing here depends on a demo-only record name:
// products, customers and suppliers are picked by position (first option) or created as "Tuto …".
import type { Locator } from '@playwright/test';
import { BASE_URL, type Tuto } from './lib';

export const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE_URL);
const PIN = '482913'; // the local throw-away stack's PIN; never used against another host
export const STAMP = new Date().toISOString().slice(5, 10).replace('-', '');

export const save = (t: Tuto) => t.page.getByRole('button', { name: 'Enregistrer', exact: true });
export const nouveau = (t: Tuto) => t.page.getByRole('link', { name: 'Nouveau', exact: true }).or(t.page.getByRole('button', { name: 'Nouveau', exact: true })).first();

/** A PIN box may appear on a sensitive step. Local: typed (throw-away PIN). Any other host: the module stops. */
export async function pinIfAsked(t: Tuto): Promise<void> {
  const box = t.page.getByLabel(/^Code PIN/);
  const asked = await box.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
  if (!asked) return;
  if (!LOCAL) {
    await t.note('S4', 'Code PIN demandé', 'Le code PIN est demandé : le module s’arrête ici (le script ne saisit jamais de PIN hors de l’environnement local).');
    throw new Error('PIN requested on a non-local host: module stopped');
  }
  await t.type(box, PIN);
  await t.click(t.page.getByRole('button', { name: 'Valider', exact: true }));
}

/** Open a many-to-one field and pick an option: the first one, or the first matching `search`. */
export async function pick(t: Tuto, label: string | RegExp, search = ''): Promise<string> {
  const box = t.page.getByRole('combobox', { name: label }).first();
  await t.click(box);
  if (search) await box.fill(search);
  const opt = t.page.locator('[role="option"]:visible').first();
  await opt.waitFor({ state: 'visible', timeout: 10_000 });
  const text = ((await opt.textContent()) ?? '').trim();
  await t.pause(700);
  await opt.dispatchEvent('mousedown');
  await t.pause(500);
  return text;
}

/** Visit screens one after another, a caption each, scan each. `where` can be a path or [path, caption]. */
export async function tour(t: Tuto, screens: Array<[string, string]>): Promise<void> {
  for (const [path, caption] of screens) {
    await t.step(caption, async () => {
      await t.goto(path);
      await t.page.mouse.move(640, 360, { steps: 8 });
      await t.pause(1800);
      await t.page.mouse.wheel(0, 500).catch(() => undefined);
      await t.pause(900);
      await t.page.mouse.wheel(0, -500).catch(() => undefined);
    });
  }
}

/** Type in the list's search box, show the result, clear it. */
export async function search(t: Tuto, text: string): Promise<void> {
  const box = t.page.getByPlaceholder('Rechercher…').first();
  await t.type(box, text);
  await t.page.keyboard.press('Enter');
  await t.pause(1500);
  await box.fill('');
  await t.page.keyboard.press('Enter');
}

/** Try the first visible filter tab/chip other than the current one (list filters). */
export async function filterTabs(t: Tuto, names: Array<string | RegExp>): Promise<void> {
  for (const n of names) {
    const b = t.page.getByRole('tab', { name: n }).or(t.page.getByRole('button', { name: n, exact: typeof n === 'string' })).first();
    if (await b.count()) { await t.click(b); await t.pause(1100); }
  }
}

/** Create a record on a "Nouveau" form: fill the first empty visible text field with a "Tuto …" name and save. */
export async function createSimple(t: Tuto, label: string, fieldLabel?: string | RegExp): Promise<boolean> {
  await t.click(nouveau(t));
  await t.page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  const field: Locator = fieldLabel
    ? t.page.getByLabel(fieldLabel).first()
    : t.page.locator('main input[type="text"]:not([readonly]):not([disabled]), main input:not([type]):not([readonly]):not([disabled]), [role="dialog"] input[type="text"]').first();
  await t.type(field, `Tuto ${label} ${STAMP}`);
  await t.click(save(t));
  await t.pause(1500);
  return true;
}

/** A date typed the way the app wants it, dd/mm/yyyy, in the company's time zone. */
export function ddmmyyyy(addDays = 0): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(Date.now() + addDays * 86_400_000));
  const get = (k: string) => parts.find((p) => p.type === k)!.value;
  return `${get('day')}/${get('month')}/${get('year')}`;
}

export const confirmDialog = (t: Tuto) => t.page.getByRole('dialog').first();

/** Put stock in with a reception (first supplier, first product) so a delivery can follow. */
export async function receiveStock(t: Tuto, qty = '20', ttc = '2400,00'): Promise<string> {
  const p = t.page;
  await t.goto('/a/inventaire/receptions');
  await t.click(nouveau(t));
  await pick(t, /Réception de/);
  await t.click(p.getByRole('button', { name: 'Ajouter un produit' }));
  const product = await pick(t, /Produit 1/);
  await t.type(p.getByLabel('Quantité 1'), qty);
  await t.type(p.getByLabel('Montant TTC 1'), ttc);
  await t.click(save(t));
  await p.waitForURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  await t.pause(1200);
  await t.click(p.getByRole('button', { name: 'Valider', exact: true }));
  await pinIfAsked(t);
  await p.locator('.o-statusbar__step[aria-current="step"]').filter({ hasText: 'Validé' }).waitFor({ timeout: 15_000 });
  return product;
}
