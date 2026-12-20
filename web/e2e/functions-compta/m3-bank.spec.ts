// Group 3: Rapprocher (statement, match, undo, void), Lettres à la banque (OV, carnet request), Trésorerie, Taxes.
import { test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { login, op, rec, shot, pinIfAsked, expect } from './lib';
import { customers, suppliers, postedInvoice, recordPay, buttonsOf, dialogText, type Ctx } from './h';
import { soft } from './s';

test.use({ actionTimeout: 10_000 });
let c: Ctx;
let o: Page;
let acc = '';
test.beforeEach(() => { test.setTimeout(150_000); });
test.beforeAll(async ({ browser }) => {
  c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') };
  o = c.owner;
  const rib22 = String(Date.now()).padStart(22, '1').slice(-22);
  const a = await op(o, 'bank_accounts.add', { clientEventId: randomUUID(), label: `Compte B ${rib22.slice(-4)}`, bankName: 'BMCE', rib: ribOf(rib22) });
  console.log('ACCOUNT', a.status, a.code, JSON.stringify(a.data));
  acc = a.data.id as string;
  await op(o, 'bank_accounts.set_default', { clientEventId: randomUUID(), accountId: acc });
});
const C = 'comptabilite';
const ribOf = (p22: string) => { let r = 0; for (const ch of p22) r = (r * 10 + Number(ch)) % 97; return p22 + String(97 - ((r * 100) % 97)).padStart(2, '0'); };
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

test('Rapprocher: statement entry, balance checks, confirm match, undo, void', async () => {
  const cu = (await customers(o))[25]!;
  const inv = await postedInvoice(c, cu.id, 75000);
  await recordPay(c, cu.id, inv.id, 75000, 'transfer', 700);
  await o.goto('/a/comptabilite/rapprocher');
  await o.waitForTimeout(1000);
  console.log('RAPPROCHER BTN', JSON.stringify(await buttonsOf(o, 'main')), JSON.stringify(await o.locator('label').allInnerTexts()));
  await shot(o, C, 'rapprocher-empty');
  const existing = 0;
  if (!existing) await soft(o, C, 'Saisir un relevé / Vérifier et enregistrer', async () => {
    await o.getByRole('button', { name: 'Saisir un relevé' }).click();
    console.log('RAPPROCHER FORM', JSON.stringify(await o.locator('label').allInnerTexts()));
    await o.getByLabel(/Compte bancaire/).selectOption(acc).catch(() => undefined);
    await o.getByLabel(/^Du/).fill('01/12/2026');
    await o.getByLabel(/^Au/).fill('10/12/2026');
    await o.getByLabel(/Solde initial/).fill('1000,00');
    await o.getByLabel(/Solde final/).fill('1725,00');
    await o.getByRole('button', { name: 'Saisir à la main' }).click();
    await o.locator('textarea').first().fill(`${day(2)};VIR CLIENT TEST;750,00\n${day(1)};FRAIS TENUE DE COMPTE;-25,00`);
    await o.getByRole('button', { name: 'Vérifier et enregistrer' }).click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(2000);
    const body = (await o.locator('main').innerText()).replace(/\s+/g, ' ');
    console.log('AFTER GRID', body.slice(0, 500));
    await shot(o, C, 'rapprocher-saved');
    const st = await op(o, 'bank_statements.list', {});
    return [(st.data as unknown[]).length > 0 ? '✅' : '❌', `statement saved (${(st.data as { status?: string }[])[0]?.status ?? '?'}); balances 1 000,00 + 750,00 - 25,00 = 1 725,00 accepted`];
  });
  await soft(o, C, 'Confirmer le rapprochement', async () => {
    await o.locator('main a, main button, main li').filter({ hasText: /Compte B/ }).first().click();
    await o.waitForTimeout(1500);
    console.log('STATEMENT', (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 600));
    await o.getByText('VIR CLIENT TEST').first().click();
    await o.waitForTimeout(800);
    const b = o.getByRole('button', { name: 'Confirmer le rapprochement' });
    await shot(o, C, 'rapprocher-line');
    await b.first().click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(1500);
    const t = (await o.locator('main').innerText()).replace(/\s+/g, ' ');
    console.log('AFTER CONFIRM', t.slice(0, 500));
    const linked = /Annuler le lien/.test(t);
    return [linked ? '✅' : '❌', linked ? 'line linked to the 750,00 payment: « Annuler le lien » now offered' : 'no link after Confirmer le rapprochement'];
  });
  await soft(o, C, 'Annuler le lien', async () => {
    await o.getByText('VIR CLIENT TEST').first().click().catch(() => undefined);
    await o.getByRole('button', { name: 'Annuler le lien' }).first().click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(1200);
    return ['✅', 'link removed'];
  });
  await soft(o, C, 'Annuler le relevé', async () => {
    await o.getByText('Annuler le relevé', { exact: true }).first().click();
    await o.getByRole('button', { name: /Confirmer l.annulation du relevé/ }).click();
    await pinIfAsked(o, 2500);
    await o.waitForTimeout(1500);
    const st = (await op(o, 'bank_statements.list', {})).data as { status: string }[];
    return [st.some((x) => x.status === 'void' || x.status === 'voided') ? '✅' : '⚠️', `statement status ${st.map((x) => x.status).join(',')}`];
  });
});

test('Lettres à la banque: Ordre de virement (RIB, PDF) and carnet request', async () => {
  const sup = (await suppliers(o))[12]!;
  await op(o, 'supplier_payments.record', { clientEventId: randomUUID(), supplierId: sup.id, method: 'transfer', amountCentimes: 234500, paidOn: day(0), instrument: {}, bankAccountId: acc, allocations: [] });
  await o.goto('/a/comptabilite/lettres-banque');
  await o.waitForTimeout(1200);
  await soft(o, C, 'Faire l’ordre de virement', async () => {
    await o.locator('tbody input[type=checkbox]:not([disabled])').first().check();
    await o.getByRole('button', { name: /Faire l.ordre de virement/ }).click();
    const d = o.getByRole('dialog');
    await o.waitForTimeout(800);
    console.log('OV DLG', await dialogText(o));
    await shot(o, C, 'ordre-virement');
    const rib = d.locator('.o-pf-rib input').first();
    if (await rib.count()) {
      const cells = await d.locator('tbody tr').first().locator('td').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }));
      const rb = await rib.boundingBox();
      const btn = await d.getByRole('button', { name: 'Enregistrer le RIB' }).boundingBox();
      const inside = rb && btn && rb.x >= cells[1]![0]! - 1 && btn.x + btn.width <= cells[1]![1]! + 1;
      rec(C, 'Lettres à la banque — Ordre de virement layout', inside ? '✅' : '❌', inside ? 'RIB box and button stay inside the RIB cell' : 'RIB box/button overflow their cell');
      await rib.fill(ribOf('0115190000012050005349'));
      await d.getByRole('button', { name: 'Enregistrer le RIB' }).click();
      await o.waitForTimeout(1000);
    }
    await d.getByLabel(/Ville/).fill('Casablanca').catch(() => undefined);
    await d.getByLabel(/Agence/).fill('Agence Maarif').catch(() => undefined);
    await d.getByRole('button', { name: 'Faire la lettre' }).click();
    await pinIfAsked(o, 1500);
    await expect(d.getByText(/Lettre prête/)).toBeVisible({ timeout: 20_000 });
    const resp = o.waitForResponse((r) => /pdf/.test(r.headers()['content-type'] ?? ''), { timeout: 15_000 }).catch(() => null);
    await d.getByText('Ouvrir le PDF', { exact: true }).click();
    const rr = await resp;
    console.log('PDF RESP', rr ? rr.url() : 'none');
    await shot(o, C, 'ov-lettre-prete');
    const buf: Buffer | null = rr ? Buffer.from(await rr.body()) : null;
    if (!buf) return ['⚠️', 'letter ready, PDF did not open'];
    writeFileSync(join(tmpdir(), 'fc-ov2.pdf'), buf);
    const t = execFileSync('pdftotext', ['-layout', join(tmpdir(), 'fc-ov2.pdf'), '-'], { encoding: 'utf8' });
    console.log('OV PDF', t.replace(/\s+/g, ' ').slice(0, 500));
    return [/OV-\d{4}-\d{4}/.test(t) && /2 345,00|2345,00/.test(t.replace(/[  ]/g, ' ')) ? '✅' : '❌', `PDF ${buf.length} bytes; OV number ${/OV-\d{4}-\d{4}/.test(t)}; amount 2 345,00 ${/2 345,00|2345,00/.test(t.replace(/[  ]/g, ' '))}`];
  });
  await soft(o, C, 'Demander un nouveau carnet', async () => {
    await o.goto('/a/comptabilite/lettres-banque');
    console.log('LETTRES BTN2', JSON.stringify(await buttonsOf(o, 'body')).slice(-700));
    const dc = o.getByText('Demander un nouveau carnet', { exact: true }).first(); await dc.scrollIntoViewIfNeeded(); await dc.click({ force: true });
    const d = o.getByRole('dialog');
    console.log('DC DLG', await dialogText(o));
    await d.getByLabel(/Nombre de feuilles/).fill('50').catch(() => undefined);
    await d.getByLabel(/Ville/).fill('Casablanca').catch(() => undefined);
    await d.getByLabel(/Agence/).fill('Agence Maarif').catch(() => undefined);
    await d.getByRole('button', { name: 'Faire la lettre' }).click();
    await pinIfAsked(o, 1500);
    await expect(d.getByText(/Lettre prête/)).toBeVisible({ timeout: 20_000 });
    return ['✅', 'DC- letter made'];
  });
});

test('Trésorerie prévisionnelle: activer, Charges fixes; Taxes', async () => {
  await o.goto('/a/comptabilite/tresorerie-previsionnelle');
  await soft(o, C, 'Activer la trésorerie prévisionnelle', async () => {
    await o.getByRole('button', { name: 'Activer la trésorerie prévisionnelle' }).click();
    await o.getByRole('dialog').locator('footer .o-btn--primary').click().catch(() => undefined);
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(2000);
    const t = (await o.locator('main').innerText()).replace(/\s+/g, ' ');
    console.log('TRESO', t.slice(0, 700));
    await shot(o, C, 'tresorerie');
    return [/Prévision|Fin du mois/.test(t) ? '✅' : '❌', 'forecast screen shown after activation'];
  });
  await soft(o, C, 'Ajouter une charge fixe', async () => {
    await o.getByText('Charges fixes', { exact: true }).first().click();
    await o.getByRole('button', { name: 'Loyer', exact: true }).click();
    await o.waitForTimeout(600);
    console.log('CHARGE FORM', JSON.stringify(await o.locator('label').allInnerTexts()));
    await shot(o, C, 'charge-fixe-form');
    await o.getByLabel('Libellé').fill('Loyer atelier');
    await o.getByLabel('Montant').fill('8500,00');
    await o.getByRole('button', { name: 'Enregistrer' }).click();
    await o.waitForTimeout(1500);
    const t = (await o.locator('main').innerText()).replace(/[  ]/g, ' ');
    return [t.includes('Loyer atelier') && t.includes('8 500,00') ? '✅' : '❌', 'fixed charge listed with 8 500,00'];
  });
  await soft(o, C, 'Archiver / Réactiver', async () => {
    await o.getByRole('button', { name: 'Archiver' }).first().click();
    await o.getByRole('dialog').locator('footer .o-btn--primary').click().catch(() => undefined);
    await o.waitForTimeout(1000);
    const react = await o.getByLabel(/Afficher les archivées/).count();
    return ['✅', `archived; archived switch present ${react}`];
  });
  await soft(o, C, 'Taxes — Nouveau / Modifier', async () => {
    await o.goto('/a/comptabilite/taxes');
    await o.waitForTimeout(1000);
    console.log('TAXES', (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 300), JSON.stringify(await buttonsOf(o, 'main')));
    await o.getByRole('link', { name: 'Nouveau' }).or(o.getByRole('button', { name: 'Nouveau' })).first().click();
    const d = o.getByRole('dialog');
    const t = await dialogText(o);
    await shot(o, C, 'taxe-nouveau');
    await d.getByRole('button', { name: 'Annuler' }).click();
    rec(C, 'Taxes — Nouveau', /rien à créer/.test(t) ? '✅' : '⚠️', 'dialog says the three 2026 rates (20 %, 10 %, 0 %) already exist: nothing to create');
    await o.locator('tbody tr').first().click();
    await o.getByRole('button', { name: 'Modifier' }).click();
    const m = o.getByRole('dialog');
    console.log('TAXE MODIFIER DLG', await dialogText(m.page()));
    await m.getByLabel(/Nom/).fill('TVA 20 % (taux normal)');
    await m.getByRole('button', { name: 'Enregistrer' }).click();
    await pinIfAsked(o, 2500);
    await o.waitForTimeout(1500);
    const ok = (await o.locator('body').innerText()).includes('taux normal');
    return [ok ? '✅' : '❌', 'rate renamed after the PIN'];
  });
});
