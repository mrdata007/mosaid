import type { Page } from '@playwright/test';

/** The list control panel's search box (not the shell's). */
export const searchBox = (p: Page) => p.locator('main input[aria-label="Rechercher…"]').first();
export async function openOptions(p: Page) {
  await p.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  return p.locator('div').filter({ has: p.getByText('Regrouper par', { exact: true }) }).last();
}
/** Tick one filter (or group-by) entry of the search options panel by its label. */
export async function pickOption(p: Page, label: string) {
  const panel = await openOptions(p);
  await panel.getByText(label, { exact: true }).first().click();
  await p.keyboard.press('Escape');
  await p.waitForLoadState('networkidle');
}
export const goto = async (p: Page, url: string) => {
  await p.goto(url);
  await p.waitForLoadState('networkidle');
};
export const dlg = (p: Page, name: string | RegExp) => p.getByRole('dialog', { name });

/** An op through the signed-in page's own session (a second login of the same user ends the page's session). */
export async function rawp(p: Page, name: string, input: object = {}): Promise<{ status: number; data: any; code?: string }> {
  return p.evaluate(
    async ([n, body]) => {
      const x = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await x.json()) as { data?: unknown; code?: string };
      return { status: x.status, data: j.data, code: j.code };
    },
    [name, input] as const,
  );
}
export async function okp<T = any>(p: Page, name: string, input: object = {}): Promise<T> {
  const r = await rawp(p, name, input);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.code}`);
  return r.data as T;
}

/** The PIN step-up dialog: true if it showed (the PIN is typed and confirmed), false if none came within `wait` ms. */
export async function pinIfAsked(p: Page, pin = '482913', wait = 2500): Promise<boolean> {
  const d = p.locator('[aria-labelledby="mo-stepup-title"]');
  try {
    await d.waitFor({ state: 'visible', timeout: wait });
  } catch {
    return false;
  }
  await d.getByLabel(/Code PIN/).fill(pin);
  await d.locator('button[type=submit]').click();
  await d.waitFor({ state: 'hidden', timeout: 8000 });
  return true;
}
