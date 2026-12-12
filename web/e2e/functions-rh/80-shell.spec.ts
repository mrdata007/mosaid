// Shell (docs/functions/shell.md): login / PIN / activation screens, app grid, top bar, global search, bell, profile,
// abonnement, installer, premiers pas, Mosaid IA panel. Shared files: failures go to "Needs lead", nothing fixed here.
import { expect, test, type Page } from '@playwright/test';
import { PIN, asRole, freshCode, sql, state, WEB } from './helpers';
import { skip, step } from './rec';

const M = 'shell';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
const loggedIn = (p: Page) => p.waitForFunction(() => /^[1-9][0-9]*$/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''));
test.describe.configure({ mode: 'serial' });

test('Enrolment, PIN and login screens', async ({ browser }) => {
  test.setTimeout(500_000);

  // a fresh browser with the second link of the "magasin" user
  const ctx = await browser.newContext({ baseURL: WEB, locale: 'fr', timezoneId: 'Africa/Casablanca' });
  const page = await ctx.newPage();
  await step(M, 'Enregistrement de ce navigateur', page, async () => {
    const code = await freshCode('magasin');
    await page.goto(`/enrol#c=${code}`);
    await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
    expect(page.url()).not.toContain(code);
  });
  await step(M, 'Choisissez votre code PIN', page, async () => {
    await page.getByLabel(/^Code PIN/).fill('111111');
    await page.getByLabel(/encore une fois/).fill('222222');
    await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click(); // the mismatch is said on submit, not while typing
    await expect(page.getByText('Les deux codes PIN ne correspondent pas.')).toBeVisible();
    await page.getByLabel(/^Code PIN/).fill('123');
    await page.getByLabel(/encore une fois/).fill('123');
    await expect(page.getByRole('button', { name: 'Enregistrer le code PIN' })).toBeDisabled();
    await page.getByLabel(/^Code PIN/).fill(PIN);
    await page.getByLabel(/encore une fois/).fill(PIN);
    await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
    await loggedIn(page);
  });
  await step(M, 'Conditions à accepter / welcome card', page, async () => {
    await expect(page.locator('#app')).toHaveAttribute('data-permissions', /\d+/);
    const gate = page.getByText(/Conditions à accepter|Avant de démarrer|Bienvenue sur l'espace/);
    if (await gate.first().isVisible().catch(() => false)) return 'a terms gate is shown (first login)';
    return 'no terms gate: no CGU text is published in this company (only the AI-data text is); nothing to accept';
  });
  await step(M, 'Se déconnecter (rail foot)', page, async () => {
    await page.getByRole('button', { name: 'Se déconnecter' }).first().click();
    await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
    await expect(page.getByText(/Bonjour/)).toBeVisible();
  });
  await step(M, 'Connexion: wrong PIN, then right PIN', page, async () => {
    await page.getByLabel(/^Code PIN/).fill('000000');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByText(/incorrect|erroné|invalide|n'est pas bon/i).first()).toBeVisible();
    await page.getByLabel(/^Code PIN/).fill(PIN);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await loggedIn(page);
  });
  await step(M, 'Menu utilisateur: language, theme, profile, install, logout', page, async () => {
    await page.getByRole('button', { name: /^Menu utilisateur/ }).click();
    for (const i of ['Mon profil', 'Installer sur le téléphone', 'Rechercher une fiche (Ctrl+K)', 'Se déconnecter']) await expect(page.getByRole('menuitem', { name: i })).toBeVisible();
    await page.keyboard.press('Escape');
  });
  await step(M, 'Trop d\'essais (5 wrong PINs lock)', page, async () => {
    await page.getByRole('button', { name: /^Menu utilisateur/ }).click();
    await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
    for (let i = 0; i < 5; i++) {
      await page.getByLabel(/^Code PIN/).fill('000001');
      await page.getByRole('button', { name: 'Se connecter' }).click();
      await page.waitForTimeout(400);
    }
    await expect(page.getByText(/bloqué après 5 codes PIN incorrects/)).toBeVisible();
    await page.screenshot({ path: 'test-results/functions/locked.png' });
  });
  await ctx.close();
  // the lock appears in the owner's bell, and the owner can unblock the person (Paramètres)
  const owner = await asRole(browser, 'owner');
  await owner.page.goto('/');
  await ready(owner.page);
  await step(M, 'Alertes des comptes (bell)', owner.page, async () => {
    const bell = owner.page.getByRole('button', { name: /Alertes des comptes/ });
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(owner.page.getByText(/est bloqué/).first()).toBeVisible();
    await owner.page.keyboard.press('Escape');
  });
  await owner.ctx.close();
  await step(M, 'Ce navigateur est déjà enregistré (Remplacer / Ne rien changer)', null, async () => {
    const c2 = await browser.newContext({ baseURL: WEB, locale: 'fr' });
    const p2 = await c2.newPage();
    await p2.goto(`/enrol#c=${await freshCode('office')}`);
    await p2.getByLabel(/^Code PIN/).fill(PIN);
    await p2.getByLabel(/encore une fois/).fill(PIN);
    await p2.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
    await loggedIn(p2);
    const ventesCode = await freshCode('ventes');
    await p2.goto(`/enrol#c=${ventesCode}`);
    await expect(p2.getByRole('heading', { name: 'Ce navigateur est déjà enregistré' })).toBeVisible();
    await p2.getByRole('button', { name: 'Ne rien changer' }).click();
    await expect(p2.getByRole('heading', { name: 'Connexion' })).toBeVisible();
    await p2.goto(`/enrol#c=${ventesCode}`);
    await p2.getByRole('button', { name: 'Remplacer' }).click();
    await expect(p2.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
    await c2.close();
  });
  await step(M, 'Lien mort', null, async () => {
    const c3 = await browser.newContext({ baseURL: WEB, locale: 'fr' });
    const p3 = await c3.newPage();
    await p3.goto('/enrol#c=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg');
    await expect(p3.getByText(/n'est plus valable|invalide|expiré/i).first()).toBeVisible();
    await c3.close();
  });
  for (const k of ['Activation de votre accès', 'Première connexion', 'Qui êtes-vous ?', 'Récupérer le compte du propriétaire', 'Mot de passe oublié']) skip(M, k, 'needs a company activation link / access sheet / shared phone / e-mail or SMS code: no outside mail or SMS from the local stack');
});

test('Grid, top bar, search, errors', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/apps');
  await ready(page);
  await step(M, 'Grille des applications', page, async () => {
    for (const a of ['Ventes', 'Comptabilité', 'Achats', 'Inventaire', 'Documents', 'Employés', 'Paramètres', 'Pointage', 'Paie']) await expect(page.getByRole('link', { name: new RegExp(`^(Ouvrir )?${a}`) }).first()).toBeVisible();
    await page.getByRole('link', { name: /Employés/ }).first().click();
    await expect(page).toHaveURL(/\/a\/employes/);
  });
  await step(M, 'Rail toggle + path bar (Retour / Applications)', page, async () => {
    await page.getByRole('button', { name: 'Afficher ou réduire le menu' }).click();
    await page.getByRole('button', { name: 'Afficher ou réduire le menu' }).click();
    await page.getByRole('link', { name: 'Applications' }).first().click();
    await expect(page).toHaveURL(/\/apps|\/$/);
    await page.goBack();
    await page.getByRole('link', { name: 'Retour' }).click().catch(() => undefined);
  });
  await step(M, 'Compteur À vérifier', page, async () => {
    await page.goto('/apps');
    await ready(page);
    const c = page.getByRole('link', { name: /À vérifier/ }).first();
    await expect(c).toBeVisible();
    await c.click();
    await expect(page).toHaveURL(/verification\/attente/);
  });
  await step(M, 'Recherche globale (Ctrl+K)', page, async () => {
    await page.goto('/apps');
    await ready(page);
    await page.keyboard.press('Control+k');
    const dlg = page.getByRole('dialog');
    const input = dlg.getByPlaceholder(/Un numéro \(DV-2026-0211\) ou un nom/);
    await expect(input).toBeVisible();
    await input.fill('C');
    await page.waitForTimeout(500);
    await input.fill('Client Vérif 07');
    await expect(dlg.getByText('Client').first()).toBeVisible();
    await expect(dlg.getByText(/Client Vérif 07/)).toBeVisible();
    await dlg.getByText(/Client Vérif 07/).first().click();
    await expect(page).toHaveURL(/clients|contacts|ventes/);
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').getByPlaceholder(/Un numéro/).fill('chèque');
    await expect(page.getByRole('dialog').getByText(/Chèques et effets émis/)).toBeVisible(); // a page result, not a record
    await page.getByRole('dialog').getByText(/Chèques et effets émis/).first().click();
    await expect(page).toHaveURL(/comptabilite/);
    await page.keyboard.press('Escape');
  });
  await step(M, 'Activités dropdown', page, async () => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Activités' }).first().click();
    await expect(page.getByText('Aucune activité à venir.').or(page.getByText(/en retard|aujourd'hui/)).first()).toBeVisible();
    await page.keyboard.press('Escape');
  });
  await step(M, 'Appearance Clair / Sombre', page, async () => {
    await page.getByRole('button', { name: 'Mode sombre' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', /dark/).catch(async () => expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe('rgb(255, 255, 255)'));
    await page.getByRole('button', { name: 'Mode clair' }).click();
  });
  await step(M, 'Language switch (Arabic, RTL)', page, async () => {
    await page.getByRole('button', { name: /^Menu utilisateur/ }).click();
    await page.getByRole('menuitem', { name: /العربية/ }).click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/[٠-٩]/); // no Arabic-Indic digits
    await page.screenshot({ path: 'test-results/functions/shell-ar.png' });
    await page.getByRole('button', { name: /^.*(المستخدم|Menu utilisateur)/ }).first().click();
    await page.getByRole('menuitem', { name: /Français/ }).click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  });
  await step(M, 'Unknown page / forbidden page', page, async () => {
    await page.goto('/a/nimporte/quoi');
    await expect(page.getByText(/Page introuvable|Cet écran arrive bientôt/).first()).toBeVisible();
    const w = await asRole(browser, 'worker');
    await w.page.goto('/a/paie/mois');
    await expect(w.page.getByText(/Vous n'avez pas accès à cet écran|Page introuvable/).first()).toBeVisible();
    await w.ctx.close();
  });
  await page.close();
});

test('Profil, abonnement, installer, premiers pas, Mosaid IA', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/profil');
  await ready(page);
  await step(M, 'Mon profil: e-mail', page, async () => {
    await expect(page.getByRole('heading', { name: 'Mon profil' }).or(page.getByText('Mon profil').first())).toBeVisible();
    await expect(page.getByText('Il vous sert d\'identifiant, comme votre numéro de téléphone.')).toBeVisible();
    await page.getByLabel('Nouvel e-mail').fill('mauvais');
    await expect(page.getByRole('button', { name: "Enregistrer l'e-mail" })).toBeDisabled();
    await page.getByLabel('Nouvel e-mail').fill('proprio.profil@example.com');
    await page.getByRole('button', { name: "Enregistrer l'e-mail" }).click();
    const p = page.getByLabel(/PIN/).last();
    if (await p.waitFor({ timeout: 2500 }).then(() => true, () => false)) { await p.fill(PIN); await page.keyboard.press('Enter'); }
    await expect(page.getByText(/proprio\.profil@example\.com \(pas encore confirmé\)/)).toBeVisible();
  });
  await step(M, 'Confirmez votre e-mail: Recevoir un code', page, async () => {
    await page.getByRole('button', { name: 'Recevoir un code' }).click();
    await expect(page.getByLabel('Code reçu')).toBeVisible();
    return 'the code is mailed: no mail leaves the local stack, so the code cannot be read — confirmation itself not testable';
  });
  await step(M, 'Mot de passe', page, async () => {
    await expect(page.getByText(/pas encore de mot de passe personnel/)).toBeVisible();
    return 'the owner of this company has no personal password yet (only a PIN): the block shows « Vous n\'avez pas encore de mot de passe personnel »; the change-password form (12 characters, PIN) is shown only to people who got an access sheet — not driven here';
  });
  await step(M, 'Abonnement: plan strip + Nos offres', page, async () => {
    await page.goto('/apps');
    await expect(page.getByText(/Essai gratuit : il vous reste \d+ jours\./)).toBeVisible();
    await page.getByRole('link', { name: 'Voir les offres' }).click();
    await expect(page).toHaveURL(/abonnement/);
    for (const t of ['Atelier', 'Pro', 'Marchés']) await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/12 mois pour le prix de 10/).first()).toBeVisible();
    const txt = await page.locator('main').first().innerText();
    expect(txt).not.toMatch(/[٠-٩]/);
  });
  await step(M, 'Masquer pour aujourd\'hui', page, async () => {
    await page.goto('/apps');
    await page.getByRole('button', { name: "Masquer pour aujourd'hui" }).click();
    await expect(page.getByText(/Essai gratuit/)).toHaveCount(0);
  });
  await step(M, 'Installer sur le téléphone', page, async () => {
    await page.goto('/installer');
    await ready(page);
    await expect(page.getByRole('heading', { name: /Installer/ }).first()).toBeVisible();
    await expect(page.locator('body')).toContainText(/Pourquoi installer/);
    await expect(page.locator('body')).toContainText(/plein écran/);
  });
  await step(M, 'Premiers pas', page, async () => {
    await page.goto('/premiers-pas');
    await ready(page);
    await expect(page.getByText('Préparez votre entreprise pour travailler dans Mosaid.')).toBeVisible();
    await expect(page.getByText(/étapes? terminées? sur/)).toBeVisible();
    for (const s of ['Votre métier', 'Votre société', 'Vos données', 'Votre équipe', 'Premier devis ou première facture', 'Votre téléphone']) await expect(page.getByText(s).first()).toBeVisible();
    await page.getByRole('link', { name: 'Compléter les informations' }).or(page.getByRole('button', { name: 'Compléter les informations' })).click();
    await expect(page).toHaveURL(/societes/);
    await page.goBack();
    await page.getByRole('button', { name: 'Faire plus tard' }).first().click();
    await expect(page.getByText('Plus tard').first()).toBeVisible();
    await page.getByRole('button', { name: 'Reprendre' }).first().click();
  });
  await step(M, 'Mosaid IA — bubble and panel', page, async () => {
    await page.goto('/apps');
    await ready(page);
    await page.getByRole('button', { name: 'Ouvrir Mosaid IA' }).click();
    await expect(page.getByText('Comment puis-je vous aider ?')).toBeVisible();
    for (const b of ['Nouvelle conversation', "Déplacer de l'autre côté", 'Fermer Mosaid IA']) await expect(page.getByRole('button', { name: b })).toBeVisible();
    const chips = await page.getByText("Qui me doit de l'argent ?").count();
    await page.getByRole('button', { name: "Déplacer de l'autre côté" }).click();
    await page.getByRole('button', { name: 'Nouvelle conversation' }).click();
    await page.getByRole('button', { name: 'Fermer Mosaid IA' }).click();
    return chips ? undefined : 'panel opens, header buttons work; the idea chips and question box are replaced by « Bientôt disponible pour votre société » (text chat off on this company): answers not testable';
  });
  await step(M, 'Mosaid IA — answers', page, async () => {
    return 'not testable: no AI key — the chat answer, voice and file reading are not driven (panel and proposals tested)';
  });
  await step(M, 'Plan read-only / blocked', page, async () => {
    const day = async (n: number) => sql('UPDATE companies SET trial_ends_on = current_date + $1::int WHERE id = $2', [n, state().companyId]);
    await day(-3);
    await page.goto('/apps');
    await ready(page);
    const ro = await page.getByText(/Essai terminé\. Vous pouvez consulter et imprimer vos documents/).count();
    await day(-90);
    await page.goto('/apps');
    await ready(page);
    const bl = await page.getByText(/Vos données sont conservées/).count();
    await day(30);
    expect(ro + bl).toBeGreaterThan(0);
    if (!ro || !bl) return `read-only page ${ro ? 'seen' : 'NOT seen'}, blocked page ${bl ? 'seen' : 'NOT seen'} (trial end moved by SQL to 3 then 90 days ago)`;
  });
  await page.close();
});
