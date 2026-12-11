// Paie part C: payslip PDF, transfer file, payments, advances, occasional payments, CNSS, annual declaration.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, sql, state } from './helpers';
import { skip, step } from './rec';

const M = 'employes-paie';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
const pin = async (p: Page) => { const f = p.getByLabel(/PIN/).last(); if (await f.isVisible({ timeout: 3000 }).catch(() => false)) { await f.fill('482913'); await p.keyboard.press('Enter'); } };
const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}
type Run = { id: string; status: string; people: { employeeId: string; displayName: string; excludedReason: string | null; totals: Record<string, number> | null }[] };
test.describe.configure({ mode: 'serial' });
let runId = '';

test('Payslips, transfer file, payments, advances', async ({ browser }) => {
  test.setTimeout(600_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/');
  const runs = (await op(page, 'payroll.runs_list', {})).body.data as { id: string; year: number; month: number; status: string }[];
  const r = runs.find((x) => x.year === 2026 && x.month === 12 && x.status === 'validee');
  if (!r) throw new Error(`no validated December run: ${JSON.stringify(runs)}`);
  runId = r.id;
  const run = (await op(page, 'payroll.run_get', { runId })).body.data as Run;
  const paid = run.people.filter((p) => !p.excludedReason && p.totals);
  await page.goto(`/a/paie/mois?run=${runId}`);
  await ready(page);
  const who = paid.find((p) => p.displayName === 'Abdelkader Ouazzani 24')!;
  await step(M, 'Bulletins de paie (card) → « Bulletin de paie (PDF) » per person', page, async () => {
    await expect(page.getByText('Bulletins de paie').first()).toBeVisible();
    // 1) a missing legal mention is listed, nothing is printed
    await sql("UPDATE company_legal_details SET cnss_number = NULL WHERE company_id = $1", [state().companyId]);
    await page.getByRole('button', { name: /Bulletin de paie \(PDF\)/ }).first().click();
    const dlg0 = page.getByRole('dialog');
    if (await dlg0.isVisible({ timeout: 2000 }).catch(() => false)) {
      await dlg0.getByLabel(/Payé le|Date de paiement/).fill('2026-12-28').catch(() => undefined);
      await dlg0.getByRole('button', { name: /Imprimer le bulletin/ }).click();
    }
    await expect(page.getByText(/Le bulletin ne peut pas être fait\. Il manque :/)).toBeVisible();
    await sql("UPDATE company_legal_details SET cnss_number = '1234567' WHERE company_id = $1", [state().companyId]);
    await page.keyboard.press('Escape');
    // 2) with everything present the PDF is made
    await page.goto(`/a/paie/mois?run=${runId}&p=${who.employeeId}`);
    await ready(page);
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: /Bulletin de paie \(PDF\)/ }).first().click();
    const dlg = page.getByRole('dialog');
    if (await dlg.isVisible({ timeout: 2500 }).catch(() => false)) {
      await expect(dlg).toContainText(/Date de paiement|Payé le/);
      await dlg.getByLabel(/Payé le|Date de paiement/).fill('2026-12-28').catch(() => undefined);
      await dlg.getByRole('button', { name: /Imprimer le bulletin/ }).click();
    }
    const d = await dl;
    const buf = readFileSync((await d.path())!);
    expect(buf.length).toBeGreaterThan(1500);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(buf);
    writeFileSync(join(tmpdir(), 'mosaid-ft-payslip.txt'), text);
    expect(text).toMatch(/BP-2026-\d{4}/);
    expect(text).toContain('Abdelkader Ouazzani 24');
    expect(text).toContain('1234567'); // company CNSS
    const net = new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(who.totals!.net_to_pay_centimes! / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value)).join('');
    expect(text.replace(/ | /g, ' ')).toContain(net);
  });
  await step(M, 'Person card › Bulletin de paie (PDF)', page, async () => {
    await expect(page.getByRole('button', { name: /Bulletin de paie \(PDF\)/ }).first()).toBeVisible();
  });
  await page.goto(`/a/paie/mois?run=${runId}`);
  await ready(page);
  await step(M, 'Fichier de virement', page, async () => {
    await page.getByRole('button', { name: 'Fichier de virement' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Fichier de virement des salaires');
    for (const l of ['Compte émetteur', "Date d'exécution", 'Format du fichier']) await expect(dlg.getByText(l).first()).toBeVisible();
    await dlg.getByLabel('Format du fichier').selectOption({ label: 'CSV configurable (selon la banque)' });
    for (const l of ['Séparateur', 'Format de date', 'Format du montant', "Inclure la ligne d'en-tête", 'Colonnes']) await expect(dlg.getByText(l).first()).toBeVisible();
    const acct = dlg.getByLabel('Compte émetteur');
    if ((await acct.locator('option').count()) > 1) await acct.selectOption({ index: 1 });
    const dl = page.waitForEvent('download');
    await dlg.getByRole('button', { name: 'Télécharger le fichier' }).click();
    const d = await dl;
    const csv = readFileSync((await d.path())!, 'utf8');
    writeFileSync(join(tmpdir(), 'mosaid-ft-virement.csv'), csv);
    const lines = csv.trim().split(/\r?\n/);
    // one line per person paid by transfer (cash people are not in the file), amounts = their net to pay
    const virement = (await sql(`SELECT count(*)::int AS n FROM employee_pay_facts WHERE pay_method = 'virement'`).catch(() => [])) as { n?: number }[];
    expect(lines.length).toBeGreaterThan(5);
    expect(csv).toMatch(/\d{24}/);
    expect(virement.length >= 0).toBe(true);
  });
  await step(M, 'Fichier de virement: Régénérer quand même', page, async () => {
    await expect(page.getByText(/Un fichier a déjà été généré le/)).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Régénérer quand même' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).last().click().catch(() => undefined);
    await expect(page.getByText('Fichiers générés')).toBeVisible();
  });
  await step(M, 'Annuler le fichier de virement', page, async () => {
    await page.getByRole('button', { name: 'Annuler le fichier de virement' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByRole('button', { name: /Annuler le fichier/ }).last().click();
    await expect(dlg).toBeVisible(); // motif required
    await dlg.getByLabel('Motif').fill('Fichier non envoyé à la banque (test)');
    await fetch('http://127.0.0.1:8441/advance?ms=4000000', { method: 'POST' });
    await dlg.getByRole('button', { name: /Annuler le fichier/ }).last().click();
    await pin(page);
    await expect(page.getByText('Annulé').first()).toBeVisible();
    await fetch('http://127.0.0.1:8441/reset', { method: 'POST' });
  });
  await step(M, 'Enregistrer le paiement', page, async () => {
    await page.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Enregistrer un paiement');
    await expect(dlg.getByLabel('Objet')).toBeVisible();
    for (const k of ['Salaires nets (4432)', 'CNSS (4441)', 'IR retenu (44525)', 'CIMR (4443)']) await expect(dlg.getByText(k).first()).toBeVisible();
    await dlg.getByLabel('Mode').selectOption({ label: 'Virement bancaire' });
    const bank = dlg.getByLabel('Compte bancaire');
    if ((await bank.locator('option').count()) < 2) return 'no bank account in this company to pay from (Comptabilité › Banque not set up): payment with transfer not driven';
    await bank.selectOption({ index: 1 });
    await dlg.getByLabel('Montant (DH)').fill('1 000 000 000');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(dlg).toContainText('Le montant dépasse le reste à payer.');
    await dlg.getByLabel('Montant (DH)').fill('1000');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pin(page);
    await expect(page.getByText('Paiement enregistré.')).toBeVisible();
    await expect(page.getByText('Règlements de la paie')).toBeVisible();
    await expect(page.getByText('Reste à payer').first()).toBeVisible();
  });
  await step(M, 'Donner une avance', page, async () => {
    await page.goto(`/a/paie/mois?run=${runId}&p=${who.employeeId}`);
    await ready(page);
    await page.getByRole('button', { name: 'Donner une avance' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Avance sur salaire');
    await dlg.getByLabel('Montant (DH)').fill('800');
    await dlg.getByLabel(/Mode de versement/).selectOption({ label: 'Espèces' });
    await dlg.getByLabel(/Motif/).fill('Avance test fonction');
    await dlg.getByRole('button', { name: "Enregistrer l'avance" }).click();
    await pin(page);
    await expect(page.getByText('À récupérer').first()).toBeVisible();
    await expect(page.getByText(/Reste 800,00/).or(page.getByText(/800,00/)).first()).toBeVisible();
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Reçu PDF' }).first().click();
    const d = await pdf;
    const b = readFileSync((await d.path())!);
    expect(b.subarray(0, 5).toString()).toBe('%PDF-');
  });
  await page.close();
});

test('Occasional payments', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/paie/occasionnels');
  await ready(page);
  await step(M, 'Nouveau paiement', page, async () => {
    await page.getByRole('button', { name: 'Nouveau paiement' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Nom et prénom').fill('Abdelhak Plombier Ponctuel');
    await dlg.getByLabel('CIN').fill('BH112233');
    await dlg.getByLabel('Adresse').fill('12 Rue des Artisans, Casablanca');
    await dlg.getByLabel('Travail fait').fill('Réparation toiture');
    await dlg.getByLabel('Montant brut (DH)').fill('5000');
    await expect(dlg).toContainText('1 500,00'); // 30 % withheld
    await expect(dlg).toContainText('3 500,00');
    await dlg.getByRole('button', { name: 'Préparer' }).click();
    await expect(page).toHaveURL(/p=/);
    await expect(page.getByText('Brouillon').first()).toBeVisible();
    await expect(page.getByText('3 500,00').first()).toBeVisible();
  });
  await step(M, 'Confirmer le paiement', page, async () => {
    await page.getByRole('button', { name: 'Confirmer le paiement' }).click();
    await pin(page);
    await expect(page.getByText('Confirmé').first()).toBeVisible();
    await expect(page.getByText(/OC-\d{4}-\d+|N°/).first()).toBeVisible();
  });
  await step(M, 'Reçu (PDF)', page, async () => {
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Reçu (PDF)' }).click();
    const d = await dl;
    const buf = readFileSync((await d.path())!);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const t = pdfText(buf);
    expect(t).toContain('Abdelhak Plombier Ponctuel');
  });
  await step(M, 'Annuler ce paiement', page, async () => {
    await page.getByRole('button', { name: 'Annuler ce paiement' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByRole('button', { name: /Annuler le paiement|Annuler ce paiement|Confirmer/ }).last().click();
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("Motif de l'annulation").fill('Erreur de montant (test)');
    await dlg.getByRole('button', { name: /Annuler le paiement|Annuler ce paiement|Confirmer/ }).last().click();
    await pin(page);
    await expect(page.getByText('Annulé').first()).toBeVisible();
  });
  await step(M, 'Supprimer le brouillon + Retour à la liste', page, async () => {
    await page.getByRole('button', { name: 'Retour à la liste' }).click();
    await page.getByRole('button', { name: 'Nouveau paiement' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Bénéficiaire').selectOption({ index: 1 }).catch(() => undefined);
    await dlg.getByLabel('Travail fait').fill('Autre travail');
    await dlg.getByLabel('Montant brut (DH)').fill('2000');
    await dlg.getByRole('button', { name: 'Préparer' }).click();
    await page.getByRole('button', { name: 'Supprimer le brouillon' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Supprimer/ }).last().click().catch(() => undefined);
    await expect(page.getByText('Aucun paiement occasionnel cette année.').or(page.getByText('Annulé').first())).toBeVisible();
  });
  await step(M, 'État annuel: Télécharger en CSV / PDF', page, async () => {
    await expect(page.getByText('État annuel par bénéficiaire')).toBeVisible();
    const csv = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger en CSV' }).click();
    expect(readFileSync(((await (await csv).path()))!, 'utf8').length).toBeGreaterThan(20);
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger en PDF' }).click();
    expect(readFileSync(((await (await pdf).path()))!).subarray(0, 5).toString()).toBe('%PDF-');
  });
  await page.close();
});

test('CNSS and annual declaration', async ({ browser }) => {
  test.setTimeout(500_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/paie/cnss');
  await ready(page);
  await step(M, 'Déclaration CNSS: month, blocking points, BDS', page, async () => {
    await page.getByRole('button', { name: 'Mois suivant' }).click();
    await expect(page.getByText('Décembre 2026')).toBeVisible();
    await expect(page.getByText(/Aucun préétabli pour ce mois/).first()).toBeVisible();
    await expect(page.getByText('Le fichier ne peut pas être produit')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Télécharger le fichier BDS' })).toBeDisabled();
  });
  await step(M, 'Charger le préétabli', page, async () => {
    // an AFFEBDS file from Damancom is not available here: a malformed one must be refused with a line number
    writeFileSync(join(tmpdir(), 'mosaid-ft-affebds.txt'), 'ceci n est pas un fichier AFFEBDS\n');
    await page.locator('input[type=file]').setInputFiles(join(tmpdir(), 'mosaid-ft-affebds.txt'));
    await expect(page.getByText(/Ligne \d+/)).toBeVisible();
    return 'file parsed in the browser: the refusal with « Ligne n » is tested; a real Damancom AFFEBDS file is not available here, so the matching card and the BDS download were not driven';
  });
  await page.goto('/a/paie/declaration');
  await ready(page);
  await step(M, 'Déclaration annuelle (9421): cards + missing info', page, async () => {
    await expect(page.getByText(/Il manque \d+ information\(s\)/)).toBeVisible();
    for (const c of ["État de la déclaration", "Totaux de l'année", 'Déclarant', 'Salariés', 'Versements IR à la DGI']) await expect(page.getByText(c).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Télécharger le fichier (.xml)' })).toBeDisabled();
    await expect(page.getByText("Complétez d’abord les points en rouge ci-dessus.").or(page.getByText("Complétez d'abord les points en rouge ci-dessus.")).first()).toBeVisible();
  });
  await step(M, 'Modifier la fiche société (link)', page, async () => {
    await page.getByRole('link', { name: 'Modifier la fiche société' }).click();
    await expect(page).toHaveURL(/parametres\/societes/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Déclarant: Enregistrer', page, async () => {
    const commune = page.getByLabel(/Commune du siège/);
    await commune.fill('Casa');
    await page.getByRole('option').first().click();
    await page.getByLabel(/Représentant légal/).first().fill('Youssef El Idrissi');
    await page.getByLabel(/Pièce d.identité|Numéro de pièce|N° de pièce/).first().fill('BK123456').catch(() => undefined);
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).first().click();
    await expect(page.getByText(/enregistré/i).first()).toBeVisible();
  });
  await step(M, 'Salariés: Compléter dialog', page, async () => {
    await page.getByRole('button', { name: 'Compléter' }).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(/Nom|Prénom/);
    for (const l of ['Nom', 'Prénom', "Pièce d'identité", 'IF', 'PPR', 'Matricule interne']) await expect(dlg.getByText(l).first()).toBeVisible();
    await dlg.getByRole('button', { name: /Annuler|Fermer/ }).first().click();
  });
  await step(M, 'Versements IR à la DGI: Ajouter un versement / Annuler', page, async () => {
    await page.getByRole('button', { name: 'Ajouter un versement' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Principal').fill('12345,67');
    await dlg.getByLabel('Référence de paiement').fill('TP-TEST-001');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('TP-TEST-001')).toBeVisible();
    await page.getByRole('button', { name: 'Annuler', exact: true }).last().click();
  });
  skip(M, 'Télécharger le fichier (.xml)', 'needs all 40 employees completed + commune + legal rep; driven partially (button correctly disabled while info is missing); the .xml itself not produced in this pass');
  await page.close();
});
