// UI Pass 2 PR 3 (F007, F012, F014, F015, UI-03c): Stock count open-sheet warning & link before 409,
// Fabrication "Produit à fabriquer" empty hint + link to Produits fabriqués, and Projets "+ Étape"
// Kanban desktop fit at 1280x631 (FR & AR).
import { productsList, stockCountsList } from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { inventaireServer, locId } from '../src/apps/inventaire/fixtures';
import { l3Server } from '../src/apps/inventaire/l3.fixtures';
import { marchesServer } from '../src/apps/marches/fixtures';
import { projId, projetsServer } from '../src/apps/projets/fixtures';

const PERMS = [
  ...DEMO_PERMISSIONS,
  'stock.view_movements',
  'stock.post',
  'production.view',
  'production.manage',
  'projects.manage',
  'tasks.manage',
  'tenders.view',
];

const COUNT_ID = '00000000-0000-4000-8000-000000007701';

test.describe('UI pass 2 PR 3: stock count warning, fabrication empty product hint, projets kanban fit', () => {
  test('1280x631: Fabrication /new shows helpful link to Produits fabriqués when no manufacturable products exist', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const ops = [
      fixture(productsList, []),
      ...defaultOps({ permissions: PERMS }).filter((e) => e.op !== productsList),
    ];
    await mockApi(page, { ops, routes: signedIn });

    await page.goto('/a/fabrication/ordres/new?lang=fr');
    const combo = page.getByRole('combobox', { name: 'Produit' });
    await expect(combo).toBeVisible();
    await combo.click();
    await expect(page.getByText("Aucun produit fabriqué pour l'instant.")).toBeVisible();
    const link = page.getByRole('link', { name: 'Créer dans Produits fabriqués' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/a/fabrication/fiches');
    await link.click();
    await expect(page).toHaveURL(/\/a\/fabrication\/fiches/);
  });

  test('1280x631: Stock count /new warns upfront with direct link when location already has an open count', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const inv = inventaireServer();
    const l3 = l3Server();
    const ops = [
      fixture(stockCountsList, {
        rows: [
          {
            id: COUNT_ID,
            number: null,
            year: null,
            displayNumber: null,
            status: 'draft',
            locationId: locId(1),
            locationName: 'Entrepôt principal',
            scope: 'all',
            note: null,
            area: null,
            startedAt: '2026-12-10T10:00:00Z',
            postedAt: null,
            lineCount: 12,
            countedCount: 3,
            differenceCount: 0,
          },
        ],
        total: 1,
        groups: [],
        totals: null,
      }),
      ...l3.entries.filter((e) => e.op !== stockCountsList),
      ...inv.entries,
      ...defaultOps({ permissions: PERMS }),
    ];
    await mockApi(page, { ops, routes: signedIn });

    await page.goto('/a/inventaire/ajustements/new?lang=fr');
    const loc = page.getByLabel('Emplacement');
    await expect(loc).toBeVisible();
    await loc.selectOption(locId(1));
    await expect(page.getByText('Un inventaire est déjà en cours sur cet emplacement.')).toBeVisible();
    const openLink = page.getByRole('link', { name: "Ouvrir l'inventaire en cours" });
    await expect(openLink).toBeVisible();
    await expect(openLink).toHaveAttribute('href', `/a/inventaire/ajustements/${COUNT_ID}`);
  });

  test('1280x631 FR & AR: Project board 3 stages + "+ Étape" fit completely inside the viewport without clipping', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const pj = projetsServer({ codes: PERMS });
    const ops = [
      ...pj.entries,
      ...defaultOps({ permissions: PERMS }),
    ];
    await mockApi(page, { ops, routes: signedIn });

    for (const [lang, btnName] of [
      ['fr', '+ Étape'],
      ['ar', '+ مرحلة'],
    ] as const) {
      await page.goto(`/a/projet/taches-projet?p=${projId(1)}&lang=${lang}`);
      const addBtn = page.getByRole('button', { name: btnName });
      await expect(addBtn).toBeVisible();
      const box = (await addBtn.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1280);
    }
  });

  test('1280x631 FR: Marchés workboard fits 4 columns cleanly without clipping the 4th column header', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const ms = marchesServer({ codes: PERMS });
    await mockApi(page, { ops: [...ms.entries, ...defaultOps({ permissions: PERMS })], routes: signedIn });

    await page.goto('/a/marches/appels-offres?lang=fr');
    const cols = page.locator('.tender-workboard .o-dragboard__column');
    await expect(cols.nth(3)).toBeVisible();
    const fourth = (await cols.nth(3).boundingBox())!;
    expect(fourth.x + fourth.width).toBeLessThanOrEqual(1280);
  });
});
