// The assistant's cards against the REAL API: a question about a margin, future cash or VAT opens a card whose figures the browser
// reads with the person's own rights; none of them goes out in the next question. On a phone and a computer, French and Arabic.
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { TEXT_CHAT_NOTICE_VERSION } from '@erp/contract';

const PIN = '482913';
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}`;
const SHOTS = 'test-results/assistant-cards-shots';

async function signIn(browser: Browser, code: string, viewport: { width: number; height: number }): Promise<Page> {
  const phone = viewport.width < 700;
  const ctx = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  const on = await page.request.post('/v1/op/company.enable_text_chat', {
    headers: { 'x-mosaid-web': '1', origin: new URL(page.url()).origin }, data: { noticeVersion: TEXT_CHAT_NOTICE_VERSION },
  });
  expect(on.ok(), await on.text()).toBe(true);
  await page.goto('/');
  return page;
}

async function ask(page: Page, message: string) {
  const input = page.locator('.mo-asst-composer textarea');
  await input.fill(message);
  await page.locator('.mo-asst-send').click();
  await expect(page.locator('.mo-asst-thinking')).toHaveCount(0);
}
const card = (page: Page) => page.locator('.mo-asst-money').last();

test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

test('real API assistant cards: margin, future cash and VAT, read by the browser only', async ({ browser, request }) => {
  test.setTimeout(90_000);
  mkdirSync(SHOTS, { recursive: true });
  const setup = await request.post(`${CONTROL}/cards/setup`);
  expect(setup.ok(), await setup.text()).toBe(true);
  const codes = (await setup.json()) as Record<'owner' | 'plain', string>;
  const page = await signIn(browser, codes.owner, { width: 390, height: 844 });
  const sent: string[] = [];
  const answered: string[] = [];
  page.on('request', (r) => { if (r.url().endsWith('/v1/text-chat/message')) sent.push(r.postData() ?? ''); });
  page.on('response', async (r) => { if (r.url().endsWith('/v1/text-chat/message')) answered.push(await r.text()); });

  await page.getByRole('button', { name: 'Mosaid IA', exact: true }).click();
  await expect(page.getByRole('button', { name: 'TVA à déclarer' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/open-fr-phone.png` });
  await ask(page, 'Quelle est la marge du chantier « Villa Anfa » ?');
  // 10 000 sold, 7 500 of work
  await expect(card(page)).toContainText(/2.500,00/);
  await expect(card(page)).toContainText(/10.000,00/);
  await expect(card(page)).toContainText(/7.500,00/);
  await page.screenshot({ path: `${SHOTS}/margin-fr-phone.png` });
  await ask(page, 'Et la marge du chantier « Maison Rabat » ?');
  await expect(card(page)).toContainText('Nom introuvable');
  await expect(card(page).getByRole('button', { name: 'Dépôt Salé' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/margin-choose-fr-phone.png` });
  await ask(page, 'Ma trésorerie à venir ?');
  // 5 000 today, 2 000 of VAT and 20 000 to pay within 20 days, 12 000 expected in 40
  await expect(card(page)).toContainText(/-17.000,00/);
  await expect(card(page)).toContainText(/-5.000,00/);
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/cash-fr-phone.png` });
  await ask(page, 'TVA à déclarer');
  await expect(card(page)).toContainText(/2.000,00/);
  await page.screenshot({ path: `${SHOTS}/vat-fr-phone.png` });

  // what left for the assistant, and what it answered: no figure of any card
  expect(sent).toHaveLength(4);
  await expect.poll(() => answered.length).toBe(4);
  for (const body of [...sent, ...answered]) expect(body).not.toMatch(/\d[\d\s\u00a0\u202f]*,\d\d|DH|250000|1000000|-1700000|200000/);

  await card(page).getByRole('link', { name: 'Voir le détail' }).click();
  await expect(page).toHaveURL(/\/a\/finance\/fiscalite/);

  // a report from one sentence: 12 000 invoiced, the same in the file
  await page.goto('/?lang=fr');
  await page.getByRole('button', { name: 'Mosaid IA', exact: true }).click();
  await ask(page, 'Un rapport des ventes par client depuis 2026-01-01');
  await expect(card(page)).toContainText('Ventes facturées par client');
  await expect(card(page)).toContainText(/12.000,00/);
  await card(page).getByRole('button', { name: 'Mois' }).click();
  await expect(card(page)).toContainText('Ventes facturées par mois');
  await card(page).getByRole('button', { name: 'Client' }).click();
  await expect(card(page).getByText('Client 1')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 1300 }); // the whole card in one picture
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/report-fr-phone.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [button, ext] of [['Excel', 'xlsx'], ['PDF', 'pdf']] as const) {
    const [file] = await Promise.all([page.waitForEvent('download'), card(page).getByRole('button', { name: button }).click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`^mosaid-rapport-.*\\.${ext}$`));
    await expect(card(page).getByRole('button', { name: button })).toBeEnabled();
  }
  expect(answered.at(-1)).not.toMatch(/12.?000|1200000/);

  // Arabic, on the phone then on a computer
  await page.goto('/?lang=ar');
  await page.getByRole('button', { name: 'Mosaid IA', exact: true }).click();
  await ask(page, 'الخزينة المقبلة');
  await expect(card(page)).toContainText(/-17.000,00/);
  await page.screenshot({ path: `${SHOTS}/cash-ar-phone.png` });
  await ask(page, 'تقرير المبيعات حسب الشهر');
  await expect(card(page)).toContainText('المبيعات المفوترة حسب الشهر');
  await expect(card(page)).toContainText(/12.000,00/);
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/report-ar-phone.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await ask(page, 'هامش الورش « Villa Anfa »');
  await expect(card(page)).toContainText(/2.500,00/);
  await page.screenshot({ path: `${SHOTS}/margin-ar-computer.png` });

  // a company without Finance: one plain sentence, no figure, and the two new shortcuts are not offered
  const plain = await signIn(browser, codes.plain, { width: 390, height: 844 });
  await plain.getByRole('button', { name: 'Mosaid IA', exact: true }).click();
  await expect(plain.getByRole('button', { name: 'Ventes de ce mois' })).toBeVisible();
  await expect(plain.getByRole('button', { name: 'TVA à déclarer' })).toHaveCount(0);
  await ask(plain, 'TVA à déclarer');
  await expect(card(plain)).toContainText('pas ouverts pour votre compte');
});
