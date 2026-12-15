// Release Top 12 daily workflows against the REAL Fastify API + database (server.ts on PGlite).
// Covers Desktop (1280x631) AND Phone (375x812), French (LTR) AND Arabic (dir="rtl" + ar/*.json strings).
// Asserts exact visible numbers, statuses, balances, and real browser XLSX download bytes.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

const PIN = '482913';
const CONTROL_URL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? '8081'}`;

function words<T>(fr: T, ar: T): T {
  return test.info().project.use.locale === 'ar' ? ar : fr;
}

interface Top12Env {
  storeMainId: string;
  storeSecondId: string;
  codes: { owner: string; checker: string; reader: string };
}

test.use({ timezoneId: 'Africa/Casablanca' });

// Compare a whole formatted money value. A wrong balance of 13 500 must fail an expectation of 3 500.
async function amount(scope: Locator, value: string): Promise<void> {
  const grouped = value.replace(/\B(?=(\d{3})+,)/g, '\\s*');
  await expect(scope.getByText(new RegExp(`^${grouped}\\s*DH$`)).first()).toBeVisible({ timeout: 15_000 });
}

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

async function confirmCustomerInvoice(page: Page) {
  await page.getByRole('button', { name: words('Confirmer', 'تأكيد'), exact: true }).click();
  const dialog = page.getByRole('dialog', { name: words('Confirmer cette facture ?', 'تأكيد هذه الفاتورة؟') });
  await expect(dialog).toBeVisible();
  await amount(dialog, '6000,00');
  await dialog.getByRole('button', { name: words('Confirmer la facture', 'تأكيد الفاتورة'), exact: true }).click();
}

async function pinIfAsked(page: Page): Promise<void> {
  const pinInput = page.getByLabel(words(/^Code PIN/, /^رمز PIN/));
  const asked = await pinInput.waitFor({ state: 'visible', timeout: 6000 }).then(() => true, () => false);
  if (asked) {
    await pinInput.fill(PIN);
    await page.getByRole('button', { name: words('Valider', 'تأكيد'), exact: true }).click();
    await expect(pinInput).toHaveCount(0, { timeout: 15_000 });
  }
}

async function enrolAndSignIn(browser: Browser, code: string): Promise<Page> {
  const { viewport, baseURL, locale } = test.info().project.use;
  if (!viewport || !baseURL) throw new Error('The release project requires a viewport and web origin');
  const ctx = await browser.newContext({ viewport, baseURL, locale, timezoneId: 'Africa/Casablanca', acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await expect(page.getByLabel(/^(Code PIN|رمز PIN)/)).toBeVisible();
  if (await page.locator('html').getAttribute('lang') !== locale) {
    await page.locator(`button[lang="${locale}"]`).click();
  }
  await expect(page.locator('html')).toHaveAttribute('lang', words('fr', 'ar'));
  await expect(page.locator('html')).toHaveAttribute('dir', words('ltr', 'rtl'));
  expect(await page.evaluate(() => window.innerWidth)).toBe(viewport.width);
  await page.getByLabel(words(/^Code PIN/, /^رمز PIN/)).fill(PIN);
  await page.getByLabel(words(/encore une fois/, /مرة أخرى/)).fill(PIN);
  await page.getByRole('button', { name: words('Enregistrer le code PIN', 'حفظ رمز PIN') }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 15_000 });
  return page;
}

/** Pick an option in a Many2One combobox by typing text and clicking the matching option. */
async function pickMany2One(page: Page, comboboxLabel: string | RegExp, searchText: string, optionText: string | RegExp): Promise<void> {
  const box = page.getByRole('combobox', { name: comboboxLabel });
  await box.click();
  await box.fill(searchText);
  // A quick-create action can contain the same text before the search results arrive.
  const opt = page.getByRole('option', { name: optionText }).and(page.locator('.o-m2o__option:not(.o-m2o__create)')).first();
  await expect(opt).toBeVisible({ timeout: 10_000 });
  await opt.dispatchEvent('mousedown');
  await expect(opt).toBeHidden();
  await box.blur();
}

/** Checker approves the waiting text_check for a subject via the Vérification screen. */
async function approveCheckOnScreen(checker: Page, subjectId: string): Promise<void> {
  const waiting = await op<{ id: string; subjectId: string }[]>(checker, 'checks.waiting', {});
  expect(waiting.status).toBe(200);
  const item = waiting.data.find((w) => w.subjectId === subjectId);
  expect(item, `expected waiting check for ${subjectId}`).toBeTruthy();
  await checker.goto(`/a/verification/attente?c=${item!.id}`);
  await checker.getByRole('button', { name: words('Approuver', 'مصادقة') }).click();
  await expect(checker.locator('.o-verif__state')).toContainText(words('Approuvée', 'مصادق عليه'));
}

test.describe.serial('Daily Top 12 on the real API', () => {
  let s: Top12Env;
  let owner: Page;
  let checkerPage: Page;
  let reader: Page;
  let createdCustomerName: string;
  let createdCustomerId: string;
  let createdOrderId: string;
  let createdInvoiceId: string;
  let createdInvoiceNumber: string;
  let createdBillId: string;

  test.beforeAll(async () => {
    const setup = await fetch(`${CONTROL_URL}/top12/setup`, { method: 'POST' });
    expect(setup.status, 'control /top12/setup').toBe(200);
    s = await setup.json() as Top12Env;
    createdCustomerName = words('Atlas Menuiserie Test', 'زبون اختبار الهاتف');
  });

  test.afterAll(async () => {
    for (const page of [owner, checkerPage, reader]) {
      if (page) await page.context().close();
    }
  });

  test('1. Enrol and sign in again with the daily PIN', async ({ browser }) => {
    owner = await enrolAndSignIn(browser, s.codes.owner);
    await owner.getByRole('button', { name: words('Menu utilisateur', 'قائمة المستخدم') }).click();
    await owner.getByRole('menuitem', { name: words('Se déconnecter', 'تسجيل الخروج') }).click();
    await expect(owner.getByRole('heading', { name: words('Connexion', 'تسجيل الدخول') })).toBeVisible();
    expect(await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(2);
    await owner.getByLabel(words(/^Code PIN/, /^رمز PIN/)).fill(PIN);
    await owner.getByRole('button', { name: words('Se connecter', 'تسجيل الدخول') }).click();
    await expect(owner.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 20_000 });
    checkerPage = await enrolAndSignIn(browser, s.codes.checker);
  });

  test('2. Create a customer', async () => {
    test.setTimeout(90_000);

    // create Atlas Menuiserie Test with full Moroccan synthetic legal details + 30 days terms
    await owner.goto('/a/ventes/clients');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await expect(owner).toHaveURL(/\/a\/ventes\/clients\/new$/);
    await owner.getByLabel(words(/^Nom/, /^الاسم/)).fill(createdCustomerName);
    await owner.getByLabel(words('Adresse', 'العنوان')).fill('15 Bd Zerktouni');
    await owner.getByLabel(words('Ville', 'المدينة'), { exact: true }).fill('Casablanca');
    await owner.getByLabel('ICE').fill('000000000000101');
    await owner.getByLabel(words('Raison sociale', 'التسمية القانونية')).fill('Atlas Menuiserie Test SARL');
    await owner.getByLabel(words('Téléphone', 'الهاتف')).fill('+212600000101');
    await owner.getByLabel(words(/Délai de paiement/, /أجل الأداء/)).fill('30');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/ventes\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdCustomerId = owner.url().split('/').pop()!;
    // Visible customer values & Checker waiting banner
    await expect(owner.getByLabel('ICE')).toHaveValue('000000000000101');
    await expect(owner.getByLabel(words('Raison sociale', 'التسمية القانونية'))).toHaveValue('Atlas Menuiserie Test SARL');
    await expect(owner.locator('.o-form-banner')).toBeVisible();

    // Checker approves customer legal details so official invoices can be posted to this customer
    await approveCheckOnScreen(checkerPage, createdCustomerId);
  });

  test('5. Receive goods into a store', async () => {
    test.setTimeout(90_000);

    // receive 20 Planche bois into Dépôt for 2 400,00 DH TTC
    await owner.goto('/a/inventaire/receptions');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await pickMany2One(owner, words('Réception de', 'استلام من'), 'Fournisseur', 'Fournisseur 1');
    await owner.getByRole('button', { name: words('Ajouter un produit', 'إضافة منتج') }).click();
    await pickMany2One(owner, words('Produit 1', 'المنتج 1'), 'Planche', 'Planche bois');
    await owner.getByLabel(words('Quantité 1', 'الكمية 1')).fill('20');
    await owner.getByLabel(words('Montant TTC 1', 'المبلغ شامل الضريبة 1')).fill('2400,00');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Brouillon', 'مسودة'));

    await owner.getByRole('button', { name: words('Valider', 'مصادقة'), exact: true }).click();
    await pinIfAsked(owner);
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مكتمل'), { timeout: 15_000 });
    await expect(owner.locator('.o-form-crumbs__current')).toContainText(/BRF-/);

    // Verify stock on hand shows exactly 20 Planche bois at Dépôt
    await owner.goto('/a/inventaire/emplacements');
    const woodRow = owner.getByRole('row', { name: /Dépôt.*Planche bois|Planche bois.*Dépôt/ });
    await expect(woodRow).toBeVisible({ timeout: 10_000 });
    await expect(woodRow.locator('[data-col="qty"]')).toHaveText('20,00');

    await owner.goto('/a/inventaire/receptions');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await pickMany2One(owner, words('Réception de', 'استلام من'), 'Fournisseur', 'Fournisseur 1');
    await owner.getByRole('button', { name: words('Ajouter un produit', 'إضافة منتج') }).click();
    await pickMany2One(owner, words('Produit 1', 'المنتج 1'), 'Vis', 'Vis');
    await owner.getByLabel(words('Quantité 1', 'الكمية 1')).fill('10');
    await owner.getByLabel(words('Montant TTC 1', 'المبلغ شامل الضريبة 1')).fill('120,00');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Brouillon', 'مسودة'));

    await owner.getByRole('button', { name: words('Valider', 'مصادقة'), exact: true }).click();
    await pinIfAsked(owner);
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مكتمل'), { timeout: 15_000 });
    await expect(owner.locator('.o-form-crumbs__current')).toContainText(/BRF-/);

    await owner.goto('/a/inventaire/emplacements');
    await expect(owner.getByRole('row', { name: /Vis/ }).locator('[data-col="qty"]')).toHaveText('10,00');
  });
  // ---------------------------------------------------------------------------
  // 3. Quote -> order -> delivery -> invoice -> record a payment
  // 5 x 1 200,00 DH TTC (pricesIncludeVat=true) = 6 000,00 DH TTC (5 000,00 HT + 1 000,00 TVA 20%)
  // Partial payment 2 500,00 DH -> Open balance = 3 500,00 DH
  // ---------------------------------------------------------------------------
  test('3. Quote -> order -> delivery -> invoice -> record payment', async () => {
    test.setTimeout(150_000);

    // 3a. Quote
    await owner.goto('/a/ventes/devis');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await pickMany2One(owner, words('Client', 'الزبون'), createdCustomerName, createdCustomerName);
    await expect(owner.getByRole('combobox', { name: words('Client', 'الزبون') })).toHaveValue(createdCustomerName);
    // New quotes already provide their first line.
    await expect(owner.getByRole('combobox', { name: words('Produit 1', 'المنتج 1') })).toBeVisible();
    await pickMany2One(owner, words('Produit 1', 'المنتج 1'), 'Planche', 'Planche bois');
    await owner.getByLabel(words('Quantité 1', 'الكمية 1')).fill('5');
    await owner.getByLabel(words('Prix unitaire 1', 'ثمن الوحدة 1')).fill('1200,00');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    // Assert visible HT / TVA / TTC on the quote sheet
    const quoteSheet = owner.locator('.o-sheet');
    await amount(quoteSheet, '5000,00');
    await amount(quoteSheet, '1000,00');
    await amount(quoteSheet, '6000,00');

    // 3b. Confirm quote -> sales order
    await owner.getByRole('button', { name: words('Confirmer', 'تأكيد'), exact: true }).click();
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Bon de commande', 'طلبية'), { timeout: 15_000 });
    await owner.locator('.o-smart', { hasText: words('Commande', 'الطلبية') }).click();
    await expect(owner).toHaveURL(/\/a\/ventes\/commandes\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdOrderId = owner.url().split('/').pop()!;
    await expect(owner.locator('.o-form-crumbs__current')).toContainText(/BC-/);

    // 3c. Create and validate delivery note (5 Planche bois leaving Dépôt -> 15 left)
    await owner.getByRole('button', { name: words('Créer une livraison', 'إنشاء وصل تسليم') }).click();
    const delivDialog = owner.getByRole('dialog', { name: words('Créer une livraison', 'إنشاء وصل تسليم') });
    await expect(delivDialog).toBeVisible();
    await expect(delivDialog.getByRole('textbox')).toHaveValue('5');
    await delivDialog.getByRole('button', { name: words(/Créer/, /إنشاء/) }).click();
    await expect(owner).toHaveURL(/\/a\/inventaire\/livraisons\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await owner.getByRole('button', { name: words('Valider', 'مصادقة'), exact: true }).click();
    await pinIfAsked(owner);
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مكتمل'), { timeout: 15_000 });
    await expect(owner.locator('.o-form-crumbs__current')).toContainText(/BL-/);

    // 3d. Create invoice from posted delivery note -> post invoice
    await owner.getByRole('button', { name: words('Créer une facture', 'إنشاء فاتورة') }).click();
    const invDialog = owner.getByRole('dialog', { name: words(/Créer/, /إنشاء/) });
    await expect(invDialog).toBeVisible();
    await invDialog.getByRole('button', { name: words(/Créer une facture en brouillon/, /إنشاء فاتورة مسودة/) }).click();
    await expect(owner).toHaveURL(/\/a\/(comptabilite|ventes)\/factures\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdInvoiceId = owner.url().split('/').pop()!;
    await amount(owner.locator('.o-sheet'), '6000,00');

    // Fill required due date mention on the draft invoice and save before posting
    const invDueDate = owner.getByLabel(words(/Date d.échéance/, /تاريخ الاستحقاق/));
    await invDueDate.fill(todayDdMmYyyy(30));
    await invDueDate.press('Enter');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true })).toHaveCount(0, { timeout: 10_000 });

    // First invoice for a new customer triggers check_required -> request check -> Checker approves -> Confirmer
    await confirmCustomerInvoice(owner);
    await pinIfAsked(owner);
    const reqCheckBtn = owner.getByRole('dialog').getByRole('button', { name: words(/Demander la vérification/, /طلب التحقق/) });
    const needsCheck = await reqCheckBtn.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
    if (needsCheck) {
      await reqCheckBtn.click();
      await expect(owner.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
      await approveCheckOnScreen(checkerPage, createdInvoiceId);
      await owner.reload();
      await confirmCustomerInvoice(owner);
      await pinIfAsked(owner);
    }
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Comptabilisé', 'مقيّدة'), { timeout: 15_000 });
    createdInvoiceNumber = ((await owner.locator('.o-form-crumbs__current').textContent()) ?? '').trim();
    expect(createdInvoiceNumber).toMatch(/FA-/);
    await amount(owner.locator('.o-sheet'), '6000,00');

    // 3e. Record partial payment of 2 500,00 DH (Virement) -> open balance becomes 3 500,00 DH
    await owner.getByRole('button', { name: words('Enregistrer un paiement', 'تسجيل أداء'), exact: true }).and(owner.locator('button:not(.o-next__btn)')).click();
    const payDialog = owner.getByRole('dialog', { name: words('Enregistrer un paiement', 'تسجيل أداء') });
    await expect(payDialog).toBeVisible();
    await payDialog.getByLabel(words('Montant', 'المبلغ')).fill('2500,00');
    await payDialog.getByRole('button', { name: words('Créer un paiement', 'إنشاء أداء') }).click();
    await pinIfAsked(owner);
    await expect(payDialog).toHaveCount(0, { timeout: 15_000 });
    await amount(owner.locator('.o-sheet'), '2500,00');
    await amount(owner.locator('.o-sheet'), '3500,00');
  });
  // 4. Supplier bill -> pay it
  // 3 000,00 DH HT + 600,00 DH TVA (20%) = 3 600,00 DH TTC
  // Partial payment 1 600,00 DH -> Open balance = 2 000,00 DH
  // ---------------------------------------------------------------------------
  test('4. Supplier bill -> confirm -> pay it', async () => {
    test.setTimeout(120_000);

    await owner.goto('/a/comptabilite/factures-fournisseurs');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await pickMany2One(owner, words('Fournisseur', 'المورّد'), 'Fournisseur', 'Fournisseur 1');
    await owner.getByLabel(words('Référence de la facture', 'مرجع الفاتورة')).fill('FF-TOP12-001');
    const invDate = owner.getByLabel(words('Date de facturation', 'تاريخ الفاتورة'));
    await invDate.fill(todayDdMmYyyy(0));
    await invDate.press('Enter');
    const dueDate = owner.getByLabel(words(/Date d'échéance/, /تاريخ الاستحقاق/));
    await dueDate.fill(todayDdMmYyyy(30));
    await dueDate.press('Enter');

    await owner.getByRole('button', { name: words('Ajouter un produit', 'إضافة منتج') }).click();
    await owner.getByLabel(words('Libellé 1', 'البيان 1')).fill('Fourniture atelier');
    await owner.getByLabel(words('Quantité 1', 'الكمية 1'), { exact: true }).fill('1');
    await owner.getByLabel(words('Hors taxes 1', 'دون ضريبة (HT) 1'), { exact: true }).fill('3000,00');
    await owner.getByLabel(words('Taux de TVA 1', 'الضرائب 1'), { exact: true }).selectOption('2000');

    // Assert live totals before saving
    await amount(owner.locator('.o-sheet'), '3000,00');
    await amount(owner.locator('.o-sheet'), '600,00');
    await amount(owner.locator('.o-sheet'), '3600,00');

    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/comptabilite\/factures-fournisseurs\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    createdBillId = owner.url().split('/').pop()!;

    // Manual bill without file requires Checker approval before confirmation
    await owner.getByRole('button', { name: words('Demander la vérification', 'طلب التدقيق والمصادقة') }).click();
    await approveCheckOnScreen(checkerPage, createdBillId);
    await owner.reload();

    await owner.getByRole('button', { name: words('Confirmer', 'تأكيد'), exact: true }).click();
    await pinIfAsked(owner);
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Comptabilisé', 'مصادق عليه'), { timeout: 15_000 });

    // Record supplier payment of 1 600,00 DH (Virement) -> open balance becomes 2 000,00 DH
    await owner.getByRole('button', { name: words('Enregistrer un paiement', 'تسجيل أداء'), exact: true }).and(owner.locator('button:not(.o-next__btn)')).click();
    const payDialog = owner.getByRole('dialog', { name: words('Enregistrer un paiement', 'تسجيل أداء') });
    await expect(payDialog).toBeVisible();
    await payDialog.getByLabel(words('Montant', 'المبلغ')).fill('1600,00');
    await payDialog.getByRole('button', { name: words('Créer un paiement', 'إنشاء أداء') }).click();
    await pinIfAsked(owner);
    await expect(payDialog).toHaveCount(0, { timeout: 15_000 });
    await amount(owner.locator('.o-sheet'), '1600,00');
    await amount(owner.locator('.o-sheet'), '2000,00');
    await expect(owner.locator('.o-sheet')).toContainText('FF-TOP12-001');
  });

  test('6. Transfer between stores', async () => {
    test.setTimeout(90_000);

    // transfer 4 Planche bois from Dépôt to Dépôt Nord
    await owner.goto('/a/inventaire/interne');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await owner.getByLabel(words("Emplacement d'origine", "مستودع المصدر")).selectOption(s.storeMainId);
    await owner.getByLabel(words('Emplacement de destination', 'مستودع الوجهة')).selectOption(s.storeSecondId);
    await pickMany2One(owner, words('Produit 1', 'المنتج 1'), 'Planche', 'Planche bois');
    await owner.getByLabel(words('Quantité 1', 'الكمية 1')).fill('4');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await pinIfAsked(owner);
    await expect(owner).toHaveURL(/\/a\/inventaire\/interne\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مكتمل'));

    await owner.goto('/a/inventaire/emplacements');
    await expect(owner.getByRole('row', { name: /Dépôt\b(?! Nord).*Planche bois/ }).locator('[data-col="qty"]')).toHaveText('11,00', { timeout: 15_000 });
    await expect(owner.getByRole('row', { name: /Dépôt Nord.*Planche bois/ }).locator('[data-col="qty"]')).toHaveText('4,00', { timeout: 15_000 });

    // transfer 4 Planche bois from Dépôt to Dépôt Nord
    await owner.goto('/a/inventaire/interne');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await owner.getByLabel(words("Emplacement d'origine", "مستودع المصدر")).selectOption(s.storeSecondId);
    await owner.getByLabel(words('Emplacement de destination', 'مستودع الوجهة')).selectOption(s.storeMainId);
    await pickMany2One(owner, words('Produit 1', 'المنتج 1'), 'Planche', 'Planche bois');
    await owner.getByLabel(words('Quantité 1', 'الكمية 1')).fill('1');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await pinIfAsked(owner);
    await expect(owner).toHaveURL(/\/a\/inventaire\/interne\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مكتمل'));

    await owner.goto('/a/inventaire/emplacements');
    await expect(owner.getByRole('row', { name: /Dépôt\b(?! Nord).*Planche bois/ }).locator('[data-col="qty"]')).toHaveText('12,00', { timeout: 15_000 });
    await expect(owner.getByRole('row', { name: /Dépôt Nord.*Planche bois/ }).locator('[data-col="qty"]')).toHaveText('3,00', { timeout: 15_000 });
  });

  test('7. Zone stock count', async () => {
    test.setTimeout(90_000);

    // zone count on Dépôt with code prefix WOOD (excludes Vis!)
    await owner.goto('/a/inventaire/ajustements');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await owner.getByLabel(words('Emplacement', 'الموقع')).selectOption(s.storeMainId);
    await owner.getByLabel(words('Articles', 'المواد')).selectOption('area');
    await owner.getByLabel(words('Référence commence par', 'المرجع يبدأ بـ')).fill('WOOD');
    await expect(owner.locator('.o-sheet')).toContainText(words(/1 article/, /1 مادة/), { timeout: 10_000 });
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/inventaire\/ajustements\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    // Sheet shows Planche bois expected 12 and NOT Vis
    await expect(owner.locator('.o-count__area')).toContainText('WOOD');
    const phone = owner.viewportSize()?.width === 375;
    const countLines = owner.locator(phone ? '.o-count__cards' : '.o-count__table');
    await expect(countLines).toBeVisible();
    await expect(countLines).toContainText('Planche bois');
    await expect(countLines).toContainText('12');
    await expect(countLines).not.toContainText('Vis');

    // Type counted = 10 -> diff -2 -> pick reason Casse -> wait until server stock_counts.get reports missingReason === 0 -> validate with PIN
    const qtyInput = owner.getByLabel(words(/Compté Planche bois/, /المعدود Planche bois/));
    await qtyInput.fill('10');
    await Promise.all([
      owner.waitForResponse((r) => r.url().includes('/v1/op/stock_counts.save_lines') && r.status() === 200),
      qtyInput.press('Enter'),
    ]);
    await expect(owner.locator('.o-count__diff')).toHaveText('-2');
    const firstReasonSynced = owner.waitForResponse(async (r) => {
      if (!r.url().includes('/v1/op/stock_counts.get') || r.status() !== 200) return false;
      const body = (await r.json().catch(() => null)) as { data?: { summary?: { counted?: number; missingReason?: number } } } | null;
      return body?.data?.summary?.counted === 1 && body?.data?.summary?.missingReason === 0;
    });
    await owner.getByLabel(words(/Motif Planche bois/, /السبب Planche bois/)).selectOption('breakage');
    await firstReasonSynced;
    await expect(owner.locator('.o-count__summary')).toContainText(words('1 compté sur 1', '1 معدود من 1'));
    await expect(owner.locator('.o-count__summary')).toContainText(words('1 écart', '1 فرق'));

    await owner.getByRole('button', { name: words(/Valider l.inventaire/, /المصادقة على الجرد/) }).click();
    await pinIfAsked(owner);
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مُصادَق'), { timeout: 15_000 });
    await expect(owner.locator('.o-form-crumbs__current')).toContainText(/INV-/);

    // Stock at Dépôt updated from 12 to 10
    await owner.goto('/a/inventaire/emplacements');
    await expect(owner.getByRole('row', { name: /Dépôt\b(?! Nord).*Planche bois/ }).locator('[data-col="qty"]')).toHaveText('10,00', { timeout: 15_000 });

    // Count the second warehouse separately, adding one unit.
    await owner.goto('/a/inventaire/ajustements');
    await owner.getByRole('link', { name: words('Nouveau', 'جديد') }).click();
    await owner.getByLabel(words('Emplacement', 'الموقع')).selectOption(s.storeSecondId);
    await owner.getByLabel(words('Articles', 'المواد')).selectOption('area');
    await owner.getByLabel(words('Référence commence par', 'المرجع يبدأ بـ')).fill('WOOD');
    await owner.getByRole('button', { name: words('Enregistrer', 'حفظ'), exact: true }).click();
    await expect(owner).toHaveURL(/\/a\/inventaire\/ajustements\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    await expect(countLines).toBeVisible();
    await expect(countLines).toContainText('3');
    const secondQty = owner.getByLabel(words(/Compté Planche bois/, /المعدود Planche bois/));
    const saved = owner.waitForResponse(r => r.url().endsWith('/v1/op/stock_counts.save_lines') && r.ok());
    if (phone) {
      await owner.getByRole('button', { name: words(/Ajouter 1 Planche bois/, /زيادة 1 Planche bois/) }).click();
    } else {
      await secondQty.fill('4');
      await secondQty.press('Enter');
    }
    await saved;
    await expect(owner.locator('.o-count__diff')).toHaveText('+1');
    const secondReasonSynced = owner.waitForResponse(async (r) => {
      if (!r.url().includes('/v1/op/stock_counts.get') || r.status() !== 200) return false;
      const body = (await r.json().catch(() => null)) as { data?: { summary?: { counted?: number; missingReason?: number } } } | null;
      return body?.data?.summary?.counted === 1 && body?.data?.summary?.missingReason === 0;
    });
    await owner.getByLabel(words(/Motif Planche bois/, /السبب Planche bois/)).selectOption('count');
    await secondReasonSynced;
    await expect(owner.locator('.o-count__summary')).toContainText(words('1 compté sur 1', '1 معدود من 1'));
    await expect(owner.locator('.o-count__summary')).toContainText(words('1 écart', '1 فرق'));

    await owner.getByRole('button', { name: words(/Valider l.inventaire/, /المصادقة على الجرد/) }).click();
    await pinIfAsked(owner);
    await expect(owner.locator('.o-statusbar__step[aria-current="step"]')).toHaveText(words('Validé', 'مُصادَق'), { timeout: 15_000 });
    await expect(owner.locator('.o-form-crumbs__current')).toContainText(/INV-/);
    await owner.goto('/a/inventaire/emplacements');
    await expect(owner.getByRole('row', { name: /Dépôt Nord.*Planche bois/ }).locator('[data-col="qty"]')).toHaveText('4,00', { timeout: 15_000 });
  });

  test('8. Accueil figures match exact receivables (3 500,00 DH) and payables (2 000,00 DH)', async () => {
    test.setTimeout(90_000);

    await owner.goto('/a/accueil/accueil');
    const owed = owner.locator('[data-tile="owed"]');
    const owe = owner.locator('[data-tile="owe"]');
    await expect(owed).toContainText(words('On vous doit', 'مستحقاتك لدى الزبناء'));
    await expect(owe).toContainText(words('Vous devez', 'مستحقات المورّدين'));
    await expect(owed).toContainText(words('1 facture', '1 فاتورة'));
    await expect(owe).toContainText(words('1 facture', '1 فاتورة'));
    await amount(owed, '3500,00');
    await amount(owe, '2000,00');
  });

  test('9. Customer statement (Relevé client) shows exact invoice, payment, and running balance', async () => {
    test.setTimeout(60_000);

    // select customer via UI picker
    await owner.goto('/a/comptabilite/releve-client');
    await pickMany2One(owner, words('Client', 'الزبون'), createdCustomerName, createdCustomerName);
    await expect(owner.getByTestId('statement-opening')).toBeVisible({ timeout: 15_000 });
    await amount(owner.getByTestId('statement-opening'), '0,00');
    const invoiceRow = owner.locator('tr[data-kind="invoice"]');
    await expect(invoiceRow).toContainText(createdInvoiceNumber);
    await amount(invoiceRow, '6000,00');
    const paymentRow = owner.locator('tr[data-kind="payment"]');
    await expect(paymentRow).toContainText(words('Virement', 'تحويل بنكي'));
    await amount(paymentRow, '2500,00');
    await amount(paymentRow, '3500,00');
    await amount(owner.getByTestId('statement-closing'), '3500,00');
  });

  test('10. VAT report for the month shows exact collected (1 000,00 DH) and deductible (600,00 DH) VAT', async () => {
    test.setTimeout(60_000);

    await owner.goto('/a/comptabilite/rapport-taxes');
    const vatBand = owner.getByRole('region', { name: words('TVA du mois', 'الضريبة على القيمة المضافة للشهر') });
    await expect(vatBand).toBeVisible({ timeout: 15_000 });
    const collectedRow = vatBand.getByRole('row', { name: words(/TVA collectée.*Factures clients/, /ضريبة محصّلة.*فواتير الزبناء/) });
    await expect(collectedRow).toBeVisible();
    await amount(collectedRow, '5000,00');
    await amount(collectedRow, '1000,00');
    const deductibleRow = vatBand.getByRole('row', { name: words(/TVA déductible.*Factures fournisseurs/, /ضريبة قابلة للخصم.*فواتير المورّدين/) });
    await expect(deductibleRow).toBeVisible();
    await amount(deductibleRow, '3000,00');
    await amount(deductibleRow, '600,00');

    // Verify settled VAT band also shows collected & deductible settled figures (pro-rata payments)
    const settledBand = owner.getByRole('region', { name: words('TVA réglée dans le mois', 'الضريبة على القيمة المضافة المؤداة في الشهر') });
    await expect(settledBand.getByRole('row', { name: words(/TVA collectée/, /ضريبة محصّلة/) })).toBeVisible();
    await expect(settledBand.getByRole('row', { name: words(/TVA déductible/, /ضريبة قابلة للخصم/) })).toBeVisible();

    // Cross-check net VAT due from the real vat.summary API response: 100 000 - 60 000 = 40 000 centimes (400,00 DH)
    const today = todayDdMmYyyy(0).split('/');
    const vatApi = await op<{ lines: { side: string; vatCentimes: number }[] }>(owner, 'vat.summary', {
      year: Number(today[2]),
      month: Number(today[1]),
    });
    expect(vatApi.status).toBe(200);
    const collectedCentimes = vatApi.data.lines.filter((l) => l.side === 'collected').reduce((acc, l) => acc + l.vatCentimes, 0);
    const deductibleCentimes = vatApi.data.lines.filter((l) => l.side === 'deductible').reduce((acc, l) => acc + l.vatCentimes, 0);
    expect(collectedCentimes).toBe(100_000);
    expect(deductibleCentimes).toBe(60_000);
    expect(collectedCentimes - deductibleCentimes).toBe(40_000);
  });

  test('11. Accountant file download (Dossier comptable) delivers valid XLSX containing posted documents', async () => {
    test.setTimeout(90_000);

    // Download in the active UI language
    await owner.goto('/a/comptabilite/rapport-taxes');
    await expect(owner.getByRole('heading', { name: words('Dossier comptable', 'الملف المحاسبي') })).toBeVisible({ timeout: 15_000 });
    const downloadPromise = owner.waitForEvent('download');
    await owner.getByRole('button', { name: words('Télécharger le dossier', 'تنزيل الملف المحاسبي') }).click();
    await pinIfAsked(owner);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^mosaid-accountant-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const entries = unzipEntries(readFileSync(filePath!));
    const workbook = entries.get('xl/workbook.xml') ?? '';
    expect(workbook).toContain(words('Factures clients', 'فواتير الزبناء'));
    expect(workbook).toContain(words('Paiements clients', 'أداءات الزبناء'));
    expect(workbook).toContain(words('Factures fournisseurs', 'فواتير الموردين'));
    expect(workbook).toContain(words('Paiements fournisseurs', 'أداءات الموردين'));
    expect(workbook).toContain(words('Lisez-moi', 'اقرأني'));
    const allXml = [...entries.values()].join('\n');
    expect(allXml).toContain(createdInvoiceNumber);
    expect(allXml).toContain(createdCustomerName);
    expect(allXml).toContain('6000.00');
    expect(allXml).toContain('2500.00');
    expect(allXml).toContain('FF-TOP12-001');
    expect(allXml).toContain('3600.00');
    expect(allXml).toContain('1600.00');

    if (test.info().project.use.locale === 'ar') expect(allXml).toContain('rightToLeft="1"');
  });

  test('12a. Read-only roles see the posted figures and cannot write', async ({ browser }) => {
    test.setTimeout(120_000);
    reader = await enrolAndSignIn(browser, s.codes.reader);
    // Accueil: sees exact numbers
    await reader.goto('/a/accueil/accueil');
    await expect(reader.locator('[data-tile="owed"]')).toBeVisible({ timeout: 15_000 });
    await amount(reader.locator('[data-tile="owed"]'), '3500,00');
    await amount(reader.locator('[data-tile="owe"]'), '2000,00');

    // Ventes > Devis: remove default "Mes devis" filter -> sees owner's quote row
    await reader.goto('/a/ventes/devis');
    const clearMine = reader.getByRole('button', { name: words('Supprimer Mes devis', 'إزالة عروض أثماني') });
    if (await clearMine.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
      await clearMine.click();
    }
    await expect(reader.getByRole('row', { name: new RegExp(createdCustomerName) }).first()).toBeVisible({ timeout: 15_000 });

    // Ventes > Commandes/<id>: sees order, NO deliver / invoice / cancel buttons
    await reader.goto(`/a/ventes/commandes/${createdOrderId}`);
    await expect(reader.locator('.o-form-crumbs__current')).toContainText(/BC-/, { timeout: 15_000 });
    await expect(reader.getByRole('button', { name: words('Créer une livraison', 'إنشاء وصل تسليم') })).toHaveCount(0);
    await expect(reader.getByRole('button', { name: words('Créer une facture', 'إنشاء فاتورة') })).toHaveCount(0);
    await expect(reader.getByRole('button', { name: words('Annuler', 'إلغاء') })).toHaveCount(0);

    // Ventes > Clients: sees customer; direct /new shows read-only notice with no Save button and API rejects writes with 403
    await reader.goto('/a/ventes/clients');
    await expect(reader.getByText(createdCustomerName).first()).toBeVisible({ timeout: 15_000 });
    await reader.goto('/a/ventes/clients/new');
    await expect(reader.getByText(words('Votre rôle vous permet seulement de consulter cette liste.', 'يمكنك الاطّلاع على هذه القائمة حسب صلاحياتك.'))).toBeVisible({ timeout: 15_000 });
    await expect(reader.getByRole('button', { name: words('Enregistrer', 'حفظ') })).toHaveCount(0);
    const deniedWrite = await op(reader, 'customers.create', { name: 'Should Fail RO', legal: { isCompany: true } });
    expect(deniedWrite.status).toBe(403);

    // Comptabilité > Factures clients/<id>: sees invoice + 3 500,00 DH due, NO pay/confirm/credit-note buttons
    await reader.goto(`/a/comptabilite/factures/${createdInvoiceId}`);
    await expect(reader.locator('.o-form-crumbs__current')).toContainText(createdInvoiceNumber, { timeout: 15_000 });
    await amount(reader.locator('.o-sheet'), '3500,00');
    await expect(reader.getByRole('button', { name: words('Confirmer', 'تأكيد') })).toHaveCount(0);
    await expect(reader.getByRole('button', { name: words('Enregistrer un paiement', 'تسجيل أداء') })).toHaveCount(0);
    await expect(reader.getByRole('button', { name: words('Avoir', 'إشعار دائن') })).toHaveCount(0);

    // Comptabilité > Factures fournisseurs: sees bill + 2 000,00 DH due, NO Nouveau / Confirmer / Pay
    await reader.goto('/a/comptabilite/factures-fournisseurs');
    await expect(reader.getByRole('row', { name: /FF-TOP12-001/ }).first()).toBeVisible({ timeout: 15_000 });
    await expect(reader.getByRole('link', { name: words('Nouveau', 'جديد') })).toHaveCount(0);
    await reader.goto(`/a/comptabilite/factures-fournisseurs/${createdBillId}`);
    await amount(reader.locator('.o-sheet'), '2000,00');
    await expect(reader.getByRole('button', { name: words('Confirmer', 'تأكيد') })).toHaveCount(0);
    await expect(reader.getByRole('button', { name: words('Enregistrer un paiement', 'تسجيل أداء') })).toHaveCount(0);

    // Inventaire > Réceptions, Interne, Ajustements: sees rows, NO Nouveau
    for (const path of ['/a/inventaire/receptions', '/a/inventaire/interne', '/a/inventaire/ajustements']) {
      await reader.goto(path);
      await expect(reader.locator('table tbody tr').first()).toBeVisible({ timeout: 15_000 });
      await expect(reader.getByRole('link', { name: words('Nouveau', 'جديد') })).toHaveCount(0);
    }
  });

  test('12b. Read-only sales lists hide the create action (#131)', async () => {
    for (const path of ['/a/ventes/devis', '/a/ventes/commandes', '/a/ventes/clients']) {
      await reader.goto(path + '?f=');
      // Quotes and orders open as tables. Customers open as clickable kanban cards.
      const record = path.endsWith('/clients')
        ? reader.getByRole('button', { name: new RegExp(createdCustomerName) })
        : reader.getByRole('row').filter({ hasText: createdCustomerName });
      await expect(record.first()).toBeVisible({ timeout: 15_000 });
      const create = words('Nouveau', 'جديد');
      await expect(reader.getByRole('link', { name: create, exact: true })).toHaveCount(0);
      await expect(reader.getByRole('button', { name: create, exact: true })).toHaveCount(0);
    }
  });
});
