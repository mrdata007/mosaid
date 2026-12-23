// W3-D (GA-07 & GA-08) E2E coverage in the built app (desktop + phone 390px):
//   1. BL from a second store (draft BL switches store -> deliveries.set_location -> Valider posts from 2nd store)
//   2. 20-line internal transfer (single atomic stock.transfer_batch call, saved view shows 20 lines)
//   3. Per-store stock breakdown (expand row on /a/inventaire/stock + "Stock par emplacement" tab on product sheet + permission hiding)
//   4. Reorder with an open confirmed PO ("En commande" & "À commander" columns, covered item shows 0,00, Commander pre-fills remainder)
import { expect, test, type Page } from './settled';
import {
  deliveriesPost,
  deliveriesSetLocation,
  mePermissions,
  stockReorder,
  stockTransferBatch,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import {
  INV_DELIVERIES,
  invItemId,
  inventaireServer,
  locId,
  type InventaireOptions,
} from '../src/apps/inventaire/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const FULL_PERMS = [
  'stock.view_movements',
  'stock.post',
  'stock_value.view',
  'costs.view',
  'purchases.view',
  'purchases.draft',
  'purchases.manage',
  'purchases.post',
  'sales.view',
  'sales.manage',
  'sales.post',
  'partners.view',
  'catalog.edit',
];

function setup(
  page: Page,
  o: {
    permissions?: string[];
    overrides?: FixtureEntry[];
    server?: InventaireOptions;
    prepare?: (inv: ReturnType<typeof inventaireServer>) => void;
  } = {},
): Promise<SeenRequest[]> {
  const inv = inventaireServer({ valueView: true, costView: true, ...o.server });
  o.prepare?.(inv);
  const overridden = new Set((o.overrides ?? []).map((e) => e.op.name));
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [
      ...(o.overrides ?? []),
      fixture(mePermissions, o.permissions ?? FULL_PERMS),
      ...companyServer(),
      ...planFixtures(),
      ...inv.entries.filter((e) => !overridden.has(e.op.name)),
      ...chatterServer().entries,
    ],
  });
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(2);
}

test.describe('W3-D stock rotation and buying', () => {
  test('1. BL from a second store: switches draft BL to Dépôt Ain Sebaâ, saves and validates', async ({ page }) => {
    const seen = await setup(page, {
      // Put item 3 in Dépôt Ain Sebaâ as well so the 2nd store covers every line of INV_DELIVERIES.draft.
      prepare: (inv) => {
        inv.levels.set(`${invItemId(3)}|${locId(2)}`, 10);
      },
    });
    await page.goto(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`);
    const storeSelect = page.getByRole('combobox', { name: "Emplacement d'origine" });
    await expect(storeSelect).toBeVisible();
    await storeSelect.selectOption(locId(2));
    await expectNoHorizontalOverflow(page);
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'BL-2026-0212' })).toBeVisible();
    const setLocCalls = seen.filter((r) => r.path === `/v1/op/${deliveriesSetLocation.name}`);
    const postCalls = seen.filter((r) => r.path === `/v1/op/${deliveriesPost.name}`);
    expect(setLocCalls).toHaveLength(1);
    expect(setLocCalls[0]!.body).toEqual({ deliveryNoteId: INV_DELIVERIES.draft, locationId: locId(2) });
    expect(postCalls).toHaveLength(1);
    // Posted BL store is no longer editable.
    await expect(page.getByRole('combobox', { name: "Emplacement d'origine" })).toHaveCount(0);
  });

  test('2. 20-line internal transfer: posts atomically via stock.transfer_batch and displays all 20 lines', async ({ page }) => {
    const seen = await setup(page);
    await page.goto('/a/inventaire/interne/new');
    await page.getByRole('combobox', { name: "Emplacement d'origine" }).selectOption(locId(1));
    await page.getByRole('combobox', { name: 'Emplacement de destination' }).selectOption(locId(2));

    const itemQueries = [
      { query: 'carreau', option: 'Carreau 60x60 gris' },
      { query: 'ciment', option: 'Ciment CPJ 45' },
      { query: 'robinet', option: 'Robinet mitigeur' },
    ];
    for (let i = 1; i <= 20; i++) {
      if (i > 1) {
        await page.getByRole('button', { name: 'Ajouter un produit' }).click();
      }
      const pick = itemQueries[(i - 1) % itemQueries.length]!;
      const combo = page.getByRole('combobox', { name: `Produit ${i}` });
      await combo.fill(pick.query);
      await page.getByRole('option', { name: pick.option }).click();
      await page.getByRole('textbox', { name: `Quantité ${i}` }).fill('1');
    }

    await page.getByRole('button', { name: 'Transférer le stock' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/interne\/[0-9a-f-]{36}$/);
    const batchCalls = seen.filter((r) => r.path === `/v1/op/${stockTransferBatch.name}`);
    expect(batchCalls).toHaveLength(1);
    const sent = batchCalls[0]!.body as { fromLocationId: string; toLocationId: string; lines: unknown[] };
    expect(sent.fromLocationId).toBe(locId(1));
    expect(sent.toLocationId).toBe(locId(2));
    expect(sent.lines).toHaveLength(20);
    await expect(page.getByRole('heading', { level: 1, name: /20 lignes/ })).toBeVisible();
    await expect(page.locator('.o-lines__table tbody tr')).toHaveCount(20);
  });

  test('3. Per-store stock breakdown: Stock list expand + Product sheet tab + permission gating', async ({ page }) => {
    await setup(page);
    await page.goto('/a/inventaire/stock');
    const row = page.getByRole('row', { name: /IT-0101/ });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Afficher le stock par emplacement' }).click();
    const detailTable = page.getByRole('table', { name: 'Stock par emplacement' });
    await expect(detailTable).toBeVisible();
    await expect(detailTable.getByText('Dépôt principal')).toBeVisible();
    await expect(detailTable.getByText('Dépôt Ain Sebaâ')).toBeVisible();
    await expect(detailTable.getByRole('columnheader', { name: 'Coût unitaire' })).toBeVisible();
    await expect(detailTable.getByRole('columnheader', { name: 'Valeur totale' })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Product sheet tab "Stock par emplacement" without costs.view / stock_value.view hides financial columns.
    await page.unrouteAll();
    await setup(page, {
      permissions: ['stock.view_movements', 'catalog.edit', 'sales.view'],
      server: { valueView: false, costView: false },
    });
    await page.goto(`/a/inventaire/produits/${invItemId(1)}`);
    await page.getByRole('tab', { name: 'Stock par emplacement' }).click();
    const tabTable = page.getByRole('table', { name: 'Stock par emplacement' });
    await expect(tabTable.getByText('Dépôt principal')).toBeVisible();
    await expect(tabTable.getByRole('columnheader', { name: 'Coût unitaire' })).toHaveCount(0);
    await expect(tabTable.getByRole('columnheader', { name: 'Valeur totale' })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test('4. Reorder with an open PO: shows En commande & À commander, covered item shows 0,00', async ({ page }) => {
    await setup(page, {
      overrides: [
        fixture(stockReorder, [
          {
            itemId: invItemId(1),
            code: 'IT-0101',
            name: 'Carreau 60x60 gris',
            unitCode: 'Unité',
            qtyBase: '51.000',
            minQtyBase: '100.000',
            onOrderQtyBase: '60.000',
            suggestedQtyBase: '0.000',
          },
          {
            itemId: invItemId(3),
            code: 'IT-0103',
            name: 'Robinet mitigeur',
            unitCode: 'Unité',
            qtyBase: '2.000',
            minQtyBase: '10.000',
            onOrderQtyBase: '5.000',
            suggestedQtyBase: '3.000',
          },
        ]),
      ],
    });
    await page.goto('/a/inventaire/reassort');
    // Desktop: both are column headers. On a phone (G1, < 48em) the columns that do not fit the 390 px go under the
    // record, each with its label ("said under the record"): the label must still be on screen, as a header or there.
    const onPhone = (page.viewportSize()?.width ?? 1280) < 768;
    for (const name of ['En commande', 'À commander']) {
      const header = page.getByRole('columnheader', { name });
      if (!onPhone) await expect(header).toBeVisible();
      else await expect(header.or(page.locator('.o-list__under-label', { hasText: name }).first())).toBeVisible();
    }

    // IT-0101 (min 100, usable 51, on order 60) -> covered, shows 0,00 to order.
    const coveredRow = page.getByRole('row', { name: /IT-0101/ });
    await expect(coveredRow).toBeVisible();
    await expect(coveredRow.getByText('60,00', { exact: true })).toBeVisible();
    await expect(coveredRow.getByText('0,00', { exact: true })).toBeVisible();

    // IT-0103 (min 10, usable 2, on order 5) -> 3 remaining to order; Commander une fois pre-fills 3.
    const partialRow = page.getByRole('row', { name: /IT-0103/ });
    await expect(partialRow.getByText('5,00', { exact: true })).toBeVisible();
    await expect(partialRow.getByText('3,00', { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await partialRow.getByRole('checkbox').click();
    await page.getByRole('button', { name: 'Commande ponctuelle' }).click();
    const dialog = page.getByRole('dialog', { name: 'Commande ponctuelle' });
    await expect(dialog.getByRole('textbox', { name: /Quantité à acheter/ })).toHaveValue('3');
  });
});
