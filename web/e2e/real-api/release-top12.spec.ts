// Release Top 12 daily workflows against the REAL Fastify API + database (server.ts on PGlite).
// Covers Desktop (1280x631) AND Phone (375x812), French (LTR) AND Arabic (dir="rtl" + ar/*.json strings).
// Asserts exact visible numbers, statuses, balances, and real browser XLSX download bytes.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
const DESKTOP = { width: 1280, height: 631 };
const PHONE = { width: 375, height: 812 };
const CONTROL_URL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? '8081'}`;

interface Top12Env {
  customerId: string;
  supplierId: string;
  storeMainId: string;
  storeSecondId: string;
  codes: {
    ownerDesktopFr: string;
    ownerPhoneFr: string;
    ownerPhoneAr: string;
    ownerDesktopAr: string;
    checker: string;
    readonlyDesktopFr: string;
    readonlyPhoneAr: string;
  };
}

let top12Env: Top12Env | null = null;
async function ensureTop12(): Promise<Top12Env> {
  if (top12Env) return top12Env;
  const r = await fetch(`${CONTROL_URL}/top12/setup`, { method: 'POST' });
  expect(r.status, 'control /top12/setup must succeed').toBe(200);
  top12Env = (await r.json()) as Top12Env;
  return top12Env;
}

test.use({ timezoneId: 'Africa/Casablanca' });

/** Strip all whitespace (including narrow/regular NBSP) so "3 500,00 DH" matches consistently. */
const flat = (s: string | null | undefined): string => (s ?? '').replace(/[\s\u00a0\u202f]+/g, '');

/** Parse a standard ZIP/XLSX buffer (deflate method 8 or store method 0) into entry name -> UTF-8 text. */
function unzipEntries(buf: Buffer): Map<string, string> {
  expect(buf.length, 'downloaded file must be non-empty').toBeGreaterThan(22);
  expect(buf.readUInt32LE(0), 'XLSX must start with ZIP local header PK\\x03\\x04').toBe(0x04034b50);
  // Verify End of Central Directory signature near the tail
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 1024); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  expect(eocd, 'XLSX must contain valid ZIP End of Central Directory').toBeGreaterThan(0);
  const entries = new Map<string, string>();
  let pos = 0;
  while (pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const method = buf.readUInt16LE(pos + 8);
    const compSize = buf.readUInt32LE(pos + 18);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
    const dataStart = pos + 30 + nameLen + extraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const content = method === 8 ? inflateRawSync(raw) : raw;
    entries.set(name, content.toString('utf8'));
    pos = dataStart + compSize;
  }
  return entries;
}

/** Today formatted dd/mm/yyyy in Africa/Casablanca (as DateInput expects). */
function todayDdMmYyyy(addDays = 0): string {
  const d = new Date(Date.now() + addDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('day')}/${get('month')}/${get('year')}`;
}

function op<T = unknown>(page: Page, name: string, input: object): Promise<{ status: number; data: T; code?: string }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' },
        body: JSON.stringify(body),
      });
      const j = (await r.json()) as { data?: unknown; code?: string };
      return { status: r.status, data: j.data as never, code: j.code };
    },
    [name, input] as const,
  );
}

async function pinIfAsked(page: Page, lang: 'fr' | 'ar' = 'fr'): Promise<void> {
  const pinInput = page.getByLabel(lang === 'ar' ? /^رمز PIN/ : /^Code PIN/);
  const asked = await pinInput.waitFor({ state: 'visible', timeout: 6000 }).then(() => true, () => false);
  if (asked) {
    await pinInput.fill(PIN);
    await page.getByRole('button', { name: lang === 'ar' ? 'تأكيد' : 'Valider', exact: true }).click();
    await expect(pinInput).toHaveCount(0, { timeout: 15_000 });
  }
}

async function enrolAndSignIn(browser: Browser, code: string, viewport: { width: number; height: number }, lang: 'fr' | 'ar'): Promise<Page> {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1.5, timezoneId: 'Africa/Casablanca', acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  // Wait for either ChoosePinPage or LoginPage
  const pinBox = page.getByLabel(/^(Code PIN|رمز PIN)/);
  await expect(pinBox).toBeVisible({ timeout: 15_000 });
  if (lang === 'ar') {
    const arToggle = page.locator('button[lang="ar"]');
    if (await arToggle.isVisible().catch(() => false)) {
      await arToggle.click();
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    }
  }
  const againBox = page.getByLabel(lang === 'ar' ? /مرة أخرى/ : /encore une fois/);
  if (await againBox.isVisible().catch(() => false)) {
    await page.getByLabel(lang === 'ar' ? /^رمز PIN/ : /^Code PIN/).fill(PIN);
    await againBox.fill(PIN);
    await page.getByRole('button', { name: lang === 'ar' ? 'حفظ رمز PIN' : 'Enregistrer le code PIN' }).click();
  } else {
    await page.getByLabel(lang === 'ar' ? /^رمز PIN/ : /^Code PIN/).fill(PIN);
    await page.getByRole('button', { name: lang === 'ar' ? 'تسجيل الدخول' : 'Se connecter' }).click();
  }
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 15_000 });
  if (lang === 'ar') {
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  } else {
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  }
  return page;
}

/** Pick an option in a Many2One combobox by typing text and clicking the matching option. */
async function pickMany2One(page: Page, comboboxLabel: string | RegExp, searchText: string, optionText: string | RegExp): Promise<void> {
  const box = page.getByRole('combobox', { name: comboboxLabel });
  await box.click();
  await box.fill(searchText);
  const opt = page.getByRole('option', { name: optionText }).first();
  await expect(opt).toBeVisible({ timeout: 10_000 });
  await opt.dispatchEvent('mousedown');
}

/** Checker approves the waiting text_check for a subject via the Vérification screen. */
async function approveCheckOnScreen(checker: Page, subjectId: string): Promise<void> {
  const waiting = await op<{ id: string; subjectId: string }[]>(checker, 'checks.waiting', {});
  expect(waiting.status).toBe(200);
  const item = waiting.data.find((w) => w.subjectId === subjectId);
  expect(item, `expected waiting check for ${subjectId}`).toBeTruthy();
  await checker.goto(`/a/verification/attente?c=${item!.id}`);
  await checker.getByRole('button', { name: 'Approuver' }).click();
  await expect(checker.locator('.o-verif__state')).toContainText('Approuvée');
}

test.describe.serial('Release Top 12 daily workflows (Real API — Desktop + Phone, FR + AR)', () => {
  let ownerDesktopFr!: Page;
  let ownerPhoneFr!: Page;
  let ownerPhoneAr!: Page;
  let ownerDesktopAr!: Page;
  let checkerPage!: Page;
  let readonlyDesktopFr!: Page;
  let readonlyPhoneAr!: Page;

  // Shared record IDs/numbers created across the lifecycle so downstream screens assert exact matching values
  let createdCustomerId = '';
  let createdCustomerName = 'Atlas Menuiserie Test';
  let createdOrderId = '';
  let createdInvoiceId = '';
  let createdInvoiceNumber = '';
  let createdBillId = '';

  test.afterAll(async () => {
    for (const p of [ownerDesktopFr, ownerPhoneFr, ownerPhoneAr, ownerDesktopAr, checkerPage, readonlyDesktopFr, readonlyPhoneAr]) {
      if (p) await p.context().close().catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------------------
  // 1. Sign in with PIN (Desktop FR, Phone FR, Phone AR RTL, Desktop AR RTL)
  // ---------------------------------------------------------------------------
  test('1. Sign in with PIN across desktop/phone and French/Arabic RTL', async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await ensureTop12();

    // Desktop FR: enrol -> sign out -> daily PIN sign-in
    ownerDesktopFr = await enrolAndSignIn(browser, s.codes.ownerDesktopFr, DESKTOP, 'fr');
    await ownerDesktopFr.getByRole('button', { name: 'Menu utilisateur' }).click();
    await ownerDesktopFr.getByRole('menuitem', { name: 'Se déconnecter' }).click();
    await expect(ownerDesktopFr.getByRole('heading', { name: 'Connexion' })).toBeVisible({ timeout: 20_000 });
    await expect(ownerDesktopFr.locator('html')).toHaveAttribute('dir', 'ltr');
    await ownerDesktopFr.getByLabel(/^Code PIN/).fill(PIN);
    await ownerDesktopFr.getByRole('button', { name: 'Se connecter' }).click();
    await expect(ownerDesktopFr.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 20_000 });

    // Phone 375x812 AR: enrol -> sign out -> switch login card to Arabic RTL -> daily PIN sign-in
    ownerPhoneAr = await enrolAndSignIn(browser, s.codes.ownerPhoneAr, PHONE, 'ar');
    await ownerPhoneAr.getByRole('button', { name: 'قائمة المستخدم' }).click();
    await ownerPhoneAr.getByRole('menuitem', { name: 'تسجيل الخروج' }).click();
    await expect(ownerPhoneAr.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible({ timeout: 20_000 });
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('lang', 'ar');
    // Phone width check: no horizontal overflow on login screen
    const overflow = await ownerPhoneAr.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(2);
    await ownerPhoneAr.getByLabel(/^رمز PIN/).fill(PIN);
    await ownerPhoneAr.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(ownerPhoneAr.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 20_000 });
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');

    // Phone FR & Desktop AR & Checker contexts (for cross-viewport / cross-language checks)
    ownerPhoneFr = await enrolAndSignIn(browser, s.codes.ownerPhoneFr, PHONE, 'fr');
    ownerDesktopAr = await enrolAndSignIn(browser, s.codes.ownerDesktopAr, DESKTOP, 'ar');
    checkerPage = await enrolAndSignIn(browser, s.codes.checker, DESKTOP, 'fr');
  });

  // ---------------------------------------------------------------------------
  // 2. Create a customer (Desktop FR + Phone 375px AR RTL)
  // ---------------------------------------------------------------------------
  test('2. Create a customer (Desktop FR and Phone 375px AR RTL)', async () => {
    test.setTimeout(90_000);

    // Desktop FR: create Atlas Menuiserie Test with full Moroccan synthetic legal details + 30 days terms
    await ownerDesktopFr.goto('/a/ventes/clients');
    await ownerDesktopFr.getByRole('link', { name: 'Nouveau' }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/ventes\/clients\/new$/);
    await ownerDesktopFr.getByLabel(/^Nom/).fill(createdCustomerName);
    await ownerDesktopFr.getByLabel('Adresse').fill('15 Bd Zerktouni');
    await ownerDesktopFr.getByLabel('Ville', { exact: true }).fill('Casablanca');
    await ownerDesktopFr.getByLabel('ICE').fill('000000000000101');
    await ownerDesktopFr.getByLabel('Raison sociale').fill('Atlas Menuiserie Test SARL');
    await ownerDesktopFr.getByLabel('Téléphone').fill('+212600000101');
    await ownerDesktopFr.getByLabel(/Délai de paiement/).fill('30');
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/ventes\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdCustomerId = ownerDesktopFr.url().split('/').pop()!;
    // Visible customer values & Checker waiting banner
    await expect(ownerDesktopFr.getByLabel('ICE')).toHaveValue('000000000000101');
    await expect(ownerDesktopFr.getByLabel('Raison sociale')).toHaveValue('Atlas Menuiserie Test SARL');
    await expect(ownerDesktopFr.locator('.o-form-banner')).toBeVisible();

    // Checker approves customer legal details so official invoices can be posted to this customer
    await approveCheckOnScreen(checkerPage, createdCustomerId);

    // Phone 375px AR RTL: create a second synthetic customer in Arabic UI
    await ownerPhoneAr.goto('/a/ventes/clients');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await ownerPhoneAr.getByRole('link', { name: 'جديد' }).click();
    await ownerPhoneAr.getByLabel(/^الاسم/).fill('زبون اختبار الهاتف');
    await ownerPhoneAr.getByLabel('المدينة', { exact: true }).fill('الرباط');
    await ownerPhoneAr.getByLabel('ICE').fill('000000000000102');
    await ownerPhoneAr.getByLabel('الهاتف').fill('+212600000102');
    await ownerPhoneAr.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(ownerPhoneAr).toHaveURL(/\/a\/ventes\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(ownerPhoneAr.getByLabel('ICE')).toHaveValue('000000000000102');
    await expect(ownerPhoneAr.getByLabel('المدينة', { exact: true })).toHaveValue('الرباط');
  });

  // ---------------------------------------------------------------------------
  // 5. Receive goods into a store (Desktop FR + Phone 375px AR RTL)
  // Run before delivery in #3 so real stock enters Dépôt through the UI.
  // ---------------------------------------------------------------------------
  test('5. Receive goods into a store (Desktop FR and Phone 375px AR RTL)', async () => {
    test.setTimeout(90_000);

    // Desktop FR: receive 20 Planche bois into Dépôt for 2 400,00 DH TTC
    await ownerDesktopFr.goto('/a/inventaire/receptions');
    await ownerDesktopFr.getByRole('link', { name: 'Nouveau' }).click();
    await pickMany2One(ownerDesktopFr, 'Réception de', 'Fournisseur', 'Fournisseur 1');
    await ownerDesktopFr.getByRole('button', { name: 'Ajouter un produit' }).click();
    await pickMany2One(ownerDesktopFr, 'Produit 1', 'Planche', 'Planche bois');
    await ownerDesktopFr.getByLabel('Quantité 1').fill('20');
    await ownerDesktopFr.getByLabel('Montant TTC 1').fill('2400,00');
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Brouillon');

    await ownerDesktopFr.getByRole('button', { name: 'Valider', exact: true }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Fait', { timeout: 15_000 });
    await expect(ownerDesktopFr.locator('.o-form-crumbs__current')).toContainText(/BRF-/);

    // Verify stock on hand shows exactly 20 Planche bois at Dépôt
    await ownerDesktopFr.goto('/a/inventaire/emplacements');
    const woodRow = ownerDesktopFr.getByRole('row', { name: /Dépôt.*Planche bois|Planche bois.*Dépôt/ }).first();
    await expect(woodRow).toBeVisible({ timeout: 10_000 });
    await expect(woodRow).toContainText('20');

    // Phone 375px AR RTL: receive 10 Vis into Dépôt in Arabic UI
    await ownerPhoneAr.goto('/a/inventaire/receptions');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await ownerPhoneAr.getByRole('link', { name: 'جديد' }).click();
    await pickMany2One(ownerPhoneAr, 'استلام من', 'Fournisseur', 'Fournisseur 1');
    await ownerPhoneAr.getByRole('button', { name: 'إضافة منتج' }).click();
    await pickMany2One(ownerPhoneAr, 'المنتج 1', 'Vis', 'Vis');
    await ownerPhoneAr.getByLabel('الكمية 1').fill('10');
    await ownerPhoneAr.getByLabel('المبلغ شامل الضريبة 1').fill('120,00');
    await ownerPhoneAr.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(ownerPhoneAr).toHaveURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await ownerPhoneAr.getByRole('button', { name: 'مصادقة', exact: true }).click();
    await pinIfAsked(ownerPhoneAr, 'ar');
    await expect(ownerPhoneAr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('مكتمل', { timeout: 15_000 });

    await ownerPhoneAr.goto('/a/inventaire/emplacements');
    const screwRow = ownerPhoneAr.getByRole('row', { name: /Vis/ }).first();
    await expect(screwRow).toBeVisible({ timeout: 10_000 });
    await expect(screwRow).toContainText('10');
  });

  // ---------------------------------------------------------------------------
  // 3. Quote -> order -> delivery -> invoice -> record a payment
  // 5 x 1 200,00 DH TTC (pricesIncludeVat=true) = 6 000,00 DH TTC (5 000,00 HT + 1 000,00 TVA 20%)
  // Partial payment 2 500,00 DH -> Open balance = 3 500,00 DH
  // ---------------------------------------------------------------------------
  test('3. Quote -> order -> delivery -> invoice -> record payment (Desktop FR + Phone AR)', async () => {
    test.setTimeout(150_000);

    // 3a. Quote
    await ownerDesktopFr.goto('/a/ventes/devis');
    await ownerDesktopFr.getByRole('link', { name: 'Nouveau' }).click();
    await pickMany2One(ownerDesktopFr, 'Client', 'Atlas Menuiserie', createdCustomerName);
    await ownerDesktopFr.getByRole('button', { name: 'Ajouter un produit' }).click();
    await pickMany2One(ownerDesktopFr, 'Produit 1', 'Planche', 'Planche bois');
    await ownerDesktopFr.getByLabel('Quantité 1').fill('5');
    await ownerDesktopFr.getByLabel('Prix unitaire 1').fill('1200,00');
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    // Assert visible HT / TVA / TTC on the quote sheet
    const quoteSheet = ownerDesktopFr.locator('.o-sheet');
    await expect.poll(async () => flat(await quoteSheet.textContent())).toContain('5000,00DH');
    await expect.poll(async () => flat(await quoteSheet.textContent())).toContain('1000,00DH');
    await expect.poll(async () => flat(await quoteSheet.textContent())).toContain('6000,00DH');

    // 3b. Confirm quote -> sales order
    await ownerDesktopFr.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Bon de commande', { timeout: 15_000 });
    await ownerDesktopFr.locator('.o-smart', { hasText: 'Commande' }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/ventes\/commandes\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdOrderId = ownerDesktopFr.url().split('/').pop()!;
    await expect(ownerDesktopFr.locator('.o-form-crumbs__current')).toContainText(/BC-/);

    // 3c. Create and validate delivery note (5 Planche bois leaving Dépôt -> 15 left)
    await ownerDesktopFr.getByRole('button', { name: 'Créer une livraison' }).click();
    const delivDialog = ownerDesktopFr.getByRole('dialog', { name: 'Créer une livraison' });
    await expect(delivDialog).toBeVisible();
    await expect(delivDialog.getByRole('textbox')).toHaveValue('5');
    await delivDialog.getByRole('button', { name: /Créer/ }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/inventaire\/livraisons\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await ownerDesktopFr.getByRole('button', { name: 'Valider', exact: true }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Fait', { timeout: 15_000 });
    await expect(ownerDesktopFr.locator('.o-form-crumbs__current')).toContainText(/BL-/);

    // 3d. Create invoice from posted delivery note -> post invoice
    await ownerDesktopFr.getByRole('button', { name: 'Créer une facture' }).click();
    const invDialog = ownerDesktopFr.getByRole('dialog', { name: /Créer/ });
    await expect(invDialog).toBeVisible();
    await invDialog.getByRole('button', { name: /Créer une facture brouillon/ }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/(comptabilite|ventes)\/factures\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdInvoiceId = ownerDesktopFr.url().split('/').pop()!;
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('6000,00DH');

    // Fill required due date mention on the draft invoice and save before posting
    const invDueDate = ownerDesktopFr.getByLabel(/Date d.échéance/);
    await invDueDate.fill(todayDdMmYyyy(30));
    await invDueDate.press('Enter');
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true })).toHaveCount(0, { timeout: 10_000 });

    // First invoice for a new customer triggers check_required -> request check -> Checker approves -> Confirmer
    await ownerDesktopFr.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    const reqCheckBtn = ownerDesktopFr.getByRole('dialog').getByRole('button', { name: /Demander la vérification/ });
    const needsCheck = await reqCheckBtn.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
    if (needsCheck) {
      await reqCheckBtn.click();
      await expect(ownerDesktopFr.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
      await approveCheckOnScreen(checkerPage, createdInvoiceId);
      await ownerDesktopFr.reload();
      await ownerDesktopFr.getByRole('button', { name: 'Confirmer', exact: true }).click();
      await pinIfAsked(ownerDesktopFr, 'fr');
    }
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Comptabilisé', { timeout: 15_000 });
    createdInvoiceNumber = ((await ownerDesktopFr.locator('.o-form-crumbs__current').textContent()) ?? '').trim();
    expect(createdInvoiceNumber).toMatch(/FA-/);
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('6000,00DH');

    // 3e. Record partial payment of 2 500,00 DH (Virement) -> open balance becomes 3 500,00 DH
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer un paiement' }).click();
    const payDialog = ownerDesktopFr.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await expect(payDialog).toBeVisible();
    await payDialog.getByLabel('Montant').fill('2500,00');
    await payDialog.getByRole('button', { name: 'Créer un paiement' }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(payDialog).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('2500,00DH');
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('3500,00DH');

    // 3f. Verify the posted, partially-paid invoice on Phone 375px in Arabic RTL
    await ownerPhoneAr.goto(`/a/comptabilite/factures/${createdInvoiceId}`);
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(ownerPhoneAr.locator('.o-form-crumbs__current')).toContainText(createdInvoiceNumber, { timeout: 15_000 });
    await expect(ownerPhoneAr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('مقيّدة', { timeout: 15_000 });
    await expect.poll(async () => flat(await ownerPhoneAr.locator('.o-sheet').textContent()), { timeout: 15_000 }).toContain('6000,00DH');
    await expect.poll(async () => flat(await ownerPhoneAr.locator('.o-sheet').textContent()), { timeout: 15_000 }).toContain('3500,00DH');
  });

  // ---------------------------------------------------------------------------
  // 4. Supplier bill -> pay it (Desktop FR + Phone 375px AR RTL)
  // 3 000,00 DH HT + 600,00 DH TVA (20%) = 3 600,00 DH TTC
  // Partial payment 1 600,00 DH -> Open balance = 2 000,00 DH
  // ---------------------------------------------------------------------------
  test('4. Supplier bill -> confirm -> pay it (Desktop FR + Phone AR)', async () => {
    test.setTimeout(120_000);

    await ownerDesktopFr.goto('/a/comptabilite/factures-fournisseurs');
    await ownerDesktopFr.getByRole('link', { name: 'Nouveau' }).click();
    await pickMany2One(ownerDesktopFr, 'Fournisseur', 'Fournisseur', 'Fournisseur 1');
    await ownerDesktopFr.getByLabel('Référence de la facture').fill('FF-TOP12-001');
    const invDate = ownerDesktopFr.getByLabel('Date de facturation');
    await invDate.fill(todayDdMmYyyy(0));
    await invDate.press('Enter');
    const dueDate = ownerDesktopFr.getByLabel(/Date d'échéance/);
    await dueDate.fill(todayDdMmYyyy(30));
    await dueDate.press('Enter');

    await ownerDesktopFr.getByRole('button', { name: 'Ajouter un produit' }).click();
    await ownerDesktopFr.getByLabel('Libellé 1').fill('Fourniture atelier');
    await ownerDesktopFr.getByLabel('Quantité 1', { exact: true }).fill('1');
    await ownerDesktopFr.getByLabel('Hors taxes 1', { exact: true }).fill('3000,00');
    await ownerDesktopFr.getByLabel('Taxes 1', { exact: true }).selectOption('2000');

    // Assert live totals before saving
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('3000,00DH');
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('600,00DH');
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('3600,00DH');

    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/comptabilite\/factures-fournisseurs\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdBillId = ownerDesktopFr.url().split('/').pop()!;

    // Manual bill without file requires Checker approval before confirmation
    await ownerDesktopFr.getByRole('button', { name: 'Demander la vérification' }).click();
    await approveCheckOnScreen(checkerPage, createdBillId);
    await ownerDesktopFr.reload();

    await ownerDesktopFr.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Comptabilisé', { timeout: 15_000 });

    // Record supplier payment of 1 600,00 DH (Virement) -> open balance becomes 2 000,00 DH
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer un paiement' }).click();
    const payDialog = ownerDesktopFr.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await expect(payDialog).toBeVisible();
    await payDialog.getByLabel('Montant').fill('1600,00');
    await payDialog.getByRole('button', { name: 'Créer un paiement' }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(payDialog).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('1600,00DH');
    await expect.poll(async () => flat(await ownerDesktopFr.locator('.o-sheet').textContent())).toContain('2000,00DH');

    // Phone 375px AR RTL verification of confirmed & partially paid supplier bill
    await ownerPhoneAr.goto(`/a/comptabilite/factures-fournisseurs/${createdBillId}`);
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(ownerPhoneAr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('مصادق عليه', { timeout: 15_000 });
    await expect(ownerPhoneAr.locator('.o-sheet')).toContainText('FF-TOP12-001', { timeout: 15_000 });
    await expect.poll(async () => flat(await ownerPhoneAr.locator('.o-sheet').textContent()), { timeout: 15_000 }).toContain('3600,00DH');
    await expect.poll(async () => flat(await ownerPhoneAr.locator('.o-sheet').textContent()), { timeout: 15_000 }).toContain('2000,00DH');
  });

  // ---------------------------------------------------------------------------
  // 6. Transfer between stores (Desktop FR: Dépôt -> Dépôt Nord, Phone AR: Dépôt Nord -> Dépôt)
  // After #5 (20 in Dépôt) and #3 (-5 delivered), Dépôt has 15 Planche bois.
  // Desktop FR transfers 4 -> Dépôt=11, Dépôt Nord=4.
  // Phone AR transfers 1 back -> Dépôt=12, Dépôt Nord=3.
  // ---------------------------------------------------------------------------
  test('6. Transfer between stores (Desktop FR and Phone 375px AR RTL)', async () => {
    test.setTimeout(90_000);
    const s = await ensureTop12();

    // Desktop FR: transfer 4 Planche bois from Dépôt to Dépôt Nord
    await ownerDesktopFr.goto('/a/inventaire/interne');
    await ownerDesktopFr.getByRole('link', { name: 'Nouveau' }).click();
    await ownerDesktopFr.getByLabel("Emplacement d'origine").selectOption(s.storeMainId);
    await ownerDesktopFr.getByLabel('Emplacement de destination').selectOption(s.storeSecondId);
    await pickMany2One(ownerDesktopFr, 'Produit 1', 'Planche', 'Planche bois');
    await ownerDesktopFr.getByLabel('Quantité 1').fill('4');
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(ownerDesktopFr).toHaveURL(/\/a\/inventaire\/interne\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Fait');

    await ownerDesktopFr.goto('/a/inventaire/emplacements');
    await expect(ownerDesktopFr.getByRole('row', { name: /Dépôt\b(?! Nord).*Planche bois/ }).first()).toContainText('11', { timeout: 15_000 });
    await expect(ownerDesktopFr.getByRole('row', { name: /Dépôt Nord.*Planche bois/ }).first()).toContainText('4', { timeout: 15_000 });

    // Phone 375px AR RTL: transfer 1 Planche bois from Dépôt Nord back to Dépôt
    await ownerPhoneAr.goto('/a/inventaire/interne');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await ownerPhoneAr.getByRole('link', { name: 'جديد' }).click();
    await ownerPhoneAr.getByLabel('مستودع المصدر').selectOption(s.storeSecondId);
    await ownerPhoneAr.getByLabel('مستودع الوجهة').selectOption(s.storeMainId);
    await pickMany2One(ownerPhoneAr, 'المنتج 1', 'Planche', 'Planche bois');
    await ownerPhoneAr.getByLabel('الكمية 1').fill('1');
    await ownerPhoneAr.getByRole('button', { name: 'حفظ', exact: true }).click();
    await pinIfAsked(ownerPhoneAr, 'ar');
    await expect(ownerPhoneAr).toHaveURL(/\/a\/inventaire\/interne\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(ownerPhoneAr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('مكتمل', { timeout: 15_000 });

    await ownerPhoneAr.goto('/a/inventaire/emplacements');
    await expect(ownerPhoneAr.getByRole('row', { name: /Dépôt\b(?! Nord).*Planche bois/ }).first()).toContainText('12', { timeout: 15_000 });
    await expect(ownerPhoneAr.getByRole('row', { name: /Dépôt Nord.*Planche bois/ }).first()).toContainText('3', { timeout: 15_000 });
  });

  // ---------------------------------------------------------------------------
  // 7. Zone stock count (Desktop FR on Dépôt + Phone 375px AR card layout on Dépôt Nord)
  // ---------------------------------------------------------------------------
  test('7. Zone stock count (Desktop FR table and Phone 375px AR cards)', async () => {
    test.setTimeout(90_000);
    const s = await ensureTop12();

    // Desktop FR: zone count on Dépôt with code prefix WOOD (excludes Vis!)
    await ownerDesktopFr.goto('/a/inventaire/ajustements');
    await ownerDesktopFr.getByRole('link', { name: 'Nouveau' }).click();
    await ownerDesktopFr.getByLabel('Emplacement').selectOption(s.storeMainId);
    await ownerDesktopFr.getByLabel('Articles').selectOption('area');
    await ownerDesktopFr.getByLabel('Référence commence par').fill('WOOD');
    await expect(ownerDesktopFr.locator('.o-sheet')).toContainText(/1 article/, { timeout: 10_000 });
    await ownerDesktopFr.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(ownerDesktopFr).toHaveURL(/\/a\/inventaire\/ajustements\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    // Sheet shows Planche bois expected 12 and NOT Vis
    await expect(ownerDesktopFr.locator('.o-count__area')).toContainText('WOOD');
    await expect(ownerDesktopFr.locator('.o-count__table')).toContainText('Planche bois');
    await expect(ownerDesktopFr.locator('.o-count__table')).toContainText('12');
    await expect(ownerDesktopFr.locator('.o-count__table')).not.toContainText('Vis');

    // Type counted = 10 -> diff -2 -> pick reason Casse -> wait until server stock_counts.get reports missingReason === 0 -> validate with PIN
    const qtyInput = ownerDesktopFr.getByLabel(/Compté Planche bois/);
    await qtyInput.fill('10');
    await Promise.all([
      ownerDesktopFr.waitForResponse((r) => r.url().includes('/v1/op/stock_counts.save_lines') && r.status() === 200),
      qtyInput.press('Enter'),
    ]);
    await expect(ownerDesktopFr.locator('.o-count__diff')).toHaveText('-2');
    const frReasonSynced = ownerDesktopFr.waitForResponse(async (r) => {
      if (!r.url().includes('/v1/op/stock_counts.get') || r.status() !== 200) return false;
      const body = (await r.json().catch(() => null)) as { data?: { summary?: { counted?: number; missingReason?: number } } } | null;
      return body?.data?.summary?.counted === 1 && body?.data?.summary?.missingReason === 0;
    });
    await ownerDesktopFr.getByLabel(/Motif Planche bois/).selectOption('breakage');
    await frReasonSynced;
    await expect(ownerDesktopFr.locator('.o-count__summary')).toContainText('1 compté sur 1');
    await expect(ownerDesktopFr.locator('.o-count__summary')).toContainText('1 écart');

    await ownerDesktopFr.getByRole('button', { name: /Valider l.inventaire/ }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    await expect(ownerDesktopFr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Validé', { timeout: 15_000 });
    await expect(ownerDesktopFr.locator('.o-form-crumbs__current')).toContainText(/INV-/);

    // Stock at Dépôt updated from 12 to 10
    await ownerDesktopFr.goto('/a/inventaire/emplacements');
    await expect(ownerDesktopFr.getByRole('row', { name: /Dépôt\b(?! Nord).*Planche bois/ }).first()).toContainText('10', { timeout: 15_000 });

    // Phone 375px AR RTL: zone count on Dépôt Nord (card layout, bump +1 from 3 to 4)
    await ownerPhoneAr.goto('/a/inventaire/ajustements');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await ownerPhoneAr.getByRole('link', { name: 'جديد' }).click();
    await ownerPhoneAr.getByLabel('الموقع').selectOption(s.storeSecondId);
    await ownerPhoneAr.getByLabel('المواد').selectOption('area');
    await ownerPhoneAr.getByLabel('المرجع يبدأ بـ').fill('WOOD');
    await ownerPhoneAr.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(ownerPhoneAr).toHaveURL(/\/a\/inventaire\/ajustements\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    // Phone renders cards (.o-count__cards) with Arabic labels
    await expect(ownerPhoneAr.locator('.o-count__cards')).toBeVisible({ timeout: 10_000 });
    await expect(ownerPhoneAr.locator('.o-count__cards')).toContainText('المتوقع 3');
    await Promise.all([
      ownerPhoneAr.waitForResponse((r) => r.url().includes('/v1/op/stock_counts.save_lines') && r.status() === 200),
      ownerPhoneAr.getByRole('button', { name: /زيادة 1 Planche bois/ }).click(),
    ]);
    await expect(ownerPhoneAr.locator('.o-count__diff')).toHaveText('+1');
    const arReasonSynced = ownerPhoneAr.waitForResponse(async (r) => {
      if (!r.url().includes('/v1/op/stock_counts.get') || r.status() !== 200) return false;
      const body = (await r.json().catch(() => null)) as { data?: { summary?: { counted?: number; missingReason?: number } } } | null;
      return body?.data?.summary?.counted === 1 && body?.data?.summary?.missingReason === 0;
    });
    await ownerPhoneAr.getByLabel(/السبب Planche bois/).selectOption('count');
    await arReasonSynced;
    await expect(ownerPhoneAr.locator('.o-count__summary')).toContainText('1 معدود من 1');
    await ownerPhoneAr.getByRole('button', { name: 'المصادقة على الجرد' }).click();
    await pinIfAsked(ownerPhoneAr, 'ar');
    await expect(ownerPhoneAr.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('مُصادَق', { timeout: 15_000 });

    await ownerPhoneAr.goto('/a/inventaire/emplacements');
    await expect(ownerPhoneAr.getByRole('row', { name: /Dépôt Nord.*Planche bois/ }).first()).toContainText('4', { timeout: 15_000 });
  });

  // ---------------------------------------------------------------------------
  // 8. Accueil figures match the documents just made (Desktop FR/AR + Phone FR/AR)
  // Expected: On vous doit = 3 500,00 DH (1 facture), Vous devez = 2 000,00 DH (1 facture)
  // ---------------------------------------------------------------------------
  test('8. Accueil figures match exact receivables (3 500,00 DH) and payables (2 000,00 DH) across FR/AR and Desktop/Phone', async () => {
    test.setTimeout(90_000);

    // Desktop FR + Phone FR
    for (const p of [ownerDesktopFr, ownerPhoneFr]) {
      await p.goto('/a/accueil/accueil');
      await expect(p.locator('html')).toHaveAttribute('dir', 'ltr');
      const owed = p.locator('[data-tile="owed"]');
      const owe = p.locator('[data-tile="owe"]');
      await expect(owed).toBeVisible({ timeout: 15_000 });
      await expect(owed).toContainText('On vous doit');
      await expect.poll(async () => flat(await owed.textContent())).toContain('3500,00DH');
      await expect(owed).toContainText('1 facture');
      await expect(owe).toBeVisible();
      await expect(owe).toContainText('Vous devez');
      await expect.poll(async () => flat(await owe.textContent())).toContain('2000,00DH');
      await expect(owe).toContainText('1 facture');
    }

    // Phone 375px AR + Desktop AR
    for (const p of [ownerPhoneAr, ownerDesktopAr]) {
      await p.goto('/a/accueil/accueil');
      await expect(p.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(p.locator('html')).toHaveAttribute('lang', 'ar');
      const owed = p.locator('[data-tile="owed"]');
      const owe = p.locator('[data-tile="owe"]');
      await expect(owed).toBeVisible({ timeout: 15_000 });
      await expect(owed).toContainText('مستحقاتك لدى الزبناء');
      await expect.poll(async () => flat(await owed.textContent())).toContain('3500,00DH');
      await expect(owed).toContainText('1 فاتورة');
      await expect(owe).toBeVisible();
      await expect(owe).toContainText('مستحقات المورّدين');
      await expect.poll(async () => flat(await owe.textContent())).toContain('2000,00DH');
      await expect(owe).toContainText('1 فاتورة');
    }
  });

  // ---------------------------------------------------------------------------
  // 9. Customer statement (Relevé client figures & balance) (Desktop FR + Phone AR)
  // Opening = 0,00 DH | Invoice debit = 6 000,00 DH (bal 6 000,00) | Payment credit = 2 500,00 DH (bal 3 500,00) | Closing = 3 500,00 DH
  // ---------------------------------------------------------------------------
  test('9. Customer statement (Relevé client) shows exact invoice, payment, and running balance (Desktop FR + Phone AR)', async () => {
    test.setTimeout(60_000);

    // Desktop FR: select customer via UI picker
    await ownerDesktopFr.goto('/a/comptabilite/releve-client');
    await pickMany2One(ownerDesktopFr, 'Client', 'Atlas Menuiserie', createdCustomerName);
    await expect(ownerDesktopFr.getByTestId('statement-opening')).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => flat(await ownerDesktopFr.getByTestId('statement-opening').textContent())).toContain('0,00DH');
    const invRowFr = ownerDesktopFr.locator('tr[data-kind="invoice"]');
    await expect(invRowFr).toContainText(createdInvoiceNumber);
    await expect.poll(async () => flat(await invRowFr.textContent())).toContain('6000,00DH');
    const payRowFr = ownerDesktopFr.locator('tr[data-kind="payment"]');
    await expect(payRowFr).toContainText('Virement');
    await expect.poll(async () => flat(await payRowFr.textContent())).toContain('2500,00DH');
    await expect.poll(async () => flat(await payRowFr.textContent())).toContain('3500,00DH');
    await expect.poll(async () => flat(await ownerDesktopFr.getByTestId('statement-closing').textContent())).toContain('3500,00DH');

    // Phone 375px AR RTL
    await ownerPhoneAr.goto(`/a/comptabilite/releve-client?customer=${encodeURIComponent(createdCustomerId)}`);
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(ownerPhoneAr.getByTestId('statement-opening')).toContainText('الرصيد الافتتاحي', { timeout: 15_000 });
    await expect.poll(async () => flat(await ownerPhoneAr.getByTestId('statement-opening').textContent())).toContain('0,00DH');
    const invRowAr = ownerPhoneAr.locator('tr[data-kind="invoice"]');
    await expect(invRowAr).toContainText('فاتورة');
    await expect(invRowAr).toContainText(createdInvoiceNumber);
    await expect.poll(async () => flat(await invRowAr.textContent())).toContain('6000,00DH');
    const payRowAr = ownerPhoneAr.locator('tr[data-kind="payment"]');
    await expect(payRowAr).toContainText('تحويل بنكي');
    await expect.poll(async () => flat(await payRowAr.textContent())).toContain('2500,00DH');
    await expect(ownerPhoneAr.getByTestId('statement-closing')).toContainText('الرصيد الختامي');
    await expect.poll(async () => flat(await ownerPhoneAr.getByTestId('statement-closing').textContent())).toContain('3500,00DH');
  });

  // ---------------------------------------------------------------------------
  // 10. VAT report for the month (Rapport de taxes collected, deductible, net due)
  // Collected: Base HT 5 000,00 DH, TVA 1 000,00 DH (20%)
  // Deductible: Base HT 3 000,00 DH, TVA 600,00 DH (20%)
  // Net due = 1 000,00 - 600,00 = 400,00 DH
  // ---------------------------------------------------------------------------
  test('10. VAT report for the month shows exact collected (1 000,00 DH) and deductible (600,00 DH) VAT (Desktop FR + Phone AR)', async () => {
    test.setTimeout(60_000);

    // Desktop FR
    await ownerDesktopFr.goto('/a/comptabilite/rapport-taxes');
    const vatBandFr = ownerDesktopFr.locator('section[aria-label="TVA du mois"]');
    await expect(vatBandFr).toBeVisible({ timeout: 15_000 });
    const collectedRowFr = vatBandFr.getByRole('row', { name: /TVA collectée.*Factures clients/ });
    await expect(collectedRowFr).toBeVisible();
    await expect.poll(async () => flat(await collectedRowFr.textContent())).toContain('5000,00DH');
    await expect.poll(async () => flat(await collectedRowFr.textContent())).toContain('1000,00DH');
    const deductibleRowFr = vatBandFr.getByRole('row', { name: /TVA déductible.*Factures fournisseurs/ });
    await expect(deductibleRowFr).toBeVisible();
    await expect.poll(async () => flat(await deductibleRowFr.textContent())).toContain('3000,00DH');
    await expect.poll(async () => flat(await deductibleRowFr.textContent())).toContain('600,00DH');

    // Verify settled VAT band also shows collected & deductible settled figures (pro-rata payments)
    const settledBandFr = ownerDesktopFr.locator('section[aria-label="TVA réglée dans le mois"]');
    await expect(settledBandFr.getByRole('row', { name: /TVA collectée/ })).toBeVisible();
    await expect(settledBandFr.getByRole('row', { name: /TVA déductible/ })).toBeVisible();

    // Cross-check net VAT due from the real vat.summary API response: 100 000 - 60 000 = 40 000 centimes (400,00 DH)
    const today = todayDdMmYyyy(0).split('/');
    const vatApi = await op<{ lines: { side: string; vatCentimes: number }[] }>(ownerDesktopFr, 'vat.summary', {
      year: Number(today[2]),
      month: Number(today[1]),
    });
    expect(vatApi.status).toBe(200);
    const collectedCentimes = vatApi.data.lines.filter((l) => l.side === 'collected').reduce((acc, l) => acc + l.vatCentimes, 0);
    const deductibleCentimes = vatApi.data.lines.filter((l) => l.side === 'deductible').reduce((acc, l) => acc + l.vatCentimes, 0);
    expect(collectedCentimes).toBe(100_000);
    expect(deductibleCentimes).toBe(60_000);
    expect(collectedCentimes - deductibleCentimes).toBe(40_000);

    // Phone 375px AR RTL
    await ownerPhoneAr.goto('/a/comptabilite/rapport-taxes');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    const vatBandAr = ownerPhoneAr.locator('section[aria-label="الضريبة على القيمة المضافة للشهر"]');
    await expect(vatBandAr).toBeVisible({ timeout: 15_000 });
    const collectedRowAr = vatBandAr.getByRole('row', { name: /ضريبة محصّلة.*فواتير الزبناء/ });
    await expect(collectedRowAr).toBeVisible();
    await expect.poll(async () => flat(await collectedRowAr.textContent())).toContain('5000,00DH');
    await expect.poll(async () => flat(await collectedRowAr.textContent())).toContain('1000,00DH');
    const deductibleRowAr = vatBandAr.getByRole('row', { name: /ضريبة قابلة للخصم.*فواتير المورّدين/ });
    await expect(deductibleRowAr).toBeVisible();
    await expect.poll(async () => flat(await deductibleRowAr.textContent())).toContain('3000,00DH');
    await expect.poll(async () => flat(await deductibleRowAr.textContent())).toContain('600,00DH');
  });

  // ---------------------------------------------------------------------------
  // 11. Accountant file download (Dossier comptable real browser download)
  // Verifies real browser download, valid ZIP/XLSX structure, and posted documents inside sheets (FR + AR).
  // ---------------------------------------------------------------------------
  test('11. Accountant file download (Dossier comptable) delivers valid XLSX containing posted documents (Desktop FR + Phone AR)', async () => {
    test.setTimeout(90_000);

    // Desktop FR download
    await ownerDesktopFr.goto('/a/comptabilite/rapport-taxes');
    await expect(ownerDesktopFr.getByRole('heading', { name: 'Dossier comptable' })).toBeVisible({ timeout: 15_000 });
    const frDownloadPromise = ownerDesktopFr.waitForEvent('download');
    await ownerDesktopFr.getByRole('button', { name: 'Télécharger le dossier' }).click();
    await pinIfAsked(ownerDesktopFr, 'fr');
    const frDownload = await frDownloadPromise;
    expect(frDownload.suggestedFilename()).toMatch(/^mosaid-accountant-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const frPath = await frDownload.path();
    expect(frPath).toBeTruthy();
    const frEntries = unzipEntries(readFileSync(frPath!));
    const frWorkbook = frEntries.get('xl/workbook.xml') ?? '';
    expect(frWorkbook).toContain('Factures clients');
    expect(frWorkbook).toContain('Paiements clients');
    expect(frWorkbook).toContain('Factures fournisseurs');
    expect(frWorkbook).toContain('Paiements fournisseurs');
    expect(frWorkbook).toContain('Lisez-moi');
    const frAllXml = [...frEntries.values()].join('\n');
    expect(frAllXml).toContain(createdInvoiceNumber);
    expect(frAllXml).toContain(createdCustomerName);
    expect(frAllXml).toContain('6000.00');
    expect(frAllXml).toContain('2500.00');
    expect(frAllXml).toContain('FF-TOP12-001');
    expect(frAllXml).toContain('3600.00');
    expect(frAllXml).toContain('1600.00');

    // Phone 375px AR RTL download
    await ownerPhoneAr.goto('/a/comptabilite/rapport-taxes');
    await expect(ownerPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(ownerPhoneAr.getByRole('heading', { name: 'الملف المحاسبي' })).toBeVisible({ timeout: 15_000 });
    const arDownloadPromise = ownerPhoneAr.waitForEvent('download');
    await ownerPhoneAr.getByRole('button', { name: 'تنزيل الملف المحاسبي' }).click();
    await pinIfAsked(ownerPhoneAr, 'ar');
    const arDownload = await arDownloadPromise;
    expect(arDownload.suggestedFilename()).toMatch(/^mosaid-accountant-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const arPath = await arDownload.path();
    expect(arPath).toBeTruthy();
    const arEntries = unzipEntries(readFileSync(arPath!));
    const arWorkbook = arEntries.get('xl/workbook.xml') ?? '';
    expect(arWorkbook).toContain('فواتير الزبناء');
    expect(arWorkbook).toContain('فواتير الموردين');
    expect(arWorkbook).toContain('اقرأني');
    const arAllXml = [...arEntries.values()].join('\n');
    expect(arAllXml).toContain('rightToLeft="1"');
    expect(arAllXml).toContain(createdInvoiceNumber);
    expect(arAllXml).toContain('FF-TOP12-001');
  });

  // ---------------------------------------------------------------------------
  // 12. Read-only role sees data but NO write/create/confirm buttons (Desktop FR + Phone AR)
  // ---------------------------------------------------------------------------
  test('12a. Read-only role sees financial & stock data with ZERO write/confirm/create buttons on Accueil, Orders, Invoices, Bills, Inventory, and /new routes (Desktop FR + Phone AR)', async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await ensureTop12();

    readonlyDesktopFr = await enrolAndSignIn(browser, s.codes.readonlyDesktopFr, DESKTOP, 'fr');
    readonlyPhoneAr = await enrolAndSignIn(browser, s.codes.readonlyPhoneAr, PHONE, 'ar');

    // Desktop FR checks
    // Accueil: sees exact numbers
    await readonlyDesktopFr.goto('/a/accueil/accueil');
    await expect(readonlyDesktopFr.locator('[data-tile="owed"]')).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => flat(await readonlyDesktopFr.locator('[data-tile="owed"]').textContent()), { timeout: 15_000 }).toContain('3500,00DH');
    await expect.poll(async () => flat(await readonlyDesktopFr.locator('[data-tile="owe"]').textContent()), { timeout: 15_000 }).toContain('2000,00DH');

    // Ventes > Devis: remove default "Mes devis" filter -> sees owner's quote row
    await readonlyDesktopFr.goto('/a/ventes/devis');
    const clearMine = readonlyDesktopFr.getByRole('button', { name: 'Supprimer Mes devis' });
    if (await clearMine.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
      await clearMine.click();
    }
    await expect(readonlyDesktopFr.getByRole('row', { name: new RegExp(createdCustomerName) }).first()).toBeVisible({ timeout: 15_000 });

    // Ventes > Commandes/<id>: sees order, NO deliver / invoice / cancel buttons
    await readonlyDesktopFr.goto(`/a/ventes/commandes/${createdOrderId}`);
    await expect(readonlyDesktopFr.locator('.o-form-crumbs__current')).toContainText(/BC-/, { timeout: 15_000 });
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Créer une livraison' })).toHaveCount(0);
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Créer une facture' })).toHaveCount(0);
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Annuler' })).toHaveCount(0);

    // Ventes > Clients: sees customer; direct /new shows read-only notice with no Save button and API rejects writes with 403
    await readonlyDesktopFr.goto('/a/ventes/clients');
    await expect(readonlyDesktopFr.getByText(createdCustomerName).first()).toBeVisible({ timeout: 15_000 });
    await readonlyDesktopFr.goto('/a/ventes/clients/new');
    await expect(readonlyDesktopFr.getByText('Votre rôle permet de consulter cette liste.')).toBeVisible({ timeout: 15_000 });
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Enregistrer' })).toHaveCount(0);
    const deniedWrite = await op(readonlyDesktopFr, 'customers.create', { name: 'Should Fail RO', legal: { isCompany: true } });
    expect(deniedWrite.status).toBe(403);

    // Comptabilité > Factures clients/<id>: sees invoice + 3 500,00 DH due, NO pay/confirm/credit-note buttons
    await readonlyDesktopFr.goto(`/a/comptabilite/factures/${createdInvoiceId}`);
    await expect(readonlyDesktopFr.locator('.o-form-crumbs__current')).toContainText(createdInvoiceNumber, { timeout: 15_000 });
    await expect.poll(async () => flat(await readonlyDesktopFr.locator('.o-sheet').textContent()), { timeout: 15_000 }).toContain('3500,00DH');
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Confirmer' })).toHaveCount(0);
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Enregistrer un paiement' })).toHaveCount(0);
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Avoir' })).toHaveCount(0);

    // Comptabilité > Factures fournisseurs: sees bill + 2 000,00 DH due, NO Nouveau / Confirmer / Pay
    await readonlyDesktopFr.goto('/a/comptabilite/factures-fournisseurs');
    await expect(readonlyDesktopFr.getByRole('row', { name: /FF-TOP12-001/ }).first()).toBeVisible({ timeout: 15_000 });
    await expect(readonlyDesktopFr.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
    await readonlyDesktopFr.goto(`/a/comptabilite/factures-fournisseurs/${createdBillId}`);
    await expect.poll(async () => flat(await readonlyDesktopFr.locator('.o-sheet').textContent()), { timeout: 15_000 }).toContain('2000,00DH');
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Confirmer' })).toHaveCount(0);
    await expect(readonlyDesktopFr.getByRole('button', { name: 'Enregistrer un paiement' })).toHaveCount(0);

    // Inventaire > Réceptions, Interne, Ajustements: sees rows, NO Nouveau
    for (const path of ['/a/inventaire/receptions', '/a/inventaire/interne', '/a/inventaire/ajustements']) {
      await readonlyDesktopFr.goto(path);
      await expect(readonlyDesktopFr.locator('table tbody tr').first()).toBeVisible({ timeout: 15_000 });
      await expect(readonlyDesktopFr.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
    }

    // Phone 375px AR RTL read-only checks
    await readonlyPhoneAr.goto('/a/accueil/accueil');
    await expect(readonlyPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(readonlyPhoneAr.locator('[data-tile="owed"]')).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => flat(await readonlyPhoneAr.locator('[data-tile="owed"]').textContent()), { timeout: 15_000 }).toContain('3500,00DH');
    await expect.poll(async () => flat(await readonlyPhoneAr.locator('[data-tile="owe"]').textContent()), { timeout: 15_000 }).toContain('2000,00DH');

    await readonlyPhoneAr.goto(`/a/comptabilite/factures/${createdInvoiceId}`);
    await expect(readonlyPhoneAr.locator('.o-form-crumbs__current')).toContainText(createdInvoiceNumber, { timeout: 15_000 });
    await expect(readonlyPhoneAr.getByRole('button', { name: 'تسجيل أداء' })).toHaveCount(0);
    await expect(readonlyPhoneAr.getByRole('button', { name: 'تأكيد' })).toHaveCount(0);

    await readonlyPhoneAr.goto('/a/ventes/clients/new');
    await expect(readonlyPhoneAr.getByText('يمكنك الاطّلاع على هذه القائمة حسب صلاحياتك.')).toBeVisible({ timeout: 15_000 });
    await expect(readonlyPhoneAr.getByRole('button', { name: 'حفظ' })).toHaveCount(0);

    await readonlyPhoneAr.goto('/a/inventaire/ajustements');
    await expect(readonlyPhoneAr.locator('table tbody tr').first()).toBeVisible({ timeout: 15_000 });
    await expect(readonlyPhoneAr.getByRole('link', { name: 'جديد' })).toHaveCount(0);
  });

  test('12b. Read-only role sees ZERO Nouveau/جديد create button on Ventes Devis, Commandes, and Clients lists (Desktop FR + Phone AR)', async ({ browser }) => {
    test.setTimeout(60_000);
    if (!readonlyDesktopFr || !readonlyPhoneAr) {
      const s = await ensureTop12();
      readonlyDesktopFr ??= await enrolAndSignIn(browser, s.codes.readonlyDesktopFr, DESKTOP, 'fr');
      readonlyPhoneAr ??= await enrolAndSignIn(browser, s.codes.readonlyPhoneAr, PHONE, 'ar');
    }

    for (const path of ['/a/ventes/devis', '/a/ventes/commandes', '/a/ventes/clients']) {
      await readonlyDesktopFr.goto(path);
      await expect(readonlyDesktopFr.locator('.o-cp')).toBeVisible({ timeout: 15_000 });
      await expect(readonlyDesktopFr.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
    }

    for (const path of ['/a/ventes/devis', '/a/ventes/clients']) {
      await readonlyPhoneAr.goto(path);
      await expect(readonlyPhoneAr.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(readonlyPhoneAr.locator('.o-cp')).toBeVisible({ timeout: 15_000 });
      await expect(readonlyPhoneAr.getByRole('link', { name: 'جديد' })).toHaveCount(0);
    }
  });
});
