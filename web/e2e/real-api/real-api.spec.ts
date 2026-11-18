// W5 against the real API: enrol by link -> choose PIN -> an op -> step-up op -> logout -> the link again
// ("already set up as X, replace?") -> keep -> login. Cookies are httpOnly: the page never sees them.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const PIN = '482913';
const state = () => JSON.parse(readFileSync(join(tmpdir(), 'mosaid-real-api-e2e.json'), 'utf8')) as { webCode: string; phoneDeviceId: string; customerId: string };

// the company's day (orders are dated in Africa/Casablanca; the Analyse period is the browser's day)
test.use({ timezoneId: 'Africa/Casablanca' });

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
/** Text drawn by a server PDF (uncompressed streams, standard-font hex strings; as api/test/pdf.test.ts). */
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}
/** "1 234,56" with plain spaces. */
const fr = (centimes: number) =>
  new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .formatToParts(centimes / 100)
    .map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value))
    .join('');

/** An op straight from the page, as our client sends it (same origin, X-Mosaid-Web). */
function op(page: Page, name: string, input: object) {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: (await r.json()) as unknown };
    },
    [name, input] as const,
  );
}

test('real API: enrol, PIN, op, step-up, logout, replace prompt, login', async ({ page, context }) => {
  const { webCode, phoneDeviceId } = state();

  // 1. enrol from the admin's link (no device yet -> no prompt), then choose the PIN
  await page.goto(`/enrol#c=${webCode}`);
  await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  expect(page.url()).not.toContain(webCode);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();

  // 2. signed in: the app's first op (me.permissions) answered by the real API
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);

  // cookies: set by the server, httpOnly + SameSite=Strict, invisible to the page
  const cookies = await context.cookies();
  expect(cookies.length).toBeGreaterThanOrEqual(2);
  for (const c of cookies) {
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(c.value).not.toContain(PIN);
  }
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);

  // 3. a step-up operation (revoke the owner's phone): PIN again if the API asks, then it goes through
  // move the API clock past the 5-minute step-up window, so the PIN is really asked again
  await fetch('http://127.0.0.1:8081/advance?ms=360000', { method: 'POST' });
  let revoke = await op(page, 'devices.revoke', { deviceId: phoneDeviceId });
  expect(revoke).toEqual({ status: 401, body: { code: 'pin_required' } });
  await fetch('http://127.0.0.1:8081/reset', { method: 'POST' });
  test.info().annotations.push({ type: 'step-up', description: revoke.status === 401 ? 'asked (401 pin_required), PIN sent, retried' : 'not asked (PIN fresh from login)' });
  if (revoke.status === 401) {
    expect(revoke.body).toEqual({ code: 'pin_required' });
    const step = await page.evaluate(async (pin) => {
      const r = await fetch('/v1/auth/step-up', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' },
        body: JSON.stringify({ pin }),
      });
      return r.status;
    }, PIN);
    expect(step).toBe(200);
    revoke = await op(page, 'devices.revoke', { deviceId: phoneDeviceId });
  }
  expect(revoke).toEqual({ status: 200, body: { data: { ok: true } } });

  // without the browser header the same cookie is refused (CSRF guard)
  const noHeader = await page.evaluate(async () => (await fetch('/v1/op/me.permissions', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status);
  expect(noHeader).toBe(403);

  // 4. logout: back to login, the next op is 401
  await page.getByRole('button', { name: 'Menu utilisateur' }).click();
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  expect((await op(page, 'me.permissions', {})).status).toBe(401);

  // 5. the link again: this browser is already set up -> asked before replacing; keep -> login
  await page.goto(`/enrol#c=${webCode}`);
  await expect(page.getByRole('heading', { name: 'Ce navigateur est déjà enregistré' })).toBeVisible();
  await page.getByRole('button', { name: 'Garder tel quel' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();

  // 6. daily login with the PIN
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);

  // 7. V9: a draft quote's Aperçu carries the draft mark, and so does the REAL server PDF
  const { customerId } = state();
  const line = { description: 'Table chêne', qty: 2, unitPriceCentimes: 150000, vatRateBp: 2000 };
  const created = await op(page, 'quotes.create', { customerId, lines: [line] });
  expect(created.status).toBe(200);
  const quoteId = (created.body as { data: { id: string } }).data.id;
  await page.goto(`/a/ventes/devis/${quoteId}/apercu`);
  const doc = page.getByRole('article', { name: 'Document' });
  await expect(doc.getByRole('note')).toHaveText('BROUILLON — sans valeur');
  await expect(doc.getByRole('heading', { level: 1 })).toHaveText('Devis');
  const pdf = await page.evaluate(async (id) => {
    const made = await fetch(`/v1/documents/quote/${id}/pdf`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: '{}' });
    const { fileId } = (await made.json()) as { fileId: string };
    const file = await fetch(`/v1/files/${fileId}`, { credentials: 'same-origin', headers: { 'X-Mosaid-Web': '1' } });
    return { status: file.status, type: file.headers.get('content-type'), bytes: Array.from(new Uint8Array(await file.arrayBuffer())) };
  }, quoteId);
  expect(pdf.status).toBe(200);
  expect(pdf.type).toBe('application/pdf');
  const text = pdfText(Buffer.from(pdf.bytes));
  expect(text).toContain('BROUILLON — sans valeur');
  expect(text).not.toMatch(/DV-/);

  // 8. V7: two confirmed orders; the Analyse pivot's total = SQL on the database (not through any op)
  expect((await op(page, 'quotes.confirm', { quoteId })).status).toBe(200);
  const second = await op(page, 'quotes.create', { customerId, lines: [{ ...line, qty: 3, unitPriceCentimes: 99999 }] });
  expect((await op(page, 'quotes.confirm', { quoteId: (second.body as { data: { id: string } }).data.id })).status).toBe(200);
  const period = await page.evaluate(() => {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const t = new Date();
    return { from: iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 365)), to: iso(t) };
  });
  const sqlTotals = (await (await fetch(`http://127.0.0.1:8081/sql/orders?from=${period.from}&to=${period.to}`)).json()) as { n: number; ht: string; ttc: string };
  expect(sqlTotals.n).toBe(2);
  await page.goto('/a/ventes/analyse-ventes?view=pivot');
  const total = page.locator('.o-pivot tbody tr').first().locator('td');
  await expect.poll(async () => ((await total.textContent()) ?? '').replace(/\s/g, ' ')).toBe(fr(Number(sqlTotals.ht)));
});
