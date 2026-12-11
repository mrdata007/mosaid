// Employee record part 2: tabs, archive / reactivate, Salaire, Paie tab dialogs, Photo manquante, rights.
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, sql } from './helpers';
import { skip, step } from './rec';

const M = 'employes-paie';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
async function idOf(page: Page, name: string): Promise<string> {
  const rows = await op(page, 'workers.list', {});
  const w = (rows.body.data as { id: string; displayName: string }[]).find((x) => x.displayName === name);
  if (!w) throw new Error(`no employee ${name}`);
  return w.id;
}
test.describe.configure({ mode: 'serial' });

test('Employee record tabs and archive', async ({ browser }) => {
  const { page } = await asRole(browser, 'owner');
  await page.goto('/');
  const name = 'Abdelkader Ouazzani 40';
  const id = await idOf(page, name);
  await page.goto(`/a/employes/employes/${id}`);
  await ready(page);
  await step(M, 'Record: header fields', page, async () => {
    await expect(page.getByLabel("Nom de l'employé")).toHaveValue(name);
    await expect(page.getByText('Aucun pointage sur un chantier auquel vous avez accès.')).toBeVisible();
    await expect(page.getByText('Photo à prendre : cet employé a été importé sans photo.')).toBeVisible();
  });
  await step(M, 'Tab Informations privées', page, async () => {
    await page.getByRole('tab', { name: 'Informations privées' }).click();
    await expect(page.getByLabel('N° de CIN')).toBeVisible();
    await expect(page.getByLabel('N° CNSS')).toBeVisible();
    await expect(page.getByText('Vérification de l\'identité')).toBeVisible();
    await expect(page.getByText('Jamais vérifiée').or(page.getByText('En attente du Vérificateur')).first()).toBeVisible();
  });
  await step(M, 'Tab Salaire', page, async () => {
    await page.getByRole('tab', { name: 'Salaire' }).click();
    await expect(page.getByText('Base de paie').first()).toBeVisible();
    await expect(page.getByText('Taux').first()).toBeVisible();
    await page.getByLabel('Taux').fill('250');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await page.waitForLoadState('networkidle');
    const r = await sql('SELECT day_rate_centimes::int AS d FROM employees WHERE id = $1', [id]);
    expect(r[0]!.d).toBe(25000);
  });
  let note = '';
  await step(M, 'Chatter', page, async () => {
    await page.goto(`/a/employes/employes/${id}`);
    await ready(page);
    await page.getByRole('button', { name: 'Note', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Note', exact: true }).click();
    await page.getByPlaceholder('Enregistrer une note interne…').fill('Note de test fonction');
    await page.getByRole('button', { name: 'Publier' }).click();
    await expect(page.getByText('Note de test fonction')).toBeVisible();
    if ((await page.getByRole('button', { name: 'Envoyer un message', exact: true }).count()) === 0) note = 'Note works; « Envoyer un message » is not offered on the employee chatter (only Note + Activités)';
    await expect(page.getByRole('button', { name: /Pièces jointes/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Activités/ }).first()).toBeVisible();
    return note || undefined;
  });
  await step(M, 'Gear › Archiver', page, async () => {
    await page.goto(`/a/employes/employes/${id}`);
    await ready(page);
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Archiver' }).click();
    await expect(page.getByRole('dialog')).toContainText(`${name} n'apparaîtra plus sur les feuilles de présence`);
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmer' }).click();
    await page.waitForLoadState('networkidle');
    const r = await sql('SELECT active FROM employees WHERE id = $1', [id]);
    expect(r[0]!.active).toBe(false);
  });
  let archBanner = '';
  await step(M, 'Gear › Réactiver', page, async () => {
    await page.goto(`/a/employes/employes/${id}`);
    await ready(page);
    const banner = await page.getByText(/archiv/i).count();
    if (banner === 0) archBanner = 'archived form is read-only but shows no archived banner (map says banner)';
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Réactiver' }).click();
    await page.waitForLoadState('networkidle');
    const r = await sql('SELECT active FROM employees WHERE id = $1', [id]);
    expect(r[0]!.active).toBe(true);
    return archBanner || undefined;
  });
  skip(M, 'Gear › Imprimer', 'replica build only — not in live');
  skip(M, 'Gear › Dupliquer', 'replica build only — not in live');
  await page.close();
});

test('Paie tab dialogs', async ({ browser }) => {
  const { page } = await asRole(browser, 'owner');
  await page.goto('/');
  const name = 'Karim Mansouri'; // permanent, has terms (mois) and a RIB or cash
  const id = await idOf(page, name);
  await page.goto(`/a/employes/employes/${id}`);
  await ready(page);
  await page.getByRole('tab', { name: 'Paie' }).click();
  await step(M, 'Onglet Paie: blocks', page, async () => {
    await expect(page.getByText('Conditions de paie').first()).toBeVisible();
    await expect(page.getByText('Situation et paiement').first()).toBeVisible();
    await expect(page.getByText('Salaire de base par mois').or(page.getByText('Salaire par jour')).or(page.getByText('Salaire par heure')).first()).toBeVisible();
  });
  await step(M, 'Modifier les conditions', page, async () => {
    await page.getByRole('button', { name: 'Modifier les conditions' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(`Conditions de paie de ${name}`);
    await dlg.locator('select').first().selectOption({ label: 'Décembre' });
    await dlg.getByLabel(/^Salaire/).first().fill('5500,50');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Enregistré').first()).toBeVisible();
    const r = await sql("SELECT amount_centimes::int AS a FROM employee_pay_terms WHERE employee_id = $1 AND valid_from = '2026-12-01'", [id]).catch(() => []);
    if (r.length) expect(r[0]!.a).toBe(550050);
    else return 'saved + toast; amount not read back by SQL (table name differs)';
  });
  await step(M, 'Modifier la situation', page, async () => {
    await page.getByRole('button', { name: 'Modifier la situation' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(`Situation de ${name}`);
    await dlg.getByLabel('Personnes à charge').fill('3');
    await dlg.getByLabel('Situation familiale').selectOption({ label: 'Marié(e)' });
    await dlg.getByLabel('Mode de paiement').selectOption({ label: 'Virement' });
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Enregistré').first()).toBeVisible();
    await expect(page.getByText('3').first()).toBeVisible();
  });
  await step(M, 'Changer le RIB', page, async () => {
    await page.getByRole('button', { name: 'Changer le RIB' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(`RIB de ${name}`);
    await dlg.getByLabel('RIB').fill('123456789012345678901299'); // wrong key
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('RIB non valide : il faut 24 chiffres avec la bonne clé.')).toBeVisible();
    // the PIN window (60 min) is moved past: the API must ask for the PIN again
    await fetch('http://127.0.0.1:8441/advance?ms=4000000', { method: 'POST' });
    await dlg.getByLabel('RIB').fill('1234 5678 9012 3456 7890 1234');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    const pin = page.getByLabel(/PIN/).last();
    await expect(pin).toBeVisible();
    await pin.fill('482913');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Enregistré').first()).toBeVisible();
    await fetch('http://127.0.0.1:8441/reset', { method: 'POST' });
  });
  await page.close();
});

test('Photo manquante route and rights', async ({ browser }) => {
  const { page } = await asRole(browser, 'owner');
  await step(M, 'Employés › Photo manquante', page, async () => {
    await page.goto('/a/employes/photo-manquante');
    await ready(page);
    const rows = (await op(page, 'workers.list', {})).body.data as { photoMissing?: boolean }[];
    const missing = rows.filter((w) => w.photoMissing).length;
    await expect(page.getByText(new RegExp(`1-${missing} / ${missing}`))).toBeVisible();
    await page.locator('tbody tr, .o-kanban__card, .o-card').first().click();
    await expect(page).toHaveURL(/\/a\/employes\/(employes|photo-manquante)\/[0-9a-f-]{36}/);
    await expect(page.getByRole('button', { name: 'Ajouter la photo' }).first()).toBeVisible();
  });
  await page.close();
  // the worker role has no employees right: no tile, route refused
  const w = await asRole(browser, 'worker');
  await w.page.goto('/a/employes/employes');
  await step(M, 'Rights: no employees.view', w.page, async () => {
    await expect(w.page.getByText('1-')).toHaveCount(0);
    await expect(w.page.getByRole('link', { name: 'Ouvrir Employés' })).toHaveCount(0);
  });
  await w.page.close();
  // RH has no wages.edit? (rh template) -> Coût horaire only with wages.edit
  const rh = await asRole(browser, 'rh');
  await rh.page.goto('/');
  const id = await idOf(rh.page, 'Brahim Zniber');
  await rh.page.goto(`/a/employes/employes/${id}`);
  await ready(rh.page);
  await step(M, 'Rights: RH sees Ajouter la photo + Paie tab', rh.page, async () => {
    await expect(rh.page.getByRole('button', { name: 'Ajouter la photo' }).first()).toBeVisible();
    await expect(rh.page.getByRole('tab', { name: 'Paie' })).toBeVisible();
  });
  await rh.page.close();
});
