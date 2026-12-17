import { expect, type Page } from '@playwright/test';

interface Delivery {
  to: string;
  subject: string;
  attachments: { name: string; bytes: number }[];
}

/** Verify the application sent the expected attachment to the local test outbox exactly once. */
export async function checkSalesMail(page: Page, kind: 'quote_proforma' | 'order_proforma' | 'order', id: string, source: string | null) {
  const pro = kind !== 'order';
  const to = `${kind}-${id}@localhost.test`;
  const deliveries = async () => {
    const response = await page.request.get('http://127.0.0.1:8411/outbox');
    expect(response.ok()).toBe(true);
    return ((await response.json()) as Delivery[]).filter((m) => m.to === to);
  };
  const prepare = page.waitForResponse(r => r.url().endsWith('/v1/sales/send-document/prepare'));
  await page.getByRole('button', { name: pro ? 'Envoyer la facture pro forma' : 'Envoyer par e-mail', exact: true }).click();
  expect(await (await prepare).json()).toMatchObject({ kind, id, displayNumber: source });
  const dialog = page.getByRole('dialog');
  await dialog.locator('#send-to').fill(to);
  const save = dialog.getByRole('checkbox');
  if (await save.isVisible()) await save.uncheck();
  const filename = pro ? `Pro-forma${source ? '-' + source : ''}.pdf` : `${source}.pdf`;
  await expect(dialog.getByTestId('send-preview')).toContainText(filename);
  expect(await deliveries()).toEqual([]);
  await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const messages = await deliveries();
  expect(messages).toHaveLength(1);
  expect(messages[0]!.subject).toContain(pro ? 'Facture pro forma' : 'Bon de commande');
  expect(messages[0]!.attachments).toHaveLength(1);
  expect(messages[0]!.attachments[0]!.name).toBe(filename);
  expect(messages[0]!.attachments[0]!.bytes).toBeGreaterThan(500);
}
