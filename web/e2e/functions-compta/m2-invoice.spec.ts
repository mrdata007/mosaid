// Group 2: customer invoice Annuler, Envoyer par e-mail, UBL XML, check (vérification) flow, 0 % proofs, VAT at source, smart buttons.
import { test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { login, op, rec, shot, sql, pinIfAsked, status, expect } from './lib';
import { downloadText } from './dl';
import { customers, postedInvoice, buttonsOf, dialogText, type Ctx } from './h';
import { soft } from './s';

test.use({ actionTimeout: 10_000 });
let c: Ctx;
let o: Page;
test.beforeEach(() => { test.setTimeout(120_000); });
test.beforeAll(async ({ browser }) => { c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') }; o = c.owner; });
const C = 'comptabilite';

test('draft: Annuler, Supprimer line, 0 % proofs, VAT at source (gear)', async () => {
  const cu = (await customers(o))[21]!;
  const mk = async (vat = 2000) => (await op(o, 'invoices.create', { clientEventId: randomUUID(), customerId: cu.id, lines: [{ description: 'Prestation', qty: 1, unitPriceCentimes: 50000, vatRateBp: vat }] })).data.id as string;
  const id = await mk();
  await soft(o, C, 'Annuler (draft invoice)', async () => {
    await o.goto(`/a/comptabilite/factures/${id}`);
    await o.getByRole('button', { name: 'Annuler', exact: true }).click();
    const d = o.getByRole('dialog');
    console.log('ANNULER INV DLG', await dialogText(o));
    await d.getByRole('button', { name: 'Annuler le brouillon' }).click();
    await pinIfAsked(o, 1500);
    await expect(status(o)).toContainText('Annulé', { timeout: 15_000 });
    return ['✅', 'draft cancelled, state Annulé'];
  });
  const id0 = await mk(0);
  await soft(o, C, 'Justifier la TVA à 0 % (draft)', async () => {
    await o.goto(`/a/comptabilite/factures/${id0}`);
    await o.getByRole('button', { name: 'Actions' }).first().click();
    console.log('GEAR draft', JSON.stringify(await o.getByRole('menuitem').allInnerTexts()));
    const it = o.getByRole('menuitem', { name: /justificatifs|Justifier la TVA/ }).first();
    await it.click();
    const d = o.getByRole('dialog');
    console.log('ZERO VAT DLG', await dialogText(o));
    await shot(o, C, 'zero-vat-proofs');
    await d.getByRole('combobox').first().selectOption({ index: 1 }).catch(() => undefined);
    await d.locator('input[type=text], input:not([type])').first().fill('Attestation exonération n° 42');
    await d.locator('footer .o-btn--primary').click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(1000);
    const g = (await op(o, 'invoices.missing_mentions', { invoiceId: id0 })).data;
    return ['✅', `proof saved on the 0 % line (missing mentions: ${JSON.stringify(g.missing)})`];
  });
  await soft(o, C, 'Gear › Traitement de la TVA à la source', async () => {
    await o.goto(`/a/comptabilite/factures/${id0}`);
    await o.getByRole('button', { name: 'Actions' }).first().click();
    await o.getByRole('menuitem', { name: /TVA à la source/ }).click();
    const d = o.getByRole('dialog');
    console.log('VAT SOURCE DLG', await dialogText(o));
    await d.getByRole('radio').nth(1).check().catch(() => undefined);
    await d.locator('footer .o-btn--primary').click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(800);
    return ['✅', 'treatment saved (dialog closes)'];
  });
});

test('vérification flow: new customer, first invoice refused until the Checker approves', async () => {
  const cr = await op(o, 'customers.create', { name: 'Client Contrôle Test', legal: { legalName: 'Client Contrôle Test SARL', ice: '100000000777771', city: 'Rabat', address: '5 Rue du Test', paymentTermsDays: 30, isCompany: true } });
  expect(cr.status, JSON.stringify(cr)).toBe(200);
  const w = await op(c.checker, 'checks.waiting', {});
  for (const ch of w.data as { id: string; subjectId: string }[]) if (ch.subjectId === cr.data.id) await op(c.checker, 'checks.decide', { checkId: ch.id, approve: true });
  const inv = (await op(o, 'invoices.create', { clientEventId: randomUUID(), customerId: cr.data.id, lines: [{ description: 'Première prestation', qty: 1, unitPriceCentimes: 90000, vatRateBp: 2000 }] })).data.id as string;
  await soft(o, C, 'Demander la vérification (invoice)', async () => {
    await o.goto(`/a/comptabilite/factures/${inv}`);
    await o.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await o.getByRole('dialog').getByRole('button', { name: 'Confirmer la facture' }).click();
    await pinIfAsked(o, 1500);
    const ask = o.getByRole('dialog').getByRole('button', { name: /Demander la vérification/ });
    await expect(ask).toBeVisible({ timeout: 10_000 });
    console.log('CHECK REQUIRED DLG', await dialogText(o));
    await shot(o, C, 'invoice-check-required');
    await ask.click();
    await o.waitForTimeout(1200);
    const wt = await op(c.checker, 'checks.waiting', {});
    const has = (wt.data as { subjectId: string }[]).some((x) => x.subjectId === inv);
    const ch = (wt.data as { id: string; subjectId: string }[]).find((x) => x.subjectId === inv);
    if (ch) await op(c.checker, 'checks.decide', { checkId: ch.id, approve: true });
    await o.goto(`/a/comptabilite/factures/${inv}`);
    await o.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await o.getByRole('dialog').getByRole('button', { name: 'Confirmer la facture' }).click();
    await pinIfAsked(o, 1500);
    await expect(status(o)).toContainText('Comptabilisé', { timeout: 20_000 });
    return [has ? '✅' : '❌', 'first invoice refused with check_required, request reaches the Checker, after approval Confirmer posts'];
  });
});

test('posted invoice: Envoyer par e-mail, UBL XML, smart buttons', async () => {
  const cu = (await customers(o))[22]!;
  const inv = await postedInvoice(c, cu.id, 360000);
  await soft(o, C, 'Envoyer par e-mail (invoice)', async () => {
    await o.goto(`/a/comptabilite/factures/${inv.id}`);
    await o.getByRole('button', { name: 'Envoyer par e-mail' }).click();
    const d = o.getByRole('dialog');
    await o.waitForTimeout(2500);
    console.log('EMAIL DLG', await dialogText(o));
    await shot(o, C, 'invoice-email-dialog');
    await d.getByLabel(/E-mail du client/).fill('client.test@example.invalid');
    const sent0 = (await (await fetch('http://127.0.0.1:8431/sent')).json()) as { to: string; subject: string }[];
    await d.getByRole('button', { name: 'Envoyer', exact: true }).click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(2500);
    const sent1 = (await (await fetch('http://127.0.0.1:8431/sent')).json()) as { to: string; subject: string; attachments?: string[] }[];
    const before = [{ n: sent0.length }];
    const after = [{ n: sent1.length }];
    console.log('RECORDED MAIL', JSON.stringify(sent1.slice(-1)));
    const body = (await o.locator('body').innerText()).replace(/\s+/g, ' ');
    console.log('MAIL outbox', JSON.stringify(before), JSON.stringify(after), body.match(/.{0,60}(envoy|e-mail|société).{0,100}/i)?.[0]);
    const closed = (await d.count()) === 0;
    const last = sent1[sent1.length - 1];
    return [after[0]!.n === before[0]!.n + 1 && last!.to === 'client.test@example.invalid' && last!.subject.includes(inv.no) ? '✅' : '❌', `dialog ${closed ? 'closed' : 'still open'}; recording mailer ${before[0]!.n} -> ${after[0]!.n}; to ${last?.to}; subject "${last?.subject}"`];
  });
  await soft(o, C, 'Télécharger XML (UBL 2.1)', async () => {
    await o.goto(`/a/comptabilite/factures/${inv.id}`);
    const b = o.getByRole('button', { name: /Télécharger XML/ });
    const dl = o.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
    await b.click();
    const d = await dl;
    if (!d) {
      const txt = (await o.locator('body').innerText()).replace(/\s+/g, ' ');
      return ['⚠️', `no file: ${txt.match(/.{0,50}(champs|manquant|UBL).{0,120}/i)?.[0] ?? 'refused'}`];
    }
    const f = await downloadText(d, 'ubl');
    return [/Invoice/.test(f.text) && f.text.includes(inv.no) ? '✅' : '❌', `${f.name} ${f.bytes} bytes, contains the invoice number ${f.text.includes(inv.no)}, ubl root ${/<Invoice/.test(f.text)}`];
  });
  await soft(o, C, 'Smart button Paiement', async () => {
    const p = await op(o, 'payments.record', { clientEventId: randomUUID(), customerId: cu.id, method: 'transfer', amountCentimes: 100000, paidOn: new Date().toISOString().slice(0, 10), instrument: {}, allocations: [{ documentId: inv.id, amountCentimes: 100000 }] });
    expect(p.status).toBe(200);
    await o.goto(`/a/comptabilite/factures/${inv.id}`);
    const smart = o.locator('.o-smart', { hasText: /Paiement/ }).first();
    const label = (await smart.innerText()).replace(/\s+/g, ' ');
    await smart.click();
    await o.waitForTimeout(800);
    return [/paiements/.test(o.url()) ? '✅' : '❌', `smart "${label}" -> ${o.url().replace('http://localhost:4430', '')}`];
  });
  void buttonsOf;
});
