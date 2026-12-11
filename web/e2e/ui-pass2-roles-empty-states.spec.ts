// UI Pass 2 PR 4 (F004, F017, F018, UI-24): Built-in role template labels (comptable_lecture, chef_chantier,
// shop, office) never render raw snake_case codes in FR/AR, and empty domain lists render tailored empty states
// instead of generic "Aucun enregistrement trouvé" / "لم يتم العثور على أي سجل".
import {
  deliveriesList,
  enrolmentsList,
  opportunitiesList,
  rolesList,
  siteRequestsList,
  stockCountsList,
  stockLotsList,
  timesheetsList,
} from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';

const PERMS = [
  ...DEMO_PERMISSIONS,
  'users.manage',
  'crm.view',
  'crm.manage',
  'stock.view_movements',
  'stock.post',
  'purchases.view',
  'purchases.draft',
  'supplier_payments.view',
  'projects.manage',
  'timesheets.log',
  'timesheets.approve',
  'sites.view',
  'sites.view_all',
  'site_requests.draft',
];

const COMPTABLE_ID = '00000000-0000-4000-8099-000000000001';
const EMPTY_PAGE = { rows: [], total: 0, groups: [], totals: null };

test.describe('UI pass 2 PR 4: localized role templates & tailored empty states', () => {
  test('1280x631 FR & AR: Comptable (lecture seule) role form shows localized template name, never raw comptable_lecture', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const ps = adminServer();
    const ops = [
      fixture(rolesList, [
        {
          id: COMPTABLE_ID,
          name: 'Comptable (lecture seule)',
          templateKey: 'comptable_lecture',
          isOwner: false,
          draftOnly: false,
          permissions: ['sales.view', 'purchases.view'],
          active: true,
          members: 1,
        },
      ]),
      ...ps.entries.filter((e) => e.op !== rolesList),
      ...defaultOps({ permissions: PERMS }),
    ];
    await mockApi(page, { ops, routes: signedIn });

    await page.goto(`/a/parametres/roles/${COMPTABLE_ID}?lang=fr`);
    await expect(page.getByText('Modèle : Comptable (lecture seule)')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('comptable_lecture');

    await page.goto(`/a/parametres/roles/${COMPTABLE_ID}?lang=ar`);
    await expect(page.getByText(/النموذج:.*محاسب \(قراءة فقط\)/)).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('comptable_lecture');
  });

  test('1280x631 FR & AR: empty domain screens show tailored copy instead of generic "Aucun enregistrement trouvé"', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const ops = [
      fixture(enrolmentsList, []),
      fixture(opportunitiesList, EMPTY_PAGE),
      fixture(deliveriesList, EMPTY_PAGE),
      fixture(stockCountsList, EMPTY_PAGE),
      fixture(stockLotsList, EMPTY_PAGE),
      fixture(timesheetsList, { rows: [], total: 0, groups: [], totals: { count: 0, minutes: 0 } }),
      fixture(siteRequestsList, EMPTY_PAGE),
      ...defaultOps({ permissions: PERMS }).filter(
        (e) =>
          e.op !== enrolmentsList &&
          e.op !== opportunitiesList &&
          e.op !== deliveriesList &&
          e.op !== stockCountsList &&
          e.op !== stockLotsList &&
          e.op !== timesheetsList &&
          e.op !== siteRequestsList,
      ),
    ];
    await mockApi(page, { ops, routes: signedIn });

    const frBatch1: readonly [string, string][] = [
      ['/a/parametres/inscriptions?lang=fr', 'Aucun code d’inscription actif'],
      ['/a/crm/mes-activites?lang=fr', 'Aucune activité planifiée'],
      ['/a/crm/prevision?lang=fr', 'Aucune opportunité pour le moment'],
      ['/a/ventes/livraisons-a-facturer?lang=fr', 'Aucune livraison à facturer'],
    ];
    for (const [url, expected] of frBatch1) {
      await page.goto(url);
      await expect(page.getByText(expected)).toBeVisible();
      expect(await page.evaluate(() => document.body.innerText)).not.toContain('Aucun enregistrement trouvé');
    }

    await page.goto('/a/parametres/inscriptions?lang=ar');
    await expect(page.getByText('لا توجد رموز تسجيل نشطة')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('لم يتم العثور على أي سجل');
  });

  test('1280x631 FR: Inventaire, Projet and Chantiers empty lists render tailored copy', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    const ops = [
      fixture(stockCountsList, EMPTY_PAGE),
      fixture(stockLotsList, EMPTY_PAGE),
      fixture(timesheetsList, { rows: [], total: 0, groups: [], totals: { count: 0, minutes: 0 } }),
      fixture(siteRequestsList, EMPTY_PAGE),
      ...defaultOps({ permissions: PERMS }).filter(
        (e) =>
          e.op !== stockCountsList &&
          e.op !== stockLotsList &&
          e.op !== timesheetsList &&
          e.op !== siteRequestsList,
      ),
    ];
    await mockApi(page, { ops, routes: signedIn });

    const frBatch2: readonly [string, string][] = [
      ['/a/inventaire/ajustements?lang=fr', 'Aucun inventaire enregistré'],
      ['/a/inventaire/lots?lang=fr', 'Aucun lot en stock'],
      ['/a/projet/a-valider?lang=fr', 'Aucune feuille de temps à valider'],
      ['/a/chantiers/demandes?lang=fr', 'Aucune demande chantier'],
    ];
    for (const [url, expected] of frBatch2) {
      await page.goto(url);
      await expect(page.getByText(expected)).toBeVisible();
      expect(await page.evaluate(() => document.body.innerText)).not.toContain('Aucun enregistrement trouvé');
    }
  });
});
