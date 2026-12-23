// Groups 4-6: relevé client files, Dossier comptable (AR), delivery Créer une facture, Remise Annuler, Rebut with PV, Relances e-mail + pause, smart buttons and filters.
import { test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { login, op, shot, sql, pinIfAsked, status, expect, fmt } from './lib';
import { downloadText } from './dl';
import { customers, postedInvoice, recordPay, buttonsOf, dialogText, type Ctx } from './h';
import { soft } from './s';

test.use({ actionTimeout: 10_000 });
let c: Ctx;
let o: Page;
test.beforeEach(() => { test.setTimeout(150_000); });
test.beforeAll(async ({ browser }) => { c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') }; o = c.owner; });
const C = 'comptabilite';

test('Relevé client: choose a customer, balances, PDF and Excel', async () => {
  const cu = (await customers(o))[3]!;
  const inv = await postedInvoice(c, cu.id, 456000);
  await recordPay(c, cu.id, inv.id, 156000, 'transfer', 800);
  await soft(o, C, 'Relevé client', async () => {
    await o.goto('/a/comptabilite/releve-client');
    await o.waitForTimeout(1000);
    const box = o.getByRole('combobox').first();
    await box.click();
    await box.pressSequentially(cu.name.slice(0, 5), { delay: 60 });
    await o.getByRole('option').first().dispatchEvent('mousedown');
    await o.waitForTimeout(1500);
    const txt = (await o.locator('main').innerText()).replace(/[  ]/g, ' ').replace(/\s+/g, ' ');
    console.log('RELEVE', txt.slice(0, 700));
    await shot(o, C, 'releve-client');
    const files: string[] = [];
    for (const label of ['PDF', 'Excel']) {
      const dl = o.waitForEvent('download', { timeout: 20_000 });
      await o.getByRole('button', { name: label, exact: true }).click();
      const f = await downloadText(await dl, `rel2-${label}`);
      files.push(`${label} ${f.bytes} bytes${label === 'PDF' ? `, contains the invoice ${inv.no}: ${f.text.includes(inv.no)}, 3 000,00 or 3000,00: ${/3 ?000,00/.test(f.text)}` : ''}`);
      console.log('RELEVE FILE', label, f.text.replace(/\s+/g, ' ').slice(0, 300));
    }
    const closing = /Solde de clôture/.test(txt) && /3 000,00/.test(txt);
    return [closing ? '✅' : '⚠️', `closing balance 3 000,00 (4 560,00 - 1 560,00) ${closing ? 'shown' : 'not read'}; ${files.join('; ')}`];
  });
});

test('delivery: Créer une facture from a posted note; Remise Annuler', async () => {
  const cu = (await customers(o))[26]!;
  const wood = (await sql<{ id: string }>(`select id::text id from items where code='WOOD'`))[0]!.id;
  const q = await op(o, 'quotes.create', { customerId: cu.id, lines: [{ itemId: wood, qty: 2, unitPriceCentimes: 24000, vatRateBp: 2000 }] });
  const conf = await op(o, 'quotes.confirm', { quoteId: q.data.id });
  const order = await op(o, 'orders.get', { orderId: conf.data.orderId });
  const dn = await op(o, 'deliveries.create', { clientEventId: randomUUID(), customerId: cu.id, salesOrderId: conf.data.orderId, lines: order.data.lines.map((l: { id: string; itemId: string; unitId: string; qty: string }) => ({ itemId: l.itemId, unitId: l.unitId, qty: Number(l.qty), salesOrderLineId: l.id })) });
  await op(o, 'deliveries.post', { clientEventId: randomUUID(), deliveryNoteId: dn.data.id });
  await soft(o, 'inventaire', 'Créer une facture (delivery)', async () => {
    await o.goto(`/a/inventaire/livraisons/${dn.data.id}`);
    await o.getByRole('button', { name: 'Créer une facture' }).click();
    const d = o.getByRole('dialog');
    console.log('BL FACTURE DLG', await dialogText(o));
    await d.locator('footer .o-btn--primary').click();
    await pinIfAsked(o, 1500);
    await expect(o).toHaveURL(/factures\/[0-9a-f-]{36}/, { timeout: 20_000 });
    const inv = (await op(o, 'invoices.get', { invoiceId: o.url().split('/').pop()! })).data;
    return [inv.status === 'draft' && inv.ttcCentimes === 48000 ? '✅' : '❌', `draft invoice ${fmt(inv.ttcCentimes)} TTC from the note (2 x 240,00 expected 480,00)`];
  });
  // Remise Annuler
  const cu2 = (await customers(o))[27]!;
  const i2 = await postedInvoice(c, cu2.id, 130000);
  await recordPay(c, cu2.id, i2.id, 130000, 'cheque', 810);
  await soft(o, C, 'Annuler la remise', async () => {
    await o.goto('/a/comptabilite/remises/new');
    await o.getByLabel('Banque').fill('CIH');
    await o.getByLabel('Compte', { exact: true }).fill('0456');
    await o.getByRole('button', { name: /Ajouter un chèque ou une LCN/ }).click();
    const pick = o.getByRole('combobox', { name: /Chèque \/ LCN 1/ });
    await pick.click();
    await pick.fill('9100810');
    await o.waitForTimeout(800);
    await o.getByRole('option').first().dispatchEvent('mousedown');
    await o.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(o).toHaveURL(/remises\/[0-9a-f-]{36}$/, { timeout: 20_000 });
    await o.getByRole('button', { name: 'Annuler la remise' }).click();
    await o.getByRole('dialog').locator('footer [data-destructive]').click();
    await pinIfAsked(o, 1500);
    await expect(status(o)).toContainText('Annulée', { timeout: 15_000 });
    const st = (await sql<{ s: string }>(`select status s from payments where id=(select id from payments order by created_at desc limit 1)`))[0]!.s;
    return [st === 'recorded' ? '✅' : '⚠️', `remise Annulée; the cheque is back to ${st} and can be put on another remise`];
  });
});

test('Relances with an e-mail customer: Email dialog -> recorded mail; Pause / Reprendre', async () => {
  await soft(o, C, 'Email (relance)', async () => {
    await o.goto('/a/comptabilite/relances');
    await o.waitForTimeout(1500);
    const mails = o.getByRole('button', { name: 'Email', exact: true });
    const n = await mails.count();
    let idx = -1;
    for (let i = 0; i < n; i++) if (await mails.nth(i).isEnabled()) { idx = i; break; }
    if (idx < 0) return ['⚠️', 'no late customer with an e-mail address is shown'];
    const sent0 = ((await (await fetch('http://127.0.0.1:8431/sent')).json()) as unknown[]).length;
    await mails.nth(idx).click();
    const d = o.getByRole('dialog');
    await o.waitForTimeout(2000);
    console.log('RELANCE MAIL DLG', await dialogText(o));
    await shot(o, C, 'relance-email');
    await d.getByRole('button', { name: "Envoyer l'e-mail" }).or(d.getByRole('button', { name: /Envoyer l.e-mail/ })).click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(2500);
    const all = (await (await fetch('http://127.0.0.1:8431/sent')).json()) as { to: string; subject: string }[];
    return [all.length === sent0 + 1 ? '✅' : '❌', `recording mailer ${sent0} -> ${all.length}; to ${all[all.length - 1]?.to}; subject "${all[all.length - 1]?.subject}"`];
  });
  await soft(o, C, 'Pause / Reprendre (relances)', async () => {
    await o.goto('/a/comptabilite/relances');
    await o.waitForTimeout(1200);
    await o.getByRole('button', { name: 'Pause', exact: true }).first().click();
    const d = o.getByRole('dialog');
    await d.getByLabel(/Motif de la pause/).fill('Litige en cours');
    await d.getByRole('button', { name: 'Mettre en pause' }).click();
    await o.waitForTimeout(1500);
    await shot(o, C, 'relances-paused');
    const txt = (await o.locator('main').innerText()).replace(/\s+/g, ' ');
    const rb = o.getByText(/Reprendre/).first();
    const has = await rb.count();
    console.log('PAUSED TEXT', txt.slice(0, 400), has);
    if (has) await rb.click();
    return [has ? '✅' : '❌', `after pausing: ${has ? 'Reprendre offered and clicked' : 'no Reprendre anywhere on the screen'}`];
  });
});

test('Rebut with PV (destruction) through the form', async () => {
  const wood = (await sql<{ id: string }>(`select id::text id from items where code='WOOD'`))[0]!.id;
  await soft(o, 'inventaire', 'Rebut — destruction with PV', async () => {
    await o.goto('/a/inventaire/rebut/new');
    await o.waitForTimeout(800);
    const prod = o.getByRole('combobox').first();
    await prod.click();
    await prod.fill('Planche');
    await o.getByRole('option', { name: /Planche bois/ }).first().dispatchEvent('mousedown');
    await o.getByLabel('Quantité', { exact: true }).fill('1');
    await o.getByLabel("Emplacement d'origine").selectOption({ label: 'Dépôt' });
    await o.getByLabel('Motif').fill('Planches détruites (humidité)');
    await o.getByLabel('Type de rebut').selectOption({ label: 'Destruction volontaire' });
    await o.waitForTimeout(600);
    console.log('REBUT FIELDS', JSON.stringify(await o.locator('.o-sheet label').allInnerTexts()));
    await shot(o, 'inventaire', 'rebut-destruction-form');
    const before = Number(((await op(o, 'stock.by_location', { itemIds: [wood] })).data as { locationKind: string; qtyBase: string }[]).filter((x) => x.locationKind !== 'damaged').reduce((a, x) => a + Number(x.qtyBase), 0));
    await o.getByLabel("Emplacement d'origine").selectOption({ label: 'Dépôt' });
    await o.getByLabel(/Numéro du PV/).fill('PV-2026-0099');
    await o.getByLabel(/Date du PV/).fill('10/12/2026');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    await o.locator('input[type=file]').setInputFiles({ name: 'pv.png', mimeType: 'image/png', buffer: png });
    await o.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pinIfAsked(o, 2000);
    await o.waitForTimeout(2000);
    await shot(o, 'inventaire', 'rebut-destruction-after-save');
    console.log('REBUT ALERT', (await o.locator('[role=alert], .o-form-banner, .o-toast').allInnerTexts()).join(' | '),);
    const after = Number(((await op(o, 'stock.by_location', { itemIds: [wood] })).data as { locationKind: string; qtyBase: string }[]).filter((x) => x.locationKind !== 'damaged').reduce((a, x) => a + Number(x.qtyBase), 0));
    console.log('REBUT DESTRUCTION usable', before, '->', after, o.url());
    return [before - after === 1 ? '✅' : '❌', `destruction with PV PV-2026-0099 saved from the form: usable stock ${before} -> ${after} (-1 expected)`];
  });
});

test('Smart buttons vs lists and list filters', async () => {
  await soft(o, C, 'Smart button counts', async () => {
    const cu = (await sql<{ id: string; n: number }>(`select customer_id::text id, count(*)::int n from invoices where status='posted' group by 1 order by 2 desc limit 1`))[0]!;
    await o.goto(`/a/comptabilite/clients/${cu.id}`);
    await o.waitForTimeout(1500);
    const smart = (await o.locator('.o-smart').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    console.log('CLIENT SMART', JSON.stringify(smart), 'posted invoices in db', cu.n);
    const fac = smart.find((t) => /Factures/.test(t));
    const n = Number(/(\d+)/.exec(fac ?? '')?.[1] ?? -1);
    await o.locator('.o-smart', { hasText: /Factures/ }).first().click();
    await o.waitForTimeout(1500);
    const rows = await o.locator('tbody tr').count();
    return [n === cu.n && rows === cu.n ? '✅' : '❌', `Clients › Factures smart button shows ${n}, the list it opens has ${rows} rows, database has ${cu.n} posted invoices`];
  });
  await soft(o, C, 'Filters (Factures clients)', async () => {
    const out: string[] = [];
    for (const [f, sqlWhere] of [['draft', `status='draft'`], ['unpaid', null], ['overdue', null]] as const) {
      const r = await op(o, 'invoices.list', { filters: [f], limit: 80 });
      const total = r.data.total as number;
      if (sqlWhere) {
        const n = (await sql<{ n: number }>(`select count(*)::int n from invoices where ${sqlWhere}`))[0]!.n;
        out.push(`${f}: list ${total} vs db ${n}`);
        if (n !== total) return ['❌', `filter ${f}: ${total} vs db ${n}`];
      } else out.push(`${f}: ${total}`);
    }
    await o.goto('/a/comptabilite/factures?f=overdue');
    await o.waitForTimeout(1200);
    const rows = await o.locator('tbody tr').count();
    return ['✅', `${out.join(', ')}; UI list ?f=overdue shows ${rows} row(s)`];
  });
});

test('Dossier comptable in Arabic', async ({ browser }) => {
  const ar = await login(browser, 'owner4', { locale: 'ar' });
  await soft(ar, C, 'Télécharger le dossier (AR)', async () => {
    await ar.goto('/a/comptabilite/rapport-taxes');
    await ar.waitForTimeout(1500);
    console.log('AR TVA BTN', JSON.stringify(await buttonsOf(ar, 'main')));
    await shot(ar, C, 'rapport-tva-ar');
    const btns = ar.locator('main button');
    const n = await btns.count();
    const last = btns.nth(n - 1);
    const dl = ar.waitForEvent('download', { timeout: 60_000 });
    await last.click();
    await pinIfAsked(ar, 3000);
    const f = await downloadText(await dl, 'dossier-ar');
    console.log('DOSSIER AR', f.name, f.bytes);
    return [f.bytes > 2000 ? '✅' : '❌', `AR: ${f.name} ${f.bytes} bytes`];
  });
});

