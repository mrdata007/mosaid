// The small marks messages fold behind (src/notes). The screen tests read a « written » build, so this one asks for the
// marks: an error shows as « Erreur » until it is tapped, and opening or closing it presses nothing around it.
import { expect, test } from '@playwright/test';
import { deliveryReturnsPost, mePermissions } from '@erp/contract';
import { failure, fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { INV_RETURNS, inventaireServer } from '../src/apps/inventaire/fixtures';
import { mockApi, signedIn } from './mock-api';

const SAID = 'Quantité supérieure au reste à retourner sur ce bon de livraison (livré moins déjà retourné ou déjà passé en avoir).';

test('an error folds behind « Erreur », opens when tapped and closes again', async ({ page, hasTouch }) => {
  await page.addInitScript(() => { (window as { mosaidNotes?: string }).mosaidNotes = 'fold'; });
  await mockApi(page, {
    routes: signedIn,
    ops: [failure(deliveryReturnsPost, 400, 'over_returned'), fixture(mePermissions, ['stock.view_movements', 'sales.view', 'sales.manage', 'sales.post', 'partners.view']), ...companyServer(), ...planFixtures(), ...inventaireServer().entries, ...chatterServer().entries],
  });
  await page.goto(`/a/inventaire/retours/${INV_RETURNS.draft}`);
  await page.getByRole('button', { name: 'Valider', exact: true }).click();

  const mark = page.locator('[data-fold="error"]').filter({ hasText: SAID });
  await expect(mark).toHaveAttribute('data-fold-open', 'false');
  const closed = (await mark.boundingBox())!;
  expect(closed.height).toBeGreaterThan(20);
  expect(closed.height).toBeLessThan(40);

  const press = () => (hasTouch ? mark.tap({ position: { x: 20, y: 10 } }) : mark.click({ position: { x: 20, y: 10 } }));
  const url = page.url();
  await press();
  await expect(mark).toHaveAttribute('data-fold-open', 'true');
  expect((await mark.boundingBox())!.height).toBeGreaterThan(40);
  await press();
  await expect(mark).toHaveAttribute('data-fold-open', 'false');
  expect(page.url()).toBe(url);
});
