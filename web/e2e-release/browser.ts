import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type APIResponse, type Page } from '@playwright/test';

export const local = () => JSON.parse(readFileSync(join(process.env.R4_RUN_DIR!, 'local.json'), 'utf8')) as {
  cookie: string; token: string; controlOrigin: string; cat: { wood: string; warehouse: string; vehicle: string; piece: string; box: string };
};
export const appOrigin = process.env.R4_APP_ORIGIN ?? 'http://127.0.0.1:4395';
export const webHeaders = { origin: appOrigin, 'x-mosaid-web': '1' };

export async function json<T>(response: APIResponse, action: string): Promise<T> {
  const body = await response.json();
  if (!response.ok()) throw new Error(`${action}: HTTP ${response.status()} ${body.code ?? 'unexpected response'}`);
  return body as T;
}

export async function post<T>(page: Page, path: string, data: object) {
  return json<T>(await page.request.post(path, { headers: webHeaders, data }), path);
}
export async function op<T>(page: Page, name: string, body: object = {}) {
  return (await post<{ data: T }>(page, '/v1/op/' + name, body)).data;
}

// Fixture controls belong exclusively to the disposable local stack.
export async function control(path: string, data?: object) {
  if (process.env.R4_APP_ORIGIN) throw new Error('Fixture controls require the local test stack');
  const response = await fetch(local().controlOrigin + path, {
    method: 'POST', headers: { 'x-release-fixture': local().token, ...(data && { 'content-type': 'application/json' }) },
    body: data && JSON.stringify(data), redirect: 'error',
  });
  if (!response.ok) throw new Error(path + ' returned ' + response.status + ': ' + await response.text());
  return response.json();
}

export async function signInFixture(page: Page, who: 'owner' | 'trial' | 'checker' | 'terms') {
  const { code } = await control('/enrol/' + who);
  const { needsPin } = await post<{ needsPin: boolean }>(page, '/v1/web/enrol', { code });
  if (needsPin) await post(page, '/v1/web/pin', { pin: '482913' });
  await post(page, '/v1/web/login', { pin: '482913' });
  if (who !== 'terms') {
    const { docs } = await op<{ docs: { kind: string; version: number; texts: { fr: { sha256: string } } }[] }>(page, 'terms.pending');
    for (const d of docs) await post(page, '/v1/terms/accept', { kind: d.kind, version: d.version, lang: 'fr', sha256: d.texts.fr.sha256 });
  }
  await page.goto('/a/accueil/accueil');
  await expect(page.locator('html')).toHaveAttribute('lang', /fr/);
}
