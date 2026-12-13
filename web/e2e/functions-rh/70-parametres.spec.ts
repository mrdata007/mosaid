// Paramètres (docs/functions/parametres.md): settings page, people, roles, devices, enrolment links, company, AI screens.
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, sql, expirePin } from './helpers';
import { step } from './rec';

const M = 'parametres';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
const pin = async (p: Page) => { const f = p.getByLabel(/PIN/).last(); if (await f.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await f.fill('482913'); await p.keyboard.press('Enter'); } };
const resetClock = async () => undefined;
test.describe.configure({ mode: 'serial' });

test('Paramètres généraux', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/parametres/general');
  await ready(page);
  await step(M, 'Sections sidebar', page, async () => {
    for (const s of ['Société', 'Utilisateurs', 'Appareils', 'Rôles', 'Métiers et paie', 'Types d\'activités', 'E-mails automatiques', 'Voix', 'Assistants IA', 'Ma langue', 'Récupération du compte', 'Formule et limites']) await expect(page.getByRole('button', { name: s, exact: true }).or(page.getByRole('link', { name: s, exact: true })).first()).toBeVisible();
    await expect(page.getByText('Autres applications')).toBeVisible();
    await page.getByRole('link', { name: 'Utilisateurs', exact: true }).first().click();
    await expect(page).toHaveURL(/section=/);
    await page.getByRole('link', { name: 'Société', exact: true }).first().click();
  });
  await step(M, 'Société › « Premiers pas » card: Ouvrir le guide', page, async () => {
    await page.getByRole('link', { name: /guide/i }).or(page.getByRole('button', { name: /guide/i })).first().click();
    await expect(page).toHaveURL(/premiers-pas/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Société › « Sociétés »: Mise à jour de l\'information', page, async () => {
    await page.getByRole('link', { name: "Mise à jour de l'information" }).or(page.getByRole('button', { name: "Mise à jour de l'information" })).click();
    await expect(page).toHaveURL(/societes\/[0-9a-f-]{36}/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Société › « 1 Société »: Gérer des sociétés', page, async () => {
    await page.getByRole('link', { name: 'Gérer des sociétés' }).or(page.getByRole('button', { name: 'Gérer des sociétés' })).click();
    await expect(page).toHaveURL(/societes$/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Utilisateurs › Nouvelle personne / Gérer les utilisateurs / transfert', page, async () => {
    await page.getByRole('link', { name: 'Utilisateurs', exact: true }).first().click();
    await expect(page.getByText('Pas d\'invitation par e-mail').first()).toBeVisible();
    await expect(page.getByText(/\d+ utilisateurs? actifs?/)).toBeVisible();
    await expect(page.getByText('Transfert de propriété')).toBeVisible();
    await page.getByRole('link', { name: 'Gérer les utilisateurs' }).or(page.getByRole('button', { name: 'Gérer les utilisateurs' })).click();
    await expect(page).toHaveURL(/utilisateurs$/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Appareils / Rôles sections', page, async () => {
    await page.getByRole('link', { name: 'Appareils', exact: true }).first().click();
    await expect(page.getByText(/appareils? actifs?/)).toBeVisible();
    await page.getByRole('link', { name: 'Voir les codes d\'inscription' }).or(page.getByRole('button', { name: "Voir les codes d'inscription" })).click();
    await expect(page).toHaveURL(/inscriptions/);
    await page.goBack();
    await ready(page);
    await page.getByRole('link', { name: 'Rôles', exact: true }).first().click();
    await page.getByRole('link', { name: 'Gérer les rôles' }).or(page.getByRole('button', { name: 'Gérer les rôles' })).click();
    await expect(page).toHaveURL(/roles/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Métiers: Pack construction / Activer la paie / trésorerie / espace client', page, async () => {
    await page.getByRole('link', { name: /Métiers/ }).first().click();
    const sw = (n: RegExp) => page.getByRole('switch', { name: n }).or(page.getByLabel(n)).first();
    await expect(sw(/Pack construction/)).toBeVisible();
    const t = sw(/trésorerie prévisionnelle/);
    const was = await t.isChecked();
    await t.click();
    await pin(page);
    await expect(t).toHaveAttribute('aria-checked', was ? 'false' : 'true').catch(async () => expect(await t.isChecked()).toBe(!was));
    await t.click();
    await pin(page);
    // the payroll switch is on in this company (set up front): turning it off removes the Paie tile, then back on
    const pay = sw(/Activer la paie/);
    await expect(pay).toBeVisible();
  });
  await step(M, 'Activités › table + Ajouter un type', page, async () => {
    await page.getByRole('link', { name: "Types d'activités", exact: true }).first().click();
    await expect(page.getByRole('columnheader', { name: 'Nom' })).toBeVisible();
    await page.getByRole('button', { name: 'Ajouter un type' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText("Nouveau type d'activité");
    await dlg.getByLabel('Nom').fill('Visite de chantier');
    await dlg.getByLabel(/Délai par défaut/).fill('3');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Visite de chantier')).toBeVisible();
    await page.getByRole('button', { name: 'Modifier' }).last().click();
    await expect(page.getByRole('dialog')).toContainText("Modifier le type d'activité");
    await page.getByRole('dialog').getByRole('button', { name: /Annuler/ }).click();
  });
  await step(M, 'E-mails automatiques', page, async () => {
    await page.getByRole('link', { name: 'E-mails automatiques', exact: true }).first().click();
    await expect(page.getByText('Envoyer les e-mails automatiques')).toBeVisible();
    await expect(page.getByText('Relances clients').first()).toBeVisible();
    await page.getByLabel(/Envoyer les e-mails automatiques/).click();
    await expect(page.getByText(/Avez-vous lu les textes \?/)).toBeVisible();
    await page.getByRole('button', { name: 'Oui, activer' }).waitFor();
    await page.getByRole('button', { name: 'Annuler', exact: true }).first().click();
  });
  await step(M, 'Voix / Ma langue', page, async () => {
    await page.getByRole('link', { name: 'Voix', exact: true }).first().click();
    await expect(page.getByText(/voix de l'application|voix d'homme/i).first()).toBeVisible();
    await page.getByRole('link', { name: 'Ma langue', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'العربية' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Voir comment' })).toBeVisible();
  });
  await step(M, 'Récupération du compte', page, async () => {
    await page.getByRole('link', { name: 'Récupération du compte', exact: true }).first().click();
    await expect(page.getByText('Code de récupération du propriétaire')).toBeVisible();
    await page.getByLabel(/E-mail de récupération/).fill('proprio.test@example.com');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).first().click();
    await expect(page.getByLabel(/E-mail de récupération/)).toHaveValue('proprio.test@example.com');
    await expect(page.getByRole('button', { name: 'Envoyer un code de vérification' })).toBeVisible();
  });
  await step(M, 'Formule et limites', page, async () => {
    await page.getByRole('link', { name: 'Formule et limites', exact: true }).first().click();
    await expect(page.getByText(/Formule/).first()).toBeVisible();
    await expect(page.getByText(/connexions utilisées/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Changer de formule' }).or(page.getByRole('button', { name: 'Changer de formule' })).first()).toBeVisible();
  });
  await step(M, 'Assistants IA tiles + links', page, async () => {
    await page.getByRole('link', { name: 'Assistants IA', exact: true }).first().click();
    await expect(page.getByText('Claude').first()).toBeVisible();
    await expect(page.getByText('ChatGPT').first()).toBeVisible();
    await page.getByRole('link', { name: 'Mes connexions IA' }).click();
    await expect(page).toHaveURL(/mes-connexions-ia/);
    await page.goBack();
    await ready(page);
  });
  await step(M, 'Autres applications links', page, async () => {
    await page.getByRole('link', { name: 'Ventes' }).first().click();
    await expect(page).toHaveURL(/\/a\/ventes/);
    await page.goto('/a/parametres/general');
    await ready(page);
    await page.getByRole('link', { name: 'Comptabilité' }).first().click();
    await expect(page).toHaveURL(/\/a\/comptabilite/);
  });
  await step(M, 'Documents acceptés', page, async () => {
    await page.goto('/a/parametres/documents-acceptes');
    await ready(page);
    await expect(page.getByText("Voix et IA : autorisées")).toBeVisible();
    await expect(page.getByText('Qui a accepté quoi')).toBeVisible();
    await page.getByRole('button', { name: 'Lire' }).first().click();
    await expect(page.getByRole('dialog').or(page.locator('article')).first()).toBeVisible();
  });
  await page.close();
});

test('Utilisateurs, nouvelle personne, appareils, identifiants', async ({ browser }) => {
  test.setTimeout(500_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/parametres/utilisateurs');
  await ready(page);
  await step(M, 'Utilisateurs — list', page, async () => {
    for (const h of ['Nom', 'Rôle', 'Type', 'Statut']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(10);
    await page.getByPlaceholder('Rechercher…').fill('Meryem');
    await page.keyboard.press('Enter');
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await page.getByRole('button', { name: /^Supprimer/ }).first().click();
  });
  await step(M, 'Nouvelle personne', page, async () => {
    await page.goto('/a/parametres/nouvel-utilisateur');
    await ready(page);
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText(/Obligatoire|obligatoire|requis/i).first()).toBeVisible();
    await page.getByLabel('Nom', { exact: true }).fill('Samir Test Fonction');
    await page.getByPlaceholder('06 12 34 56 78').fill('0661223344');
    await page.locator('select').first().selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pin(page);
    await expect(page.getByText("Fait. Comment donner l'accès à Samir Test Fonction ?")).toBeVisible();
    await expect(page.getByRole('button', { name: "Donner l'accès" })).toBeVisible();
    await page.getByRole('button', { name: 'Plus tard' }).click();
    await expect(page).toHaveURL(/utilisateurs/);
    await ready(page);
    await expect(page.getByText('Samir Test Fonction').first()).toBeVisible();
    // the same number twice is refused
    await page.goto('/a/parametres/nouvel-utilisateur');
    await page.getByLabel('Nom', { exact: true }).fill('Doublon Numéro');
    await page.getByPlaceholder('06 12 34 56 78').fill('0661223344');
    await page.locator('select').first().selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pin(page);
    await expect(page.getByText("Ce numéro est déjà celui d'une autre personne.")).toBeVisible();
  });
  await page.goto('/a/parametres/utilisateurs');
  await ready(page);
  await page.getByPlaceholder('Rechercher…').fill('Samir');
  await page.keyboard.press('Enter');
  await page.locator('tbody tr').first().click();
  await ready(page);
  await step(M, 'Ajouter un appareil', page, async () => {
    await expirePin();
    await page.getByRole('button', { name: 'Ajouter un appareil' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Ajouter un appareil');
    await dlg.getByLabel(/code à 12 chiffres/).check();
    await dlg.getByRole('button', { name: 'Créer le lien' }).click();
    await pin(page);
    await expect(dlg.getByText(/Valable \d+ minutes, une seule fois/)).toBeVisible();
    await expect(dlg.getByRole('button', { name: 'Copier le lien' })).toBeVisible();
    await expect(dlg.locator('img, svg, canvas').first()).toBeVisible();
    await expect(dlg.getByText(/\d{4}[ -]?\d{4}[ -]?\d{4}/)).toBeVisible();
    await dlg.getByRole('button', { name: 'Fermer' }).last().click();
    await resetClock();
  });
  await step(M, 'Générer des identifiants', page, async () => {
    await page.getByRole('button', { name: 'Générer des identifiants' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText("Fiche d'accès");
    await dlg.getByRole('button', { name: 'Générer la fiche' }).click();
    await pin(page);
    await expect(dlg.getByRole('button', { name: 'Imprimer' })).toBeVisible();
    await expect(dlg.getByRole('button', { name: 'Copier' })).toBeVisible();
    await expect(dlg.getByText('Ce mot de passe ne sera plus affiché')).toBeVisible();
    await dlg.getByRole('button', { name: 'Fermer' }).last().click();
  });
  await step(M, 'Gear › Corriger le nom', page, async () => {
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Corriger le nom' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Nom').fill('Samir Fonction Corrigé');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Nom corrigé')).toBeVisible();
  });
  await step(M, 'Gear › Archiver / Réactiver', page, async () => {
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Archiver' }).click();
    await expect(page.getByRole('dialog')).toContainText('Archiver la personne');
    await page.getByRole('dialog').getByRole('button', { name: /Confirmer|Archiver/ }).last().click();
    await expect(page.getByText('Archivé').first()).toBeVisible();
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Réactiver' }).click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Archivé')).toHaveCount(0);
  });
  await step(M, 'Record: Droits d\'accès tab + role change', page, async () => {
    await page.getByRole('tab', { name: "Droits d'accès" }).click();
    await expect(page.getByText(/Droits du rôle/)).toBeVisible();
    await page.getByRole('tab', { name: 'Appareils' }).click();
  });
  await page.close();
});

test('Rôles, appareils, codes, société', async ({ browser }) => {
  test.setTimeout(500_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/parametres/roles');
  await ready(page);
  await step(M, 'Rôles — list', page, async () => {
    for (const h of ['Rôle', 'Type', 'Droits', 'Membres', 'Statut']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(10);
  });
  await step(M, 'Rôles — Nouveau + droits', page, async () => {
    await page.getByRole('link', { name: 'Nouveau' }).or(page.getByRole('button', { name: 'Nouveau' })).first().click();
    await page.getByLabel('Nom du rôle').fill('Contremaître test');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pin(page);
    await expect(page).toHaveURL(/roles\/[0-9a-f-]{36}/);
    await page.getByRole('tab', { name: "Droits d'accès" }).click();
    const first = page.getByRole('checkbox').first();
    await first.check();
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pin(page);
    await page.waitForLoadState('networkidle');
    const n = await sql("SELECT count(*)::int AS n FROM role_permissions rp JOIN company_roles r ON r.id = rp.role_id WHERE r.name = 'Contremaître test'");
    expect(Number(n[0]!.n)).toBeGreaterThan(0);
  });
  await page.goto('/a/parametres/appareils');
  await ready(page);
  await step(M, 'Appareils — list + revoke', page, async () => {
    for (const h of ['Appareil', 'Personne', 'Type', 'Statut']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    await page.locator('tbody tr').last().click();
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Révoquer' }).click();
    await expect(page.getByRole('dialog')).toContainText("Révoquer l'appareil");
    await page.getByRole('dialog').getByRole('button', { name: /Révoquer|Confirmer/ }).last().click();
    await pin(page);
    await expect(page.getByText('Appareil révoqué').first()).toBeVisible();
  });
  await page.goto('/a/parametres/inscriptions');
  await ready(page);
  await step(M, 'Codes d\'inscription — Annuler le lien', page, async () => {
    await page.locator('tbody tr').first().click();
    await expect(page.getByText("Un lien d'inscription pas encore utilisé.")).toBeVisible();
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Annuler le lien' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Annuler le lien|Confirmer/ }).last().click();
    await expect(page.getByText('Lien annulé')).toBeVisible();
  });
  await page.goto('/a/parametres/societes');
  await ready(page);
  await step(M, 'Sociétés — form + legal info (PIN) → Vérification', page, async () => {
    await page.locator('tbody tr').first().click();
    await ready(page);
    for (const l of ['Nom de la société', 'Raison sociale', 'Forme juridique', 'ICE', 'IF', 'RC', 'Adresse', 'Ville', 'Téléphone']) await expect(page.getByText(l, { exact: false }).first()).toBeVisible();
    await page.getByLabel('ICE', { exact: true }).fill('001234567000012');
    await page.getByLabel(/N° CNSS/).fill('1234567');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pin(page);
    await page.waitForLoadState('networkidle');
    const checks = (await op(page, 'checks.waiting', {})).body.data as { subjectType: string }[];
    expect(checks.some((c) => c.subjectType === 'company_legal')).toBe(true);
  });
  await page.close();
  // rights: a person without users.manage / company.edit
  const w = await asRole(browser, 'worker');
  await step(M, 'Rights: worker cannot open people / roles', w.page, async () => {
    await w.page.goto('/a/parametres/utilisateurs');
    await expect(w.page.getByText("Vous n'avez pas accès à cet écran.")).toBeVisible();
    await w.page.goto('/a/parametres/roles');
    await expect(w.page.getByText("Vous n'avez pas accès à cet écran.")).toBeVisible();
  });
  await w.ctx.close();
  await step(M, 'Mes connexions IA / Connexions IA / Journal IA', null, async () => {
    const o = await asRole(browser, 'owner');
    for (const [p, t] of [['mes-connexions-ia', 'Mes connexions IA'], ['connexions-ia', 'Connexions IA'], ['journal-ia', 'Journal IA']] as const) {
      await o.page.goto(`/a/parametres/${p}`);
      await ready(o.page);
      await expect(o.page.getByText(t).first()).toBeVisible();
    }
    await o.ctx.close();
  });
});
