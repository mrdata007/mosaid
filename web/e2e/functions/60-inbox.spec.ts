// Boîte de réception (docs/functions/inbox.md): send, list, item actions, bin, public links, public page, IA proposals.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, sql } from './helpers';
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
  await step(M, 'Envoyer des documents (primary)', page, async () => {
    for (const n of [1, 2, 3, 4]) {
      await page.getByRole('button', { name: 'Envoyer des documents' }).click();
      const dlg = page.getByRole('dialog');
      await expect(dlg).toContainText('Envoyer des documents');
      await expect(dlg.getByText(/Lecture automatique/)).toBeVisible();
      await dlg.locator('input[type=file]').setInputFiles(PNG);
      await expect(dlg.getByRole('button', { name: 'Retirer' })).toBeVisible();
      await dlg.getByLabel(/Note/).fill(`Facture test ${n}`);
      await dlg.getByRole('button', { name: 'Envoyer', exact: true }).click();
      await expect(page.getByText('Document envoyé : il sera lu dans un instant.')).toBeVisible();
    }
    await expect(rowsOf(page)).toHaveCount(4);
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
  await step(M, '(row click)', page, async () => {
    await rowsOf(page).first().click();
    await expect(page).toHaveURL(/item=/);
    for (const s of ['Reçu', 'Lu', 'À vérifier', 'Brouillon', 'Terminé']) await expect(page.getByText(s, { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/functions/inbox-item.png' });
  });
  await step(M, 'Relire', page, async () => {
    const btn = page.getByRole('button', { name: 'Relire' });
    if ((await btn.count()) === 0) return 'no « Relire » button on this item state (reader off in this stack)';
    await btn.click();
    await expect(page.getByText('Le document sera relu dans un instant.')).toBeVisible();
  });
  await step(M, 'Reclasser', page, async () => {
    const btn = page.getByRole('button', { name: 'Reclasser' });
    if ((await btn.count()) === 0) return 'no « Reclasser » button in this item state';
    await btn.click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Type de document').selectOption({ label: 'Facture fournisseur' });
    await dlg.getByRole('button', { name: 'Reclasser', exact: true }).click();
    await expect(page.getByText('Type modifié à la main : vérifiez avant de créer le brouillon.')).toBeVisible();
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
    await expect(page.getByText('Les documents supprimés restent 30 jours ici. Passé ce délai, ils sont supprimés définitivement.')).toBeVisible();
    for (const h of ['Supprimé le', 'par', 'Effacé définitivement le']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    await page.getByRole('button', { name: /^Restaurer le document du/ }).click();
    await page.getByText('Tous', { exact: true }).first().click();
    await ready(page);
    await expect(rowsOf(page)).toHaveCount(4);
  });
  await step(M, 'Créer le brouillon', page, async () => {
    await rowsOf(page).nth(1).click();
    const btn = page.getByRole('button', { name: 'Créer le brouillon' });
    if ((await btn.count()) === 0) return 'not offered: the item was not read (no AI reader in this stack, class « Pas encore lu »)';
    await btn.click();
  });
  await step(M, 'Saisir la facture à la main', page, async () => {
    const link = page.getByRole('link', { name: 'Saisir la facture à la main' }).or(page.getByRole('button', { name: 'Saisir la facture à la main' }));
    if ((await link.count()) === 0) return 'not offered in this state';
    await link.first().click();
    await expect(page).toHaveURL(/factures-fournisseurs|fournisseur/);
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
    const anon = await browser.newContext({ baseURL: 'http://localhost:4440', locale: 'fr' });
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
    const old = await browser.newContext({ baseURL: 'http://localhost:4440' });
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
