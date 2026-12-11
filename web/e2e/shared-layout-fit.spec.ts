// Function-test fixes (Comptabilité): « Lettres à la banque » must fit 1280 px without sideways scroll (Compte débité,
// Montant, RIB and Ordre in view) and stay a stack of cards on a phone; on « Rapprocher » the two line buttons
// « Pour le comptable » and « Masquer ce libellé personnel » never touch. Measured boxes, invented data, no baseline.
import { bankMatches, bankStatementLines, bankStatementProposals, bankStatementsList, statementAccounts } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { expect, test, type Page } from './settled';
import { mockApi } from './mock-api';

const id = (n: number) => `00000000-0000-4000-8000-0000000${String(n).padStart(5, '0')}`;
const ACCOUNT = id(21);
const LETTER_PERMS = ['supplier_payments.view', 'supplier_payments.record', 'cheques.issue'];
const BANK_PERMS = ['bank.view', 'bank.import', 'bank.reconcile', 'cash.manage'];
const SHOTS = process.env.FIT_SHOTS;

const CANDIDATES = [
  { paymentId: id(1), number: 'PF-2026-0001', paidOn: '2026-12-01', supplierId: id(11), supplierName: 'Établissements Ben Salah et Fils Import Export', amountCentimes: 123456789, bankAccountId: ACCOUNT, bankAccountLabel: 'Compte principal Attijariwafa bank agence Maârif', ribOk: true, letterNumber: null, letterId: null },
  { paymentId: id(2), number: 'PF-2026-0002', paidOn: '2026-12-02', supplierId: id(12), supplierName: 'Quincaillerie Zaid', amountCentimes: 50000, bankAccountId: ACCOUNT, bankAccountLabel: 'Compte principal Attijariwafa bank agence Maârif', ribOk: false, letterNumber: 'OV-2026-0001', letterId: id(41) },
];
const LETTERS = [
  { id: id(41), kind: 'transfer_order', displayNumber: 'OV-2026-0001', createdAtLocal: '03/12/2026 10:15', letterDate: '2026-12-03', bankName: 'Attijariwafa bank', accountLabel: 'Compte principal', ribLast4: '1111', totalCentimes: 1284567, lineCount: 2, quantity: null, printCount: 1 },
];
const BOOKS = [
  { id: id(31), kind: 'cheque', series: 'A', firstNumber: '1001', lastNumber: '1025', status: 'active', bankName: 'Attijariwafa bank', accountLabel: 'Compte principal', freeLeaves: 3, suggest: true },
];
const PREVIEW = {
  debit: { id: ACCOUNT, label: 'Compte principal', bankName: 'Attijariwafa bank', ribLast4: '1111' },
  lines: [
    { paymentId: id(1), supplierId: id(11), beneficiary: 'Établissements Ben Salah et Fils', bankName: 'Banque X', rib: '011780000012345678901234', ribLast4: '1234', ribOk: true, amountCentimes: 123456789, paymentNumber: 'PF-2026-0001', reference: 'FF-77' },
    { paymentId: id(2), supplierId: id(12), beneficiary: 'Quincaillerie Zaid', bankName: null, rib: null, ribLast4: null, ribOk: false, amountCentimes: 50000, paymentNumber: 'PF-2026-0002', reference: 'FF-78' },
  ],
  totalCentimes: 123506789,
  totalWordsFr: 'un million deux cent trente-cinq mille soixante-sept dirhams et quatre-vingt-neuf centimes',
  defaultCity: 'Casablanca',
};

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function lettersPage(page: Page, lang: 'fr' | 'ar') {
  await mockApi(page, { permissions: LETTER_PERMS });
  await page.route('**/v1/bank-letters/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/v1/bank-letters/', '');
    if (path === 'transfer-candidates') return route.fulfill(json(CANDIDATES));
    if (path === 'books') return route.fulfill(json(BOOKS));
    if (path === 'transfer-order/preview') return route.fulfill(json(PREVIEW));
    if (path === 'list') return route.fulfill(json((route.request().postDataJSON() as { kind: string }).kind === 'transfer_order' ? LETTERS : []));
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"code":"not_found"}' });
  });
  await page.goto(`/a/comptabilite/lettres-banque?lang=${lang}`);
  await expect(page.getByTestId(`candidate-${id(1)}`)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

/** Sideways overflow (px) of the page and of every scrolling box of the content. */
async function sideways(page: Page) {
  return page.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll<HTMLElement>('.o-pf-scroll, .o-content, .o-pf-content')].map((b) => b.scrollWidth - b.clientWidth)));
}

/** Dates are dd/mm/yyyy for the person: no visible ISO date (2026-12-01) on the screen. */
async function noIsoDate(page: Page) {
  const text = await page.evaluate(() => document.body.innerText);
  expect(text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [], 'visible ISO dates').toEqual([]);
}

async function shot(page: Page, name: string, project: string, lang: string, full = true) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${project}-${lang}.png`, fullPage: full });
}

for (const lang of ['fr', 'ar'] as const) {
  test(`Lettres à la banque: every column of the payments table in view, no sideways scroll (${lang})`, async ({ page }, info) => {
    await lettersPage(page, lang);
    await shot(page, 'lettres', info.project.name, lang);
    await noIsoDate(page);
    await expect(page.getByTestId(`candidate-${id(1)}`)).toContainText('01/12/2026');
    expect(await sideways(page), 'sideways overflow (px)').toBeLessThanOrEqual(1);
    // Compte débité, Montant, RIB and Ordre are inside the window (on a phone the rows are stacked cards: same check)
    const width = page.viewportSize()!.width;
    for (const cell of await page.getByTestId(`candidate-${id(1)}`).locator('td').all()) {
      const box = (await cell.boundingBox())!;
      expect(box.x, 'cell starts on screen').toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, 'cell ends on screen').toBeLessThanOrEqual(width + 1);
    }
  });

  test(`Lettres à la banque: the transfer-order dialog fits (${lang})`, async ({ page }, info) => {
    await lettersPage(page, lang);
    await page.getByRole('checkbox').first().check();
    await page.locator('button.o-button--primary').first().click();
    await expect(page.getByTestId(`order-line-${id(1)}`)).toBeVisible();
    await shot(page, 'ordre', info.project.name, lang, false);
    await noIsoDate(page);
    expect(await sideways(page), 'sideways overflow (px)').toBeLessThanOrEqual(1);
    const width = page.viewportSize()!.width;
    for (const cell of await page.getByTestId(`order-line-${id(1)}`).locator('td').all()) {
      const box = (await cell.boundingBox())!;
      expect(box.x + box.width, 'cell ends on screen').toBeLessThanOrEqual(width + 1);
    }
  });

  test(`Rapprocher: « Pour le comptable » and « Masquer ce libellé personnel » do not touch (${lang})`, async ({ page }, info) => {
    await mockApi(page, {
      permissions: BANK_PERMS,
      first: [
        fixture(statementAccounts, [{ id: ACCOUNT, label: 'Banque Démo' }]),
        fixture(bankStatementsList, [{ id: id(5), accountId: ACCOUNT, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '1000', status: 'balanced', checks: [] }]),
        fixture(bankStatementLines, [{ id: id(6), line: 1, date: '2026-11-02', label: 'Virement client', amount: '1000', balance: null, accountantReview: false, keywordFlag: false }]),
        fixture(bankMatches, []),
        fixture(bankStatementProposals, []),
      ],
    });
    await page.goto(`/a/comptabilite/rapprocher?lang=${lang}`);
    await page.getByRole('button', { name: /Banque Démo|بنك/ }).first().click();
    await page.getByRole('button', { name: /Virement client/ }).click();
    const a = page.getByTestId('bank-line-accountant');
    const b = page.getByTestId('bank-line-personal');
    await expect(a).toBeVisible();
    await expect(b).toBeVisible();
    await shot(page, 'rapprocher', info.project.name, lang, false);
    await noIsoDate(page);
    const [boxA, boxB] = [(await a.boundingBox())!, (await b.boundingBox())!];
    const vertical = Math.max(boxB.y - (boxA.y + boxA.height), boxA.y - (boxB.y + boxB.height));
    const horizontal = Math.max(boxA.x - (boxB.x + boxB.width), boxB.x - (boxA.x + boxA.width));
    expect(Math.max(vertical, horizontal), 'free space between the two buttons (px)').toBeGreaterThanOrEqual(6);
  });
}
