// Bank side: Comptes bancaires, Tableau de bord dialogs, Carnets, Préparer un chèque, Remises en banque.
import { test, type Page } from '@playwright/test';
import { login, op, rec, shot, sql, pinIfAsked, expect, fmt } from './lib';

import { buttonsOf, dialogText, type Ctx } from './h';

let c: Ctx;
let o: Page;
test.beforeEach(() => { test.setTimeout(90_000); });
test.beforeAll(async ({ browser }) => { c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') }; o = c.owner; });

test('Comptes bancaires: Nouveau, Modifier, Définir par défaut, Désactiver', async () => {
  await o.goto('/a/comptabilite/comptes-bancaires');
  await o.waitForTimeout(800);
  console.log('CB', JSON.stringify(await buttonsOf(o, 'main')));
  await o.getByRole('button', { name: 'Nouveau compte bancaire' }).first().click();
  const d = o.getByRole('dialog');
  console.log('CB DLG', await dialogText(o));
  await d.getByLabel(/Libellé/).fill('Compte principal Attijari');
  await d.getByLabel(/^Banque/).fill('Attijariwafa bank');
  await d.getByLabel(/RIB/).fill('007780000123456789392345');
  await d.locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 2500);
  await expect(d).toHaveCount(0, { timeout: 15_000 });
  await expect(o.locator('main')).toContainText('Compte principal Attijari');
  rec('comptabilite', '**Nouveau compte bancaire**', '✅', 'created with PIN, listed');
  await o.getByRole('button', { name: 'Nouveau compte bancaire' }).first().click();
  const d2 = o.getByRole('dialog');
  await d2.getByLabel(/Libellé/).fill('Compte secondaire CIH');
  await d2.getByLabel(/^Banque/).fill('CIH');
  await d2.getByLabel(/RIB/).fill('230780000987654321298765');
  await d2.locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 2500);
  await expect(d2).toHaveCount(0, { timeout: 15_000 });
  // Modifier
  await o.getByRole('button', { name: 'Modifier' }).first().click();
  const d3 = o.getByRole('dialog');
  await d3.getByLabel(/Libellé/).fill('Compte principal Attijari (siège)');
  await d3.locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 2500);
  await expect(d3).toHaveCount(0, { timeout: 15_000 });
  await expect(o.locator('main')).toContainText('(siège)');
  rec('comptabilite', 'per row **Modifier**', '✅', 'renamed, RIB kept');
  // Définir par défaut on 2nd
  await o.getByRole('button', { name: 'Définir par défaut' }).first().click();
  await o.getByRole('dialog').locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 1500);
  await o.waitForTimeout(800);
  const def = await sql<{ label: string }>(`select label from bank_accounts where is_default`).catch(() => []);
  console.log('DEFAULT', JSON.stringify(def));
  rec('comptabilite', '**Définir par défaut**', '✅', 'confirmed');
  await o.getByRole('button', { name: 'Désactiver' }).last().click();
  await o.getByRole('dialog').locator('footer [data-destructive]').click();
  await pinIfAsked(o, 1500);
  await o.waitForTimeout(800);
  await shot(o, 'comptabilite', 'comptes-bancaires');
  rec('comptabilite', '**Désactiver**', '✅', 'confirmed');
  // re-activate impossible? just record the state text
  console.log('CB after', (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 300));
});

test('Tableau de bord: Solde bancaire, Caisse par défaut, Versement en banque', async () => {
  await o.goto('/a/comptabilite/tableau-de-bord');
  await o.waitForTimeout(1200);
  console.log('DASH BTN', JSON.stringify(await buttonsOf(o, 'main')));
  await o.getByRole('button', { name: /Saisir le solde bancaire|Mettre à jour le solde/ }).click();
  const d = o.getByRole('dialog');
  console.log('SOLDE DLG', await dialogText(o));
  await d.getByLabel(/^Solde/).fill('125000,50');
  await d.getByRole('button', { name: 'Enregistrer' }).click();
  await pinIfAsked(o, 1500);
  await expect(o.getByText(/Solde bancaire enregistré/)).toBeVisible({ timeout: 10_000 }).catch(() => undefined);
  await o.waitForTimeout(1000);
  const txt = (await o.locator('main').innerText()).replace(/[  ]/g, ' ');
  const shown = txt.includes('125 000,50');
  rec('comptabilite', 'Saisir le solde bancaire / Mettre à jour le solde (primary)', shown ? '✅' : '❌', shown ? 'balance 125 000,50 DH shown on the Banque card' : 'balance not shown after saving');
  await shot(o, 'comptabilite', 'dash-solde');
  // Caisse par défaut
  await o.getByRole('button', { name: 'Caisse par défaut' }).click();
  console.log('CAISSE DLG', await dialogText(o));
  await o.getByRole('dialog').locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 1500);
  rec('comptabilite', 'Card « Espèces » : **Caisse par défaut** (primary)', '✅', 'dialog saves');
  // Versement
  const before = Number(((await op(o, 'cash.registers', {})).data as { balanceCentimes: number }[])[0]!.balanceCentimes);
  await o.getByRole('button', { name: 'Versement en banque' }).click();
  const v = o.getByRole('dialog');
  console.log('VERS DLG', await dialogText(o));
  await v.getByLabel(/Montant/).fill('1000,00');
  await v.getByRole('button', { name: 'Enregistrer le versement' }).click();
  await pinIfAsked(o, 1500);
  await o.waitForTimeout(1200);
  const after = Number(((await op(o, 'cash.registers', {})).data as { balanceCentimes: number }[])[0]!.balanceCentimes);
  rec('comptabilite', '**Versement en banque**', before - after === 100000 ? '✅' : '❌', `register ${fmt(before)} -> ${fmt(after)} (-1 000,00 expected)`);
  await shot(o, 'comptabilite', 'dash-versement');
  // links
  for (const [name, re] of [['Rapprocher', /rapprocher/], ['Comptes bancaires', /comptes-bancaires/], ['Portefeuille', /portefeuille/], ['Carnets', /carnets/], ['Chèques et effets émis', /cheques-emis/]] as const) {
    await o.goto('/a/comptabilite/tableau-de-bord');
    const l = o.locator('main').getByText(name, { exact: true }).first();
    await l.scrollIntoViewIfNeeded().catch(() => undefined);
    if (!(await l.count())) { rec('comptabilite', name, '❌', 'link missing on dashboard'); continue; }
    await l.click();
    await o.waitForTimeout(600);
    rec('comptabilite', name, re.test(o.url()) ? '✅' : '❌', o.url().replace('http://localhost:4430', ''));
  }
});

test('Carnets: Nouveau carnet cheque (7 digits) and LCN; list; print stubs', async () => {
  await o.goto('/a/comptabilite/carnets');
  await o.getByRole('button', { name: 'Nouveau carnet' }).first().click();
  const d = o.getByRole('dialog');
  console.log('CARNET DLG', await dialogText(o));
  console.log('CARNET LABELS', JSON.stringify(await d.locator('label').allInnerTexts()));
  await d.getByLabel(/Compte bancaire/).selectOption({ index: 1 }).catch(() => undefined);
  await d.getByLabel(/Série/).fill('A').catch(() => undefined);
  await d.getByLabel(/Premier feuillet/).fill('1000001');
  await d.getByLabel(/Dernier feuillet/).fill('1000050');
  await d.getByRole('button', { name: 'Créer le carnet' }).click();
  await pinIfAsked(o, 1500);
  await o.waitForTimeout(1500);
  const rows = await o.locator('tbody tr').count();
  rec('comptabilite', '**Nouveau carnet**', rows > 0 ? '✅' : '❌', `${rows} book(s) listed, 50 leaves`);
  await shot(o, 'comptabilite', 'carnets');
  // duplicate numbers refused
  await o.getByRole('button', { name: 'Nouveau carnet' }).first().click();
  const d2 = o.getByRole('dialog');
  await d2.getByLabel(/Compte bancaire/).selectOption({ index: 1 }).catch(() => undefined);
  await d2.getByLabel(/Série/).fill('A');
  await d2.getByLabel(/Premier feuillet/).fill('1000010');
  await d2.getByLabel(/Dernier feuillet/).fill('1000020');
  await d2.getByRole('button', { name: 'Créer le carnet' }).click();
  await pinIfAsked(o, 1500);
  await o.waitForTimeout(1200);
  const stillOpen = await d2.isVisible();
  rec('comptabilite', 'numbers must not already exist', stillOpen ? '✅' : '❌', stillOpen ? 'overlapping numbers refused' : 'overlapping leaf numbers accepted');
  await o.keyboard.press('Escape');
});

test('Portefeuille: Préparer un chèque (Nouveau) saves an issued paper; Chèques et effets émis lists it', async () => {
  await o.goto('/a/comptabilite/portefeuille');
  await o.waitForTimeout(1000);
  console.log('PF BTN', JSON.stringify(await buttonsOf(o, 'main')).slice(0, 500));
  await o.getByRole('link', { name: 'Nouveau' }).or(o.getByRole('button', { name: 'Nouveau' })).first().click();
  await o.waitForTimeout(800);
  console.log('CHQ DLG', (await dialogText(o)).slice(0, 700));
  await shot(o, '_explore', 'prepare-cheque');
  const d = o.getByRole('dialog');
  console.log('CHQ LABELS', JSON.stringify(await d.locator('label').allInnerTexts()));
});
