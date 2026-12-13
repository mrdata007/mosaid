// Function test: who sees Fabrication (production.manage / production.confirm) and what a read-only member can do.
import { expect, test } from '@playwright/test';
import { row, signIn } from './helpers.js';
import { goto, rawp } from './ui.js';

const M = 'fabrication';

test('Fabrication: tile and buttons by role', async ({ browser }) => {
  test.setTimeout(300_000);
  {
    const p = await signIn(browser, 'ventes');
    await goto(p, '/');
    await row(M, p, 'Roles: ventes has no Fabrication tile, runs still readable (runs.list)', async () => {
      await expect(p.getByRole('link', { name: 'Fabrication', exact: true })).toHaveCount(0);
      const list = (await rawp(p, 'runs.list', {})).status;
      expect((await rawp(p, 'runs.create', { clientEventId: crypto.randomUUID(), productId: '00000000-0000-4000-8000-000000000000', quantity: 1 })).status).toBe(403);
      if (list !== 200) return `runs.list answers ${list} for ventes: the map says every member may read the runs (map stale or right missing)`;
    });
    await p.context().close();
  }
  {
    const p = await signIn(browser, 'production');
    await goto(p, '/a/fabrication/ordres');
    await row(M, p, 'Roles: production sees Fabrication with Nouveau; runs open', async () => {
      await expect(p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first()).toBeVisible();
      await p.getByRole('row').filter({ hasText: 'Table chêne 180' }).first().click();
      await expect(p).toHaveURL(/ordres\/[0-9a-f-]{36}/);
      await expect(p.getByRole('button', { name: 'Saisir une consommation' })).toBeVisible();
    });
    await row(M, p, 'Roles: production sees no cost (Main-d\'œuvre / Valeur produite hidden)', async () => {
      await expect(p.getByText("Main-d'œuvre (HT)")).toHaveCount(0);
      await expect(p.getByText('Valeur produite (HT)')).toHaveCount(0);
    });
    await p.context().close();
  }
});
