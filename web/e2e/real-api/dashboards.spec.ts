import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type BrowserContext } from '@playwright/test';

test('two finance devices share selection and layout, and a stale editor reloads the committed version', async ({browser,baseURL}) => {
  const path = process.env.E2E_STATE_FILE ?? join(tmpdir(),process.env.MOSAID_E2E_STATE ?? 'mosaid-real-api-e2e.json');
  const {dashboardCodes} = JSON.parse(readFileSync(path,'utf8')) as {dashboardCodes:string[]};
  const first = await browser.newContext({baseURL});
  const second = await browser.newContext({baseURL});
  async function auth(context: BrowserContext, route: string, data: object) {
    const headers = { 'X-Mosaid-Web': '1', Origin: new URL(baseURL!).origin };
    const res = await context.request.post('/v1/web/' + route, { headers, data });
    expect(res.status(), await res.text()).toBe(200);
  }
  try {
    // Choosing a PIN ends previous sessions and closes all the user's enrollment PIN
    // rights. Enroll both devices first, choose once, then issue independent sessions.
    await auth(first,'enrol',{code:dashboardCodes[0]});
    await auth(second,'enrol',{code:dashboardCodes[1]});
    const pin = {pin:'482913'};
    await auth(first,'pin',pin);
    await auth(first,'login',pin);
    await auth(second,'login',pin);
    const deviceA = await first.newPage();
    await deviceA.goto('/a/accueil/accueil');
    await deviceA.getByRole('button',{name:'Modifier',exact:true}).click();
    await deviceA.getByRole('button',{name:'Nouveau tableau',exact:true}).click();
    await deviceA.getByLabel('Nom du nouveau tableau').fill('Finances E2E');
    await deviceA.getByRole('button',{name:'Enregistrer',exact:true}).click();
    await expect(deviceA.locator('.board-edit-tabs [aria-current="true"]')).toHaveText('Finances E2E');
    await deviceA.getByRole('button',{name:'Ajouter une tuile'}).click();
    await deviceA.getByRole('group',{name:'Tuiles disponibles'}).getByRole('button').first().click();
    const tile = deviceA.locator('.board-edit-grid li').first();
    const tileId = await tile.getAttribute('data-sort-id');
    await deviceA.getByRole('button',{name:'Terminer',exact:true}).click();
    await expect(deviceA.getByRole('tab',{name:'Finances E2E'})).toHaveAttribute('aria-selected','true');

    const deviceB = await second.newPage();
    await deviceB.goto('/a/accueil/accueil');
    await expect(deviceB.getByRole('tab',{name:'Finances E2E'})).toHaveAttribute('aria-selected','true');
    await deviceB.getByRole('button',{name:'Modifier',exact:true}).click();
    await deviceA.getByRole('button',{name:'Modifier',exact:true}).click();
    const selector = `[data-sort-id="${tileId}"] select`;
    await deviceA.locator(selector).selectOption('w');
    await deviceA.getByRole('button',{name:'Terminer',exact:true}).click();
    await expect(deviceA.getByRole('tab',{name:'Finances E2E'})).toBeVisible();
    await deviceB.locator(selector).selectOption('m');
    await deviceB.getByRole('button',{name:'Terminer',exact:true}).click();
    await expect(deviceB.getByText('Le tableau a changé sur un autre appareil.')).toBeVisible();
    await deviceB.getByRole('button',{name:'Modifier',exact:true}).click();
    await expect(deviceB.locator(selector)).toHaveValue('w');
  } finally { await first.close(); await second.close(); }
});
