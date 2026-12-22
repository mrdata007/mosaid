// 2026-12-22: on the import screen, why a line is refused and why a column is not imported are read in full, in French
// and Arabic, on a computer and on a phone. Before, the text ended in "…" with no way to see the rest. Geometry only (no
// baseline): the text itself must lie inside its cell, and a refusal inside the part of the table on screen (on a phone
// the table scrolls sideways). The desktop project measures 1280 px, the phone project 390 px.
import { CUSTOMERS_IMPORT_META, importMessage, importsRows, SUPPLIERS_IMPORT_META, type ImportTargetMeta } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { DEMO_JOB, importServer, type ImportServerOptions } from '../src/views/import/fixtures';
import { mockApi, signedIn } from './mock-api';
import { expect, test, type Locator, type Page } from './settled';

const IMPORTER = ['partners.view', 'partners.edit', 'purchases.view', 'data.import'];
const LANGS = ['fr', 'ar'] as const;

/** The longest reasons a customers file gives (invented values). */
const REFUSED = [
  { line: 2, code: 'invalid_value', params: { field: 'E-mail', value: 'contact@atlas,compta@atlas.example', reason: 'email_several' } },
  { line: 3, code: 'invalid_value', params: { field: 'E-mail', value: 'direction.commerciale(at)negoce-atlas.example', reason: 'email_format' } },
  { line: 4, code: 'invalid_value', params: { field: 'Téléphone', value: '05 22 00 00 0', reason: 'numéro de téléphone illisible : 10 chiffres (ex. 0612345678) ou +212…' } },
];

async function open(page: Page, lang: (typeof LANGS)[number], meta: ImportTargetMeta, start: ImportServerOptions['start']) {
  const server = importServer({ meta, rows: 3, errorLines: [2, 3, 4], start });
  const rows = fixture(importsRows, {
    total: 3,
    rows: REFUSED.map((r) => ({ ...r, status: 'error' as const, warnings: [], info: null, cells: ['Négoce Atlas', '001234567000089', 'Casablanca', 'contact@atlas,compta@atlas.example'] })),
  });
  await mockApi(page, {
    permissions: IMPORTER,
    first: [...server.entries.filter((e) => e.op !== importsRows), rows],
    routes: { ...signedIn, ...server.routes },
  });
  await page.goto(`/a/contacts/${meta.key === 'suppliers' ? 'fournisseurs' : 'contacts'}?import=${DEMO_JOB}${lang === 'ar' ? '&lang=ar' : ''}`);
}

/** The parts of the text drawn outside its cell (cut, or over another column), or outside `screen`, the box around the
 *  table; none when it is read in full. */
const outside = (cell: Locator, screen?: string) =>
  cell.evaluate((el, selector) => {
    const b = el.getBoundingClientRect();
    const around = selector ? el.closest(selector)!.getBoundingClientRect() : b;
    const left = Math.max(b.left, around.left);
    const right = Math.min(b.right, around.right);
    const range = document.createRange();
    range.selectNodeContents(el);
    return Array.from(range.getClientRects())
      .filter((r) => r.left < left - 1 || r.right > right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1)
      .map((r) => `${Math.round(r.left)}-${Math.round(r.right)} in ${Math.round(left)}-${Math.round(right)}`);
  }, screen);

for (const lang of LANGS) {
  test(`why a line is refused is read in full (${lang})`, async ({ page }) => {
    await open(page, lang, CUSTOMERS_IMPORT_META, { status: 'checked', nextRow: 3, headers: ['Nom', 'ICE', 'Ville', 'E-mail'], mapping: { name: 0, ice: 1, city: 2, email: 3 } });
    const reasons = page.locator('.o-import__lines tbody tr td:nth-child(3)');
    await expect(reasons).toHaveCount(3);
    await page.evaluate(() => document.fonts.ready);
    for (const [i, r] of REFUSED.entries()) {
      await expect(reasons.nth(i)).toHaveText(importMessage(r.code, r.params, lang));
      expect(await outside(reasons.nth(i), '.o-list__scroll'), `line ${r.line}`).toEqual([]);
    }
  });

  test(`why a column is not imported is read in full (${lang})`, async ({ page }) => {
    await open(page, lang, SUPPLIERS_IMPORT_META, { status: 'uploaded', nextRow: 0, headers: ['Nom', 'ICE', 'Ville', 'E-mail'], mapping: { name: 0, ice: 1, city: 2 } });
    const note = page.locator('.o-import__columns .o-import__more');
    await expect(note).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready);
    // the note's own cell (a selector inside "has" is looked up from the cell)
    expect(await outside(page.locator('.o-import__columns td', { has: page.locator('.o-import__more') }))).toEqual([]);
  });
}
