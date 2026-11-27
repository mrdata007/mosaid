// Tender agent V1 (spec agent-tenders-2026-11-27.md §11 "e2e") in the built app, every op answered by invented
// fixtures (no API, no model: CI never calls a real model). The company's switch is on (test company): Recommandés
// shows the AI-lifted notice with its "IA" chip, the "Lu par l'IA" filter keeps it; the notice sheet shows "Ce que
// l'IA a lu" (the notice's own words in <bdi>) and a tag is reported with a reason code. At 375 px, French and Arabic,
// the block fits the screen. The server chain (fixture notices -> worker with a fake model -> marches_reco.list with
// the ia_metier lift -> notice_ai.report) is api/test/notice-reader-chain.test.ts.
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { marchesServer, ROLE_CODES } from '../src/apps/marches/fixtures';
import { noticeId, noticesServer } from '../src/apps/marches/notice-fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

function serve(page: Page): Promise<SeenRequest[]> {
  const codes = ROLE_CODES.owner;
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp, ai: 'read' });
  const rs = recoServer({ codes, ns, ai: true, trades: ['voirie'] });
  return mockApi(page, {
    routes: signedIn,
    ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...rs.entries, ...ns.entries, ...mp.entries, ...chatterServer().entries],
  });
}
const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);

test.describe('tender agent V1', () => {
  test('Recommandés: the IA chip on the lifted notice; "Lu par l\'IA" keeps it', async ({ page }) => {
    const seen = await serve(page);
    await page.goto('/a/marches/recommandes');
    const lifted = page.getByRole('article').filter({ has: page.locator('.o-mp-reco__ia') });
    await expect(lifted).toHaveCount(1);
    await expect(lifted.locator('.o-mp-reco__ia')).toHaveText('IA');
    await page.getByRole('button', { name: "Lu par l'IA" }).click();
    await expect(page.getByRole('article')).toHaveCount(1);
    expect(ops(seen, 'marches_reco.list').some((r) => (r.body as { aiOnly?: boolean }).aiOnly === true)).toBe(true);
  });

  test('notice sheet: what the AI read, the notice’s own words, a report with a reason code', async ({ page }) => {
    const seen = await serve(page);
    await page.goto(`/a/marches/avis/${noticeId(2)}`);
    const block = page.getByRole('region', { name: "Ce que l'IA a lu" });
    await expect(block.getByText('Métier : Routes et voirie')).toBeVisible();
    await expect(block.locator('bdi').first()).toHaveText('Travaux de voirie et de chaussée');
    const item = block.locator('[data-key="trade:voirie:-"]');
    await item.getByRole('button', { name: 'Signaler une erreur' }).click();
    await item.getByRole('button', { name: 'Mauvais métier' }).click();
    await expect(item.getByText('Mauvais métier')).toBeVisible();
    expect(ops(seen, 'notice_ai.report').map((r) => r.body)).toEqual([{ noticeId: noticeId(2), itemKey: 'trade:voirie:-', reason: 'mauvais_metier' }]);
  });

  for (const lang of ['fr', 'ar'] as const) {
    test(`375 px, ${lang}: the block fits the screen (no sideways scroll)`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await serve(page);
      await page.goto(`/a/marches/avis/${noticeId(2)}${lang === 'ar' ? '?lang=ar' : ''}`);
      const block = page.locator('.o-mp-ai');
      await expect(block).toBeVisible();
      await expect(block.locator('bdi')).toHaveCount(3);
      const box = await block.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(375 + 1);
      if (lang === 'ar') expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    });
  }
});
