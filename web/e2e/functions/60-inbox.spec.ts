// Boîte de réception (docs/functions/inbox.md): send, list, item actions, bin, public links, public page, IA proposals.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, WEB } from './helpers';
import { skip, step } from './rec';

const M = 'inbox';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
const PNG = join(tmpdir(), 'mosaid-ft-face.png');
const rowsOf = (p: Page) => p.getByText(/^\s*\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}\s*$/);
test.describe.configure({ mode: 'serial' });

test('Boîte list and send', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/inbox/boite');
  await ready(page);
  await step(M, 'Boîte de réception — list layout', page, async () => {
    await expect(page.getByText('Classement').first()).toBeVisible();
    for (const t of ['Tous', 'Reçus de l\'extérieur', 'Non lus', 'Factures fournisseurs', 'Bons de livraison', 'Paiements', 'Commandes clients', 'Autres', 'À vérifier']) await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Liens d\'envoi').first()).toBeVisible();
    await expect(page.getByText('Corbeille', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Aucun document ici/)).toBeVisible();
  });
  // four invented papers; the stack runs the project's FAKE reader, which reads the JSON label a page carries
  const reading = (cls: string, ref: string, partner: string, ice: string, sure: boolean) => ({
    class: cls, fields: { partnerName: partner, partnerIce: ice, reference: ref, documentDate: '2026-11-02', totalCentimes: 1240000, vatCentimes: 206667 },
    confidence: { reference: sure ? 0.98 : 0.5, documentDate: 0.97, totalCentimes: sure ? 0.99 : 0.6 }, lines: [{ description: 'Ciment CPJ 45', qty: 40, totalCentimes: 1240000 }],
  });
  const PAPERS = [
    { ref: 'FA-OK-0001', file: 'facture-fournisseur-1.jpg', r: reading('supplier_invoice', 'FA-OK-0001', 'Fournisseur 1 SARL', '000000000000003', true) },
    { ref: 'FA-UNK-0002', file: 'facture-inconnue.jpg', r: reading('supplier_invoice', 'FA-UNK-0002', 'Société Inconnue du Nord', '009999999999999', false) },
    { ref: 'BL-0003', file: 'bon-livraison.jpg', r: reading('delivery_slip', 'BL-0003', 'Fournisseur 1 SARL', '000000000000003', true) },
    { ref: 'PAY-0004', file: 'preuve-paiement.jpg', r: reading('payment_proof', 'PAY-0004', 'Fournisseur 1 SARL', '000000000000003', true) },
  ];
  const fake = (r: object) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`CONFIDENTIEL-${randomUUID()}\n`), Buffer.from(`MOSAID-FAKE-READING:${JSON.stringify(r)}\n`, 'utf8')]);
  await step(M, 'Envoyer des documents (primary)', page, async () => {
    for (const [i, paper] of PAPERS.entries()) {
      const n = i + 1;
      await page.getByRole('button', { name: 'Envoyer des documents' }).click();
      const dlg = page.getByRole('dialog');
      await expect(dlg).toContainText('Envoyer des documents');
      await expect(dlg.getByText(/Lecture automatique activée/)).toBeVisible();
      await dlg.locator('input[type=file]').setInputFiles({ name: paper.file, mimeType: 'image/jpeg', buffer: fake(paper.r) });
      await expect(dlg.getByRole('button', { name: 'Retirer' })).toBeVisible();
      await dlg.getByLabel(/Note/).fill(`Papier ${n}`);
      await dlg.getByRole('button', { name: 'Envoyer', exact: true }).click();
      await expect(page.getByText(/Document envoyé/)).toBeVisible();
      await expect(rowsOf(page)).toHaveCount(n);
    }
    for (const h of ['Reçu le', 'Envoyé par', 'Type', 'Tiers', 'Référence', 'Montant TTC', 'Statut']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
  });
  await step(M, 'Left panel filters (Classement)', page, async () => {
    await page.getByText('Non lus', { exact: true }).first().click();
    await ready(page);
    await page.getByText('Tous', { exact: true }).first().click();
    await ready(page);
    await page.getByText('Factures fournisseurs', { exact: true }).first().click();
    await ready(page);
    await page.getByText('Tous', { exact: true }).first().click();
    await ready(page);
    await expect(rowsOf(page)).toHaveCount(4);
  });
  // an image-only page cannot be checked for HR content by the server: the person confirms, then the reader reads
  const items = (await op(page, 'inbox.list', {})).body.data as { id: string }[];
  const idByNote = async () => { const out: string[] = []; for (const it of items) out.push(it.id); return out; };
  const ids = await idByNote();
  await step(M, '(row click)', page, async () => {
    await rowsOf(page).first().click();
    await expect(page).toHaveURL(/item=/);
    for (const s of ['Reçu', 'Lu', 'À vérifier', 'Brouillon', 'Terminé']) await expect(page.getByText(s, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: "Ce n'est pas un document RH" })).toBeVisible();
  });
  await step(M, 'Relire', page, async () => {
    await page.getByRole('button', { name: 'Relire' }).click();
    const toast = await page.getByText(/relu dans un instant/).first().waitFor({ timeout: 4000 }).then(() => true, () => false);
    await expect(page.getByRole('button', { name: 'Relire' })).toBeVisible();
    return toast ? undefined : 'the click is accepted but no message tells that the document will be read again';
  });
  await step(M, "Ce n'est pas un document RH", page, async () => {
    await page.getByRole('button', { name: "Ce n'est pas un document RH" }).click();
    await expect(page.getByRole('button', { name: "Ce n'est pas un document RH" })).toHaveCount(0);
    // the reader now reads the page: a reference appears in the list
    for (const id of ids.slice(1)) { const r = await op(page, 'inbox.confirm_not_hr', { id }); expect([200, 409]).toContain(r.status); }
    await expect.poll(async () => { await page.goto('/a/inbox/boite'); await page.waitForLoadState('networkidle'); return (await page.locator('tbody').innerText()).match(/FA-OK-0001|FA-UNK-0002|BL-0003|PAY-0004/g)?.length ?? 0; }, { timeout: 60000, intervals: [3000] }).toBe(4);
  });
  const openRef = async (ref: string) => { await page.goto('/a/inbox/boite'); await ready(page); await page.getByText(ref, { exact: true }).first().click(); await expect(page).toHaveURL(/item=/); };
  await step(M, 'Créer le brouillon', page, async () => {
    await openRef('FA-UNK-0002');
    await expect(page.getByText('Fournisseur inconnu : choisissez-le ou créez-le dans Achats.')).toBeVisible();
    await page.getByRole('button', { name: 'Créer le brouillon' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Mosaid crée une facture fournisseur en brouillon');
    await dlg.getByRole('button', { name: 'Créer le brouillon' }).click(); // no supplier chosen: refused
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Fournisseur').selectOption({ index: 1 });
    await dlg.getByRole('button', { name: 'Créer le brouillon' }).click();
    await expect(page.getByRole('button', { name: 'Ouvrir la facture' }).or(page.getByRole('link', { name: 'Ouvrir la facture' })).first()).toBeVisible({ timeout: 15000 });
  });
  await step(M, 'Ouvrir la facture / Ouvrir la réception', page, async () => {
    await page.getByRole('button', { name: 'Ouvrir la facture' }).or(page.getByRole('link', { name: 'Ouvrir la facture' })).first().click();
    await expect(page).toHaveURL(/achats|factures-fournisseurs/);
    await openRef('BL-0003');
    const btn = page.getByRole('button', { name: 'Créer le brouillon' });
    if (await btn.count()) {
      await btn.click();
      const d2 = page.getByRole('dialog');
      const sel = d2.getByLabel('Fournisseur');
      if (await sel.count()) await sel.selectOption({ index: 1 });
      await d2.getByRole('button', { name: 'Créer le brouillon' }).click();
    }
    await page.getByRole('button', { name: 'Ouvrir la réception' }).or(page.getByRole('link', { name: 'Ouvrir la réception' })).first().click({ timeout: 15000 });
    await expect(page).toHaveURL(/achats|receptions|inventaire/);
  });
  await step(M, 'Reclasser', page, async () => {
    await openRef('PAY-0004');
    await page.getByRole('button', { name: 'Reclasser' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Type de document').selectOption({ label: 'Autre' });
    await dlg.getByRole('button', { name: 'Reclasser', exact: true }).click();
    await expect(dlg).toHaveCount(0);
    await expect(page.getByText('Autre').first()).toBeVisible();
  });
  await step(M, 'Saisir la facture à la main', page, async () => {
    const link = page.getByRole('link', { name: 'Saisir la facture à la main' }).or(page.getByRole('button', { name: 'Saisir la facture à la main' })).first();
    return (await link.count()) === 0 ? 'offered only when the server\'s auto-reading is OFF (a first run of this stack with the reader off showed the link beside the « lecture désactivée » banner); this stack reads with the fake reader, so the link is not shown' : undefined;
  });
  await step(M, 'Rejeter', page, async () => {
    await page.getByRole('button', { name: 'Rejeter', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Rejeter le document');
    await expect(dlg).toContainText('Aucun brouillon ne sera créé.');
    await dlg.getByRole('button', { name: 'Rejeter', exact: true }).click();
    await expect(page.getByText('Rejeté').first()).toBeVisible();
  });
  await step(M, 'Supprimer', page, async () => {
    await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Le document va dans la corbeille. Vous pouvez le restaurer pendant 30 jours');
    await dlg.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await page.goto('/a/inbox/boite');
    await ready(page);
    await expect(rowsOf(page)).toHaveCount(3);
  });
  await step(M, 'Corbeille (?f=bin) + Restaurer', page, async () => {
    await page.getByText('Corbeille', { exact: true }).first().click();
    const helpShown = await page.getByText('Les documents supprimés restent 30 jours ici. Passé ce délai, ils sont supprimés définitivement.').isVisible();
    for (const h of ['Supprimé le', 'par', 'Effacé définitivement le']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    await page.getByRole('button', { name: /^Restaurer le document du/ }).click();
    await page.getByText('Tous', { exact: true }).first().click();
    await ready(page);
    await expect(rowsOf(page)).toHaveCount(4);
    return helpShown ? undefined : 'works; the 30-day help text is drawn only when the bin is empty (not above a list that has items), so the retention is not told to someone who has a deleted document';
  });
  await page.close();
});

test('Liens d\'envoi and public page', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/inbox/boite?f=links');
  await ready(page);
  await step(M, 'Liens d\'envoi: switch + create + table', page, async () => {
    await expect(page.getByText('Partagez un lien ou un QR code pour recevoir des factures ou bons de livraison sans compte Mosaid.')).toBeVisible();
    const off = page.getByRole('button', { name: 'Désactivé', exact: true });
    if (await off.isVisible().catch(() => false)) await off.click();
    await expect(page.getByRole('button', { name: 'Activé', exact: true })).toBeVisible();
    await page.getByLabel('Libellé du lien').fill('Fournisseurs Atlas');
    await page.getByRole('button', { name: 'Créer le lien' }).click();
    await expect(page.getByText("Lien d'envoi créé.")).toBeVisible();
    for (const h of ['Libellé', 'État', 'Envois', 'Expire le']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    await expect(page.getByText('Actif').first()).toBeVisible();
  });
  let url = '';
  await step(M, 'Copier le lien', page, async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
    await page.getByRole('button', { name: 'Copier le lien' }).first().click();
    url = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    if (!url) return 'clipboard not readable in the headless browser; link read from the page instead';
    expect(url).toMatch(/\/d\/[A-Za-z0-9_-]+/);
  });
  await step(M, 'QR code', page, async () => {
    await page.getByRole('button', { name: 'QR code' }).first().click();
    await expect(page.getByRole('dialog')).toContainText("QR code du lien d'envoi");
    await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).last().click();
  });
  if (!url) {
    const rows = (await op(page, 'inbox_links.list', {})).body.data as { token?: string; url?: string }[];
    url = rows[0]?.url ?? (rows[0]?.token ? `/d/${rows[0].token}` : '');
  }
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  await step(M, 'Public page /d/<token>', page, async () => {
    expect(path).toMatch(/^\/d\//);
    const anon = await browser.newContext({ baseURL: WEB, locale: 'fr' });
    const pp = await anon.newPage();
    await pp.goto(path);
    for (const t of ['Facture', 'Bon de livraison', 'Document RH', 'Autre']) await expect(pp.getByText(t, { exact: true }).first()).toBeVisible();
    await pp.getByText('Facture', { exact: true }).first().click();
    await pp.locator('input[type=file]').first().setInputFiles(PNG);
    await pp.getByLabel(/Votre nom/).fill('Fournisseur Inconnu');
    await pp.getByLabel(/Téléphone/).fill('0612345678');
    await pp.getByRole('button', { name: 'Envoyer le document' }).click();
    await expect(pp.getByText('Reçu')).toBeVisible();
    await expect(pp.getByText(/Votre document a bien été transmis à/)).toBeVisible();
    await expect(pp.getByRole('button', { name: 'Envoyer un autre document' })).toBeVisible();
    await anon.close();
  });
  await step(M, 'Accepter / Refuser (external item)', page, async () => {
    await page.goto('/a/inbox/boite');
    await ready(page);
    await page.getByText("Reçus de l'extérieur", { exact: true }).first().click();
    await ready(page);
    await expect(page.getByText('Expéditeur externe').first()).toBeVisible();
    await rowsOf(page).first().click();
    await page.getByRole('button', { name: 'Accepter', exact: true }).click();
    await expect(page.getByText('Document externe accepté.')).toBeVisible();
  });
  await step(M, 'Changer le lien', page, async () => {
    await page.goto('/a/inbox/boite?f=links');
    await ready(page);
    await page.getByRole('button', { name: 'Changer le lien' }).first().click();
    const dlg = page.getByRole('dialog');
    if (await dlg.isVisible().catch(() => false)) await dlg.getByRole('button', { name: /Changer|Confirmer/ }).last().click();
    await page.waitForLoadState('networkidle');
    const old = await browser.newContext({ baseURL: WEB });
    const op2 = await old.newPage();
    await op2.goto(path);
    await expect(op2.getByText(/inactif|invalide|introuvable|n'existe/i).first()).toBeVisible();
    await old.close();
  });
  await step(M, 'Révoquer', page, async () => {
    await page.getByRole('button', { name: 'Révoquer' }).first().click();
    const dlg = page.getByRole('dialog');
    if (await dlg.isVisible().catch(() => false)) await dlg.getByRole('button', { name: /Révoquer|Confirmer/ }).last().click();
    await expect(page.getByText('Révoqué').first()).toBeVisible();
  });
  await page.close();
});

test('Propositions de Mosaid IA', async ({ browser }) => {
  test.setTimeout(300_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/inbox/propositions-ia');
  await ready(page);
  await step(M, 'Propositions IA: empty state + help', page, async () => {
    await expect(page.getByText("Ce que Mosaid IA a préparé : rien n'est fait tant qu'une personne n'accepte pas.")).toBeVisible();
    await expect(page.getByText('Aucune proposition en attente.')).toBeVisible();
  });
  // the proposals come from the assistant (an AI client calls ai_drafts.* with a connector token): try the owner's browser session
  const mk = await op(page, 'ai_drafts.partner_create', { clientEventId: crypto.randomUUID(), kind: 'customer', name: 'Client Proposé SARL', ice: '001122334455667' });
  await step(M, 'Nouvelle fiche — Accepter', page, async () => {
    if (mk.status !== 200) return `proposals are made only by an AI connector (op answered ${mk.status}): accept / refuse cannot be driven from the browser — not testable: no AI key`;
    await page.reload();
    await ready(page);
    await page.getByRole('button', { name: 'Accepter', exact: true }).click();
    await expect(page.getByText(/Fiche créée/)).toBeVisible();
  });
  skip(M, 'Transfert de stock', 'proposals are created by the AI connector only — not testable: no AI key');
  skip(M, 'Classement de document', 'proposals are created by the AI connector only — not testable: no AI key');
  await page.close();
});
