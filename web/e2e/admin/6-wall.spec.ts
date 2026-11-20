// §9.6 The wall between the customer app and the admin dashboard.
// - A customer signed in to the app opens /admin/v1/companies on the APP host: 404 (the customer program has no
//   admin route), and the customer API itself answers 404 with that customer's cookies.
// - The staff cookie does nothing on the app host: on localhost a cookie is not tied to a port, so the browser
//   really sends __Host-mo_adm to the app host here (in production it never leaves admin.mosaid.ma); the app still
//   sees nobody, and /admin/v1 there is still 404.
// - The customer's cookies do nothing on the admin host: its login page, and 401 no_session.
import { expect, test } from '@playwright/test';
import { ADMIN_URL, APP_URL, CUSTOMER_API, customerFromLink, pageFetch, staffLogin, state } from './helpers';

const PIN = '731846';

test('6. wall: customer session gets 404 for /admin/v1 on the app host; the staff cookie does nothing there', async ({ page, context, browser }) => {
  const s = state();
  const customer = await customerFromLink(browser, s.codes.wall, PIN);

  // 1. from the customer app, same origin, with the admin header and the customer session
  for (const path of ['/admin/v1/companies', '/admin/v1/session', `/admin/v1/companies/${s.companies.wall}`]) {
    const r = await pageFetch(customer.page, 'GET', path);
    expect(r.status, path).toBe(404);
    expect(r.text).not.toContain('Bureau Mur E2E');
  }
  // a write: without the app's own header the customer web guard refuses it first (403); with it, no such route (404)
  const write = { state: 'active', trialDays: null, reason: 'essai depuis le mauvais hôte', clientEventId: crypto.randomUUID() };
  const plan = `/admin/v1/companies/${s.companies.wall}/plan`;
  expect((await pageFetch(customer.page, 'POST', plan, write)).status).toBe(403);
  expect(await pageFetch(customer.page, 'POST', plan, write, { 'X-Mosaid-Web': '1' })).toEqual({ status: 404, text: '{"code":"not_found"}' });
  // the customer API itself, with this customer's cookies
  const jar = (await customer.context.cookies(APP_URL)).map((c) => `${c.name}=${c.value}`).join('; ');
  expect(jar).not.toBe('');
  const direct = await fetch(`${CUSTOMER_API}/admin/v1/companies`, { headers: { cookie: jar, 'x-mosaid-admin': '1', origin: APP_URL } });
  expect(direct.status).toBe(404);
  expect(await direct.json()).toEqual({ code: 'not_found' });

  // 2. the customer's cookies on the admin host: nobody is signed in there
  const onAdmin = await customer.context.newPage();
  await onAdmin.goto(`${ADMIN_URL}/entreprises`);
  await expect(onAdmin.getByRole('heading', { name: 'Administration Mosaid' })).toBeVisible();
  await expect(onAdmin.getByLabel('Adresse e-mail')).toBeVisible();
  expect(await pageFetch(onAdmin, 'GET', '/admin/v1/companies')).toEqual({ status: 401, text: '{"code":"no_session"}' });
  await customer.context.close();

  // 3. a signed-in staff member's browser opens the app host
  await staffLogin(page, s.staff.admin);
  const staffCookie = (await context.cookies(APP_URL)).find((c) => c.name === '__Host-mo_adm');
  expect(staffCookie, 'the browser sends the staff cookie to localhost:4193 too').toBeDefined();
  const app = await context.newPage();
  await app.goto(`${APP_URL}/`);
  await expect(app.getByRole('heading', { name: "Ce navigateur n'est pas enregistré" })).toBeVisible();
  await expect(app.locator('#app')).toHaveCount(0);
  for (const path of ['/admin/v1/companies', '/admin/v1/session']) expect((await pageFetch(app, 'GET', path)).status, path).toBe(404);
  // the customer API with the staff cookie alone: no session
  const op = await app.evaluate(async () => {
    const r = await fetch('/v1/op/me.permissions', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: '{}' });
    return { status: r.status, body: (await r.json()) as { code?: string } };
  });
  expect(op.status).toBe(401);
  // and the staff session itself is untouched on its own host
  expect((await pageFetch(page, 'GET', '/admin/v1/session')).status).toBe(200);
});
