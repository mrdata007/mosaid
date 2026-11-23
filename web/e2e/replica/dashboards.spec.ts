import { expect, test } from '@playwright/test';
import { mockApi } from '../mock-api';
import { ACCUEIL_NOW, accueilServer, OWNER } from '../../src/apps/accueil/fixtures';

test('pristine replica dashboard uses the original single ordered grid',async({page})=>{
  await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
  await mockApi(page,{first:accueilServer(OWNER),permissions:OWNER});
  await page.goto('/a/accueil/accueil');
  await expect(page.getByRole('tab',{name:'Accueil'})).toBeVisible();
  await expect(page.locator('.o-accueil__grid > li').first()).toHaveAttribute('data-tile','owed');
  await expect(page.locator('.board-handle')).toHaveCount(0);
  if (process.platform==='win32') await expect(page).toHaveScreenshot('dashboards-pristine-replica.png');
});
