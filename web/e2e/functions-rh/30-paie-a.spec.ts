// Paie part A: Paramètres paie, Reprise des cumuls, month list, run wizard up to the check (legal rates first unverified).
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { asRole, op } from './helpers';
import { step } from './rec';

const M = 'employes-paie';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
test.describe.configure({ mode: 'serial' });

test('Paramètres paie', async ({ browser }) => {
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/paie/reglages');
  await ready(page);
  await step(M, 'Contrat CIMR', page, async () => {
    await expect(page.getByText("Pas de contrat CIMR : aucune cotisation CIMR n'est calculée.")).toBeVisible();
    await page.locator('select').first().selectOption({ label: 'Janvier' });
    await page.getByLabel('Part salariale (%)').fill('6');
    await page.getByLabel('Part patronale (%)').fill('7,8');
    await page.getByRole('button', { name: 'Enregistrer le contrat' }).click();
    await expect(page.getByText('Contrat CIMR enregistré. Recalculez les paies ouvertes.')).toBeVisible();
    const rows = (await op(page, 'payroll.settings_list', {})).body.data as { employeeBp?: number }[];
    expect(rows.length).toBeGreaterThan(0);
    await page.reload();
    await ready(page);
    await expect(page.getByLabel('Part salariale (%)')).toHaveValue(/6/);
  });
  await step(M, 'Virements SIMT', page, async () => {
    await page.getByLabel(/Code émetteur SIMT/).fill('BK0123');
    await page.getByRole('button', { name: 'Enregistrer le code' }).click();
    await expect(page.getByText(/enregistré/i).first()).toBeVisible();
    await page.reload();
    await ready(page);
    await expect(page.getByLabel(/Code émetteur SIMT/)).toHaveValue('BK0123');
  });
  await step(M, 'Rubriques de paie', page, async () => {
    await page.locator('#pa-rubrics').scrollIntoViewIfNeeded({ timeout: 20000 }).catch(() => undefined);
    const dump = (await page.locator('main').innerText().catch(() => '')).slice(-300).replace(/\n+/g, ' | ');
    await expect(page.locator('main'), `page ends with: ${dump}`).toContainText('Salaire de base', { timeout: 20000 });
    await expect(page.locator('main')).toContainText('Heures supplémentaires de jour');
    await expect(page.getByText('Lecture seule')).toBeVisible();
    // read-only: no input inside the rubrics card
    expect(await page.locator('section:has-text("Rubriques de paie") input').count()).toBe(0);
  });
  await page.close();
});

test('Reprise des cumuls', async ({ browser }) => {
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/paie/reprise');
  await ready(page);
  await step(M, 'Reprise: banner + cards', page, async () => {
    await expect(page.getByText(/à saisir avant la première paie/)).toBeVisible();
    await expect(page.getByText('À saisir').first()).toBeVisible();
    await page.getByRole('button', { name: 'Année précédente' }).click();
    await ready(page);
    await page.getByRole('button', { name: 'Année suivante' }).click();
    await ready(page);
  });
  await step(M, 'Télécharger le modèle / Fichier CSV rempli / Enregistrer N reprise(s)', page, async () => {
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger le modèle' }).click();
    const d = await dl;
    const csv = readFileSync((await d.path())!, 'utf8');
    expect(csv).toContain(';');
    const lines = csv.trim().split(/\r?\n/);
    expect(lines.length).toBeGreaterThan(5);
    // fill two rows: header then people; put the 12th column numbers
    const rowOf = (cin: string, nom: string) => [cin, nom, '11', '55000,00', '55000,00', '13750,00', '37543,00', '2000,00', '286', '', '', '', '', '', '2464,00', '1243,00', '', ''].join(';');
    const cin = (i: number) => lines[i]!.split(';')[0]!;
    writeFileSync(join(tmpdir(), 'mosaid-ft-reprise.csv'), [lines[0], rowOf(cin(1), 'A'), rowOf(cin(2), 'B'), rowOf('ZZ000000', 'Inconnu')].join('\n'));
    await page.locator('input[type=file]').setInputFiles(join(tmpdir(), 'mosaid-ft-reprise.csv'));
    writeFileSync(join(tmpdir(), 'mosaid-ft-template.csv'), csv);
    await expect(page.getByText(/2 ligne\(s\) prêtes sur 3/)).toBeVisible();
    await expect(page.getByText(/CIN ou numéro CNSS inconnu/)).toBeVisible();
    await page.getByRole('button', { name: /Enregistrer \d+ reprise/ }).click();
    await expect(page.getByText(/reprise\(s\) enregistrée\(s\)/)).toBeVisible();
  });
  await step(M, 'Saisir les cumuls / Corriger', page, async () => {
    await page.getByRole('button', { name: 'Saisir les cumuls' }).first().click();
    const dlg = page.locator('form').filter({ hasText: 'Mois payés' }).first();
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Mois payés').fill('11');
    await dlg.getByLabel(/^Brut/).first().fill('55000');
    await dlg.getByLabel('Brut imposable').fill('55000');
    await dlg.getByLabel('CNSS salarié').fill('2464');
    await dlg.getByLabel('AMO salarié').fill('1243');
    await dlg.getByLabel('Frais professionnels').fill('13750');
    await dlg.getByLabel('Net imposable').fill('37543');
    await dlg.getByLabel('IR retenu').fill('3000');
    await dlg.getByLabel(/Jours déclarés/).fill('286');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Saisi').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Corriger' }).first()).toBeVisible();
  });
  await step(M, 'Aucune paie avant Mosaid', page, async () => {
    await page.getByRole('button', { name: 'Aucune paie avant Mosaid', exact: true }).nth(0).click();
    await expect(page.getByText('Aucune paie avant Mosaid', { exact: true }).first()).toBeVisible();
  });
  await step(M, 'Aucune paie avant Mosaid pour toutes les personnes listées', page, async () => {
    const box = page.getByRole('checkbox', { name: /Je confirme/ });
    const btn = page.getByRole('button', { name: /Aucune paie avant Mosaid pour toutes/ });
    await expect(btn).toBeDisabled();
    await box.check();
    await expect(btn).toBeEnabled();
    await btn.click();
    await expect(page.getByText(/à saisir avant la première paie/)).toHaveCount(0);
    const left = (await op(page, 'payroll.opening_ytd_list', { year: 2026 })).body.data as { state?: string }[];
    expect(left.filter((l) => l.state === 'missing').length).toBe(0);
  });
  await page.close();
});
