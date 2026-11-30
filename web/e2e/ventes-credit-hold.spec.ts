// 0186 manual credit hold in the built app, on invented fixtures (the server's refusal imitated there only). Office
// path: the customer form's gear "Bloquer le client" (it reads "Débloquer le client" while on hold) -> a reason -> the PIN; the quote shows the red strip and
// Confirmer is refused with the French sentence; Débloquer -> Confirmer confirms. Our own baselines: the red strip
// only, at both sizes. Rep path (phone): his own held customer shows the badge and the strip, read-only; another
// rep's held customer never shows.
import { expect, test, type Page } from './settled';
import { customersGet, customersSetCreditHold, mePermissions, ordersGet, quotesConfirm, quotesCreate, quotesGet, quotesUpdate } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { creditRepsServer, customerFrom, holdGuard, OTHER_CUSTOMER, REP_CUSTOMERS, withRepFields, type CreditRepsOptions } from '../src/apps/ventes/wholesale/credit-reps.fixtures';
import { wholesaleServer } from '../src/apps/ventes/wholesale/fixtures';
import { defaultOps, FORM_QUOTES, mockApi, signedIn } from './mock-api';

const REP = ['sales.own', 'sale_prices.view', 'chatter.post'];
const OFFICE = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'partners.edit', 'payments.view', 'credit.manage', 'pricelists.manage', 'catalog.edit'];
const ATLAS = DEMO_CUSTOMERS[0]!;
const REFUSED = 'Client bloqué pour dépassement de crédit : la commande ne peut être ni confirmée ni livrée. Le gérant ou le responsable crédit peut lever le blocage.';

/** The default op list with the credit server first; quotes.confirm answers 409 credit_hold for a customer on hold. */
function ops(opts: CreditRepsOptions = {}, extra: FixtureEntry[] = [], permissions: string[] = OFFICE) {
  const base = defaultOps({ permissions });
  const credit = creditRepsServer({ ...opts, permissions });
  const ws = wholesaleServer({ create: base.find((e) => e.op === quotesCreate)!, update: base.find((e) => e.op === quotesUpdate)! });
  const wrapped = [customersGet, quotesGet, ordersGet].map((op) => withRepFields(base.find((e) => e.op === op)!, credit));
  const getQuote = base.find((e) => e.op === quotesGet)!;
  const guard = holdGuard(base.find((e) => e.op === quotesConfirm)!, credit, customerFrom(getQuote, (i) => ({ quoteId: (i as { quoteId: string }).quoteId })));
  const first: FixtureEntry[] = [...extra, fixture(mePermissions, permissions), ...credit.entries, ...ws.entries, ...wrapped, guard];
  const taken = new Set(first.map((e) => e.op.name));
  return { list: [...first, ...base.filter((e) => !taken.has(e.op.name))], credit };
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

test('Credit hold: put on hold (reason + PIN), Confirmer refused in French, lifted, Confirmer confirms', async ({ page, isMobile }) => {
  test.skip(isMobile, 'customer and quote forms on the desktop frame');
  // five screens and two PIN writes: more than the default 30 s on a busy PC
  test.setTimeout(90_000);
  const { list, credit } = ops({}, [failure(customersSetCreditHold, 401, 'pin_required')]);
  const seen = await mockApi(page, { ops: list, routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } } });

  await page.goto(`/a/ventes/clients/${ATLAS.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Bloquer le client' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bloquer le client' });
  await dialog.getByRole('button', { name: 'Bloquer' }).click();
  await expect(dialog.getByText('Le motif est obligatoire.')).toBeVisible();
  await dialog.getByLabel('Motif').fill('Chèque impayé');
  await dialog.getByRole('button', { name: 'Bloquer' }).click();
  await page.getByLabel(/^Code PIN/).fill('482913');
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  const strip = page.getByTestId('credit-hold');
  await expect(strip).toContainText('Bloqué (crédit)');
  await expect(strip).toContainText('Client bloqué pour crédit : Chèque impayé');
  await expect(strip).toContainText('par Samir Démo');
  const sets = seen.filter((r) => r.path === '/v1/op/customers.set_credit_hold').map((r) => r.body as { clientEventId: string });
  expect(sets).toHaveLength(2);
  expect(sets[1]!.clientEventId).toBe(sets[0]!.clientEventId);

  // the quote: red strip instead of the orange alert; Confirmer refused with the reason in French
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  await expect(page.getByTestId('credit-hold')).toContainText('Client bloqué pour crédit : Chèque impayé');
  await expect(page.locator('.o-credit-alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirmer' }).click();
  await expect(page.getByText(REFUSED)).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/quotes.confirm')).toHaveLength(1);

  // lift it from the customer form
  await page.goto(`/a/ventes/clients/${ATLAS.id}`);
  await expect(page.getByTestId('credit-hold')).toBeVisible();
  // the gear reads "Débloquer le client" while on hold (lead 2026-11-20)
  await page.getByRole('button', { name: 'Actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Débloquer le client' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Bloquer le client', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('credit-hold').getByRole('button', { name: 'Débloquer' }).click();
  const lift = page.getByRole('dialog', { name: 'Débloquer le client' });
  await lift.getByLabel('Motif').fill('Règlement reçu');
  await lift.getByRole('button', { name: 'Débloquer' }).click();
  await expect(page.getByTestId('credit-hold')).toHaveCount(0);
  expect(credit.holds.has(ATLAS.id)).toBe(false);

  // Confirmer now confirms
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  await expect(page.locator('.o-credit-alert')).toBeVisible();
  await expect(page.getByTestId('credit-hold')).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirmer' }).click();
  await expect.poll(() => seen.filter((r) => r.path === '/v1/op/quotes.confirm').length).toBe(2);
  await expect(page.getByText(REFUSED)).toHaveCount(0);
});

test('Credit hold: the red strip on the quote (baseline)', async ({ page }) => {
  await mockApi(page, { ops: ops({ holds: { [ATLAS.id]: 'Chèque impayé du 12/11, en attente de règlement' } }).list });
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  const strip = page.getByTestId('credit-hold');
  await expect(strip).toContainText('Client bloqué pour crédit : Chèque impayé du 12/11, en attente de règlement');
  await expect(strip).toContainText('Depuis le 20/11/2026 09:30 · par Samir Démo');
  await settle(page);
  await expect(strip).toHaveScreenshot('credit-hold-strip.png');
});

test('Credit hold, rep (phone): own held customer shows the badge and the strip; another rep’s does not', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the rep screen is built phone width first');
  const holds = { [REP_CUSTOMERS[0]!.id]: 'Chèque impayé', [OTHER_CUSTOMER.id]: 'Client d’un autre vendeur' };
  const seen = await mockApi(page, { ops: ops({ holds }, [], REP).list });
  await page.goto('/');
  await page.goto('/a/ventes/mes-clients');
  const own = page.getByRole('button', { name: REP_CUSTOMERS[0]!.name });
  const badge = own.getByTestId('rep-credit-hold');
  await expect(badge).toContainText('Bloqué (crédit)');
  await expect(badge).toContainText('Chèque impayé');
  await expect(page.getByTestId('rep-credit-hold')).toHaveCount(1);
  await expect(page.getByText('Client d’un autre vendeur')).toHaveCount(0);
  await expect(page.getByRole('button', { name: OTHER_CUSTOMER.name })).toHaveCount(0);
  await settle(page);
  await expect(own).toHaveScreenshot('rep-hold-card.png');
  expect(seen.filter((r) => r.path === '/v1/op/rep.credit_holds')).toHaveLength(1);
  await own.click();
  await page.getByRole('button', { name: 'Nouvelle commande' }).click();
  const strip = page.getByTestId('credit-hold');
  await expect(strip).toHaveText('Client bloqué pour crédit : Chèque impayé — la commande ne pourra pas être confirmée ni livrée');
  await expect(page.getByRole('searchbox', { name: 'Rechercher un produit' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Bloquer|Débloquer/ })).toHaveCount(0);
  await settle(page);
  await expect(strip).toHaveScreenshot('rep-hold-strip.png');
  expect(seen.filter((r) => /customers\.(set_)?credit_hold/.test(r.path))).toHaveLength(0);
});
