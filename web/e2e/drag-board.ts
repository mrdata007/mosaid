import { expect, type Locator, type Page } from '@playwright/test';

/** Match the write or one particular column's refresh when both lists are in flight. */
export async function waitForBoardOp(page: Page, op: string, stageId?: string) {
  const response = await page.waitForResponse(r =>
    r.request().method() === 'POST' && new URL(r.url()).pathname === `/v1/op/${op}`
    && (stageId === undefined || r.request().postDataJSON().groupKey?.value === stageId)
  );
  expect(response.status(), op).toBe(200);
  return response;
}

/** Drop on the lower half of the target card, including when its column is partly offscreen. */
export async function dragCardAfter(page: Page, card: Locator, target: Locator, targetId: string) {
  await card.scrollIntoViewIfNeeded();
  const from = (await card.boundingBox())!;
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y + 10, { steps: 5 });
  await expect(page.locator('.o-dragboard__overlay')).toBeVisible();

  await target.scrollIntoViewIfNeeded();
  const to = (await target.boundingBox())!;
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.75, { steps: 15 });
  // dnd-kit announces the active drop target once it has processed the pointer move.
  await expect(page.getByRole('status').filter({ hasText: `card:${targetId}` })).toBeAttached();
  await page.mouse.up();
}
