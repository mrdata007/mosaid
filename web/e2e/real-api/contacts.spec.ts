// Contacts à trier (database 1635) against the REAL API, with an invented Google: connect, read, sort, the phone's file,
// disconnect. Drawn on a phone and on a computer, in French and in Arabic.
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}`;
const SHOTS = 'test-results/contacts-shots';
const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1440, height: 900 };
const PATH = '/a/crm/contacts-a-trier';
const VCF = [
  'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Bennis;Salma;;;\r\nFN:Salma Bennis\r\nORG:Riad Zellige\r\nTEL;type=CELL:+212 6 61 11 22 33\r\nNOTE:code du portail 1234\r\nEND:VCARD',
  'BEGIN:VCARD\r\nVERSION:2.1\r\nFN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=D8=B9=D9=85=D8=B1\r\nTEL;CELL:0661445566\r\nEND:VCARD',
  'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Taxi\r\nTEL:0661778899\r\nEND:VCARD',
  'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sans numéro\r\nEND:VCARD',
].join('\r\n');

async function signIn(browser: Browser, code: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: COMPUTER, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

test('real API contacts: Google and the phone, sorted into clients and opportunities', async ({ browser, request }) => {
  test.setTimeout(150_000);
  mkdirSync(SHOTS, { recursive: true });
  const { owner, customer } = (await (await request.post(`${CONTROL}/contacts/setup`)).json()) as { owner: string; customer: string };
  const page = await signIn(browser, owner);
  const bodies: string[] = [];
  page.on('request', (r) => bodies.push(r.postData() ?? ''));
  const item = (name: string | RegExp) => page.locator('.o-found-item').filter({ hasText: name });

  await page.goto(PATH);
  await expect(page.getByText('Aucun contact à trier')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/empty-fr-computer.png` });

  // Google: there and back, nothing left in the address, then the server reads
  await page.getByRole('button', { name: 'Connecter Google' }).click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await expect(page.getByText(/Connecté : .*patron@example.com/)).toBeVisible();
  expect(await (await request.post(`${CONTROL}/contacts/round`)).json()).toMatchObject({ failed: 0 });
  await expect(item('Karim Alami')).toHaveCount(1);
  await expect(item('Maman')).toBeVisible();

  // the phone's file: the note never leaves the browser
  await page.getByRole('button', { name: 'Ajouter depuis le téléphone' }).first().click();
  await page.getByLabel(/Fichier de contacts/).setInputFiles({ name: 'contacts.vcf', mimeType: 'text/vcard', buffer: Buffer.from(VCF) });
  await expect(page.getByText('4 contacts trouvés dans le fichier.')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/import-fr-computer.png` });
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(page.getByText('3 contacts ajoutés à la liste.')).toBeVisible();
  await expect(page.getByText(/1 contact sans téléphone/)).toBeVisible();
  await page.getByRole('button', { name: 'Voir la liste' }).click();
  expect(bodies.join('')).not.toContain('portail');
  await expect(item('Salma Bennis')).toBeVisible();
  await expect(item('عمر')).toBeVisible();

  for (const [lang, size, name] of [['fr', COMPUTER, 'computer'], ['fr', PHONE, 'phone'], ['ar', COMPUTER, 'computer'], ['ar', PHONE, 'phone']] as const) {
    await page.setViewportSize(size);
    await page.goto(`${PATH}?lang=${lang}`);
    await expect(item('Salma Bennis')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/list-${lang}-${name}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${PATH}?lang=fr`);
  await expect(item('Salma Bennis')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/list-dark-phone.png` });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize(COMPUTER);
  await page.goto(`${PATH}?lang=fr`);

  // the client the company already has is not offered again
  await page.getByRole('button', { name: /Déjà dans MOSAID/ }).click();
  await expect(page.locator('.o-found-item__note a')).toHaveAttribute('href', `/a/ventes/clients/${customer}`);
  await page.getByRole('button', { name: /^À trier/ }).click();

  await item('Karim Alami').getByRole('button', { name: 'Client' }).click();
  await expect(page.getByText('1 client ajouté.')).toBeVisible();
  await expect(item('Karim Alami')).toHaveCount(0);
  await item('Salma Bennis').getByRole('button', { name: 'Prospect' }).click();
  await expect(page.getByText(/1 opportunité ajoutée/)).toBeVisible();

  // a name another client already has is refused beside the contact; corrected, it goes in
  const rename = async (from: string, to: string) => {
    await item(from).getByRole('button', { name: /^Modifier/ }).click();
    await page.getByRole('textbox', { name: /^Nom/ }).fill(to);
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await rename('achats@hotel-ocean.example', 'Client 1');
  await item('Client 1').getByRole('button', { name: 'Client', exact: true }).click();
  await expect(item('Client 1').getByRole('alert')).toContainText('Un autre client porte déjà ce nom');
  await page.screenshot({ path: `${SHOTS}/refused-fr-computer.png` });
  await rename('Client 1', 'Hôtel Océan');
  await item('Hôtel Océan').getByRole('button', { name: 'Client', exact: true }).click();
  await expect(item('Hôtel Océan')).toHaveCount(0);

  // several at once, then one comes back
  for (const n of ['Maman', 'Taxi']) await item(n).getByRole('checkbox').click();
  await page.screenshot({ path: `${SHOTS}/selected-fr-computer.png` });
  await page.locator('.o-found-bar').getByRole('button', { name: 'Ignorer' }).click();
  await expect(page.getByText('2 contacts ignorés.')).toBeVisible();
  await page.getByRole('button', { name: /^Ignorés/ }).click();
  await item('Taxi').getByRole('button', { name: 'Remettre à trier' }).click();
  await expect(item('Taxi')).toHaveCount(0);

  await page.goto('/a/ventes/clients');
  await expect(page.getByText('Atlas Déco').first()).toBeVisible();
  await expect(page.getByText('Hôtel Océan').first()).toBeVisible();
  await expect(page.getByText('Maman')).toHaveCount(0);
  await page.goto('/a/crm/pipeline');
  await expect(page.getByText(/Riad Zellige|Salma Bennis/).first()).toBeVisible();

  // the same file again adds nothing
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Ajouter depuis le téléphone' }).first().click();
  await page.getByLabel(/Fichier de contacts/).setInputFiles({ name: 'contacts.vcf', mimeType: 'text/vcard', buffer: Buffer.from(VCF) });
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(page.getByText('Aucun nouveau contact.')).toBeVisible();
  await page.getByRole('button', { name: 'Voir la liste' }).click();

  await page.getByRole('button', { name: 'Déconnecter', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Déconnecter' }).click();
  await expect(page.getByRole('button', { name: 'Connecter Google' })).toBeVisible();
  await expect(item('Taxi')).toBeVisible();

  // an old or invented answer connects nothing
  await page.goto(`/google/retour?code=fake-code&state=${'a'.repeat(43)}`);
  await expect(page.getByText(/n’est plus valable/)).toBeVisible();
  await expect(page).toHaveURL(/\/google\/retour$/);
  await page.screenshot({ path: `${SHOTS}/return-fr-computer.png` });
});
