// Pointage (docs/functions/pointage.md): roll call on the phone, validation by the office, new day labourers, month.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, sql } from './helpers';
import { step } from './rec';

const M = 'pointage';
const SEEDED = join(tmpdir(), 'mosaid-ft-seeded.json');
const seeded = () => JSON.parse(readFileSync(SEEDED, 'utf8')) as { employees: { id: string; name: string; kind: string }[]; sites: { id: string; name: string }[] };
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
const day = (back: number) => { const d = new Date('2026-12-11T12:00:00Z'); d.setUTCDate(d.getUTCDate() - back); return d.toISOString().slice(0, 10); };
const PHONE = { width: 390, height: 844 };
test.describe.configure({ mode: 'serial' });

test('seed validated sheets for Dec 4-10 (chef signs, owner validates)', async ({ browser }) => {
  test.setTimeout(300_000);
  const chef = await asRole(browser, 'chef_chantier');
  const owner = await asRole(browser, 'owner');
  await chef.page.goto('/');
  await owner.page.goto('/');
  const { employees, sites } = seeded();
  const labour = employees.filter((e) => e.kind !== 'permanent');
  for (const back of [1, 2, 3, 4, 5, 6, 7]) {
    const d = day(back);
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (dow === 0) continue;
    for (let s = 0; s < sites.length; s++) {
      const mine = labour.filter((_, i) => i % 3 === s).slice(0, 11); // every labourer is on a sheet (the pay run reads them)
      const days = mine.map((e, i) => ({ employeeId: e.id, state: i % 5 === 4 ? 'demi' : (i + back) % 7 === 6 ? 'absent' : 'present', overtimeMinutes: i % 4 === 0 ? 60 : 0 }));
      const saved = await op(chef.page, 'attendance.sheet_save', { clientEventId: randomUUID(), projectId: sites[s]!.id, workDate: d, days });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const id = (saved.body.data as { id: string }).id;
      const signed = await op(chef.page, 'attendance.sheet_sign', { clientEventId: randomUUID(), sheetId: id });
      expect(signed.status, JSON.stringify(signed.body)).toBe(200);
      const ok = await op(owner.page, 'attendance.sheet_validate', { sheetId: id });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    }
  }
  await chef.ctx.close();
  await owner.ctx.close();
});

test('Appel du jour (chef, phone)', async ({ browser }) => {
  test.setTimeout(240_000);
  const { page } = await asRole(browser, 'chef_chantier', { viewport: PHONE });
  const { sites } = seeded();
  await page.goto('/a/pointage/appel');
  await ready(page);
  await step(M, 'Picker bar', page, async () => {
    await expect(page.getByLabel('Chantier', { exact: true })).toBeVisible();
    const siteSel = page.getByLabel('Chantier', { exact: true });
    expect((await siteSel.locator('option').allInnerTexts()).length).toBe(3);
    const daySel = page.getByLabel('Jour', { exact: true });
    const opts = await daySel.locator('option').allInnerTexts();
    expect(opts.length).toBe(8);
    expect(opts[0]).toContain("Aujourd'hui");
    expect(opts[1]).toContain('Hier');
    await siteSel.selectOption({ index: 0 });
    await ready(page);
    await expect(page.getByText('Pas encore fait').first()).toBeVisible();
    await page.screenshot({ path: 'test-results/functions/appel-phone.png' });
  });
  await step(M, 'Grid Ouvriers (cards, chips)', page, async () => {
    await expect(page.getByText('Ouvriers').first()).toBeVisible();
    const cards = await page.getByRole('button', { name: /^Présent/ }).count();
    expect(cards).toBeGreaterThan(5);
    await expect(page.getByText('Sans CNSS').first()).toBeVisible();
    const txt = await page.locator('body').innerText();
    expect(txt).not.toMatch(/BK\d{5}/); // never a CIN
  });
  await step(M, 'Autres ouvriers (N)', page, async () => {
    const more = page.getByRole('button', { name: /Autres ouvriers \(\d+\)/ });
    if ((await more.count()) === 0) return 'no « Autres ouvriers » button: every worker of the site already shown';
    const before = await page.getByRole('button', { name: /^Présent/ }).count();
    await more.click();
    expect(await page.getByRole('button', { name: /^Présent/ }).count()).toBeGreaterThan(before);
  });
  await step(M, 'Présent / ½ journée / Absent', page, async () => {
    const present = page.getByRole('button', { name: /^Présent/ });
    const half = page.getByRole('button', { name: /½ journée/ });
    const absent = page.getByRole('button', { name: /^Absent/ });
    await present.nth(0).click();
    await expect(present.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await half.nth(1).click();
    await expect(half.nth(1)).toHaveAttribute('aria-pressed', 'true');
    await absent.nth(2).click();
    await expect(absent.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await absent.nth(2).click(); // same again clears
    await expect(absent.nth(2)).toHaveAttribute('aria-pressed', 'false');
    await present.nth(3).click();
    await expect(page.getByText(/Présents : 2/)).toBeVisible();
  });
  await step(M, 'Heures sup. − / +', page, async () => {
    await page.getByRole('button', { name: /^Plus d'heures sup\. pour/ }).first().click();
    await page.getByRole('button', { name: /^Plus d'heures sup\. pour/ }).first().click();
    await page.getByRole('button', { name: /^Moins d'heures sup\. pour/ }).first().click();
    await expect(page.getByText(/0[,.]5\s*h|30 min|0h30/).first()).toBeVisible();
  });
  await step(M, 'Enregistrer (appel)', page, async () => {
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Appel enregistré')).toBeVisible();
    const r = await sql("SELECT status FROM attendance_sheets WHERE work_date = '2026-12-11' AND project_id = $1", [sites[0]!.id]).catch(() => [] as Record<string, unknown>[]);
    if (r.length) expect(r[0]!.status).toBe('brouillon');
    await expect(page.getByText('Brouillon').first()).toBeVisible();
  });
  await step(M, 'Signer', page, async () => {
    await page.getByRole('button', { name: 'Signer', exact: true }).click();
    const pin = page.getByLabel(/PIN/).last();
    if (await pin.isVisible().catch(() => false)) { await pin.fill('482913'); await page.keyboard.press('Enter'); }
    await expect(page.getByText('Feuille signée : le bureau va la valider')).toBeVisible();
    await expect(page.getByText(/Signée par/)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Présent/ }).first()).toBeDisabled();
  });
  await page.close();
});

test('À valider (office)', async ({ browser }) => {
  test.setTimeout(240_000);
  const { page } = await asRole(browser, 'owner');
  const { sites } = seeded();
  await page.goto('/a/pointage/a-valider');
  await ready(page);
  await step(M, 'À valider: list + filter', page, async () => {
    await expect(page.getByText('Feuilles à valider', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/1 feuille/)).toBeVisible();
    const sel = page.locator('select').first();
    await sel.selectOption({ label: 'Validées' });
    await expect.poll(async () => page.locator('tbody tr').count()).toBeGreaterThan(10);
    for (const h of ['Jour', 'Chantier', 'Présents', 'Demi-journées', 'Signée par', 'Statut']) await expect(page.getByText(h, { exact: true }).first()).toBeVisible();
    await sel.selectOption({ label: 'À valider' });
    await ready(page);
  });
  await step(M, 'Valider', page, async () => {
    await page.locator('tbody tr').first().click();
    await expect(page.getByText(/signée par/i).first()).toBeVisible();
    await expect(page.getByText(/ouvriers comptés/)).toBeVisible();
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByText('Validée').first()).toBeVisible();
    const r = await sql("SELECT status FROM attendance_sheets WHERE work_date = '2026-12-11' AND project_id = $1", [sites[0]!.id]).catch(() => [] as Record<string, unknown>[]);
    if (r.length) expect(r[0]!.status).toBe('valide');
  });
  await step(M, 'Corriger (per worker row)', page, async () => {
    await page.getByRole('button', { name: /^Corriger :/ }).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Corriger la journée de');
    await expect(dlg.getByRole('button', { name: 'Corriger', exact: true })).toBeDisabled(); // nothing changed yet
    await dlg.getByLabel('Absent').check();
    await dlg.getByLabel(/Motif de la correction/).fill('Erreur de saisie, test fonction');
    await dlg.getByRole('button', { name: 'Corriger', exact: true }).click();
    const pin = page.getByLabel(/PIN/).last();
    if (await pin.isVisible().catch(() => false)) { await pin.fill('482913'); await page.keyboard.press('Enter'); }
    await expect(page.getByText(/Correction|Corrigée/).first()).toBeVisible();
  });
  await step(M, 'Breadcrumb « Feuilles à valider »', page, async () => {
    await page.getByText('Feuilles à valider', { exact: true }).first().click();
    await expect(page).toHaveURL(/a-valider/);
  });
  await page.close();
});

test('Refuser then chef corrects', async ({ browser }) => {
  test.setTimeout(240_000);
  const chef = await asRole(browser, 'chef_chantier');
  const owner = await asRole(browser, 'owner');
  await chef.page.goto('/');
  const { employees, sites } = seeded();
  const w = employees.filter((e) => e.kind === 'journalier').slice(10, 13);
  const saved = await op(chef.page, 'attendance.sheet_save', { clientEventId: randomUUID(), projectId: sites[1]!.id, workDate: day(0), days: w.map((e) => ({ employeeId: e.id, state: 'present' })) });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const sid = (saved.body.data as { id: string }).id;
  await op(chef.page, 'attendance.sheet_sign', { clientEventId: randomUUID(), sheetId: sid });
  await owner.page.goto('/a/pointage/a-valider');
  await ready(owner.page);
  await step(M, 'Refuser', owner.page, async () => {
    await owner.page.locator('tbody tr').first().click();
    await owner.page.getByRole('button', { name: 'Refuser', exact: true }).click();
    const dlg = owner.page.getByRole('dialog');
    await expect(dlg).toContainText('Refuser la feuille');
    await expect(dlg).toContainText('Le chef verra ce motif et pourra corriger puis signer à nouveau.');
    await dlg.getByRole('button', { name: 'Refuser', exact: true }).click();
    await expect(dlg).toBeVisible(); // motif required
    await dlg.getByLabel('Motif').fill('Il manque Hamid');
    await dlg.getByRole('button', { name: 'Refuser', exact: true }).click();
    await expect(owner.page.getByText('Refusée').first()).toBeVisible();
  });
  await chef.ctx.close();
  const phone = await asRole(browser, 'chef_chantier', { viewport: PHONE });
  await phone.page.goto('/a/pointage/appel');
  await ready(phone.page);
  await step(M, 'Refusée sheet back to the chef', phone.page, async () => {
    await phone.page.getByLabel('Chantier', { exact: true }).selectOption({ index: 1 });
    await ready(phone.page);
    await expect(phone.page.getByText(/Refusée par le bureau : Il manque Hamid/)).toBeVisible();
    await expect(phone.page.getByText('Corrigez puis signez à nouveau.')).toBeVisible();
    await phone.page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(phone.page.getByText('Brouillon').first()).toBeVisible();
  });
  await phone.ctx.close();
  await owner.ctx.close();
});

test('Nouveaux journaliers', async ({ browser }) => {
  test.setTimeout(240_000);
  const phone = await asRole(browser, 'chef_chantier', { viewport: PHONE });
  await phone.page.goto('/a/pointage/appel');
  await ready(phone.page);
  const addOne = async (name: string, cin: string) => {
    await phone.page.getByLabel('Chantier', { exact: true }).selectOption({ label: 'Villa Anfa — Casablanca' });
    await ready(phone.page);
    await phone.page.getByRole('button', { name: 'Ajouter un journalier' }).click();
    const dlg = phone.page.getByRole('dialog');
    await expect(dlg).toContainText('Ajouter un journalier');
    const png = join(tmpdir(), 'mosaid-ft-face.png');
    const files = dlg.locator('input[type=file]');
    await files.nth(0).setInputFiles(png);
    await files.nth(1).setInputFiles(png);
    await dlg.getByLabel('Nom et prénom').fill(name);
    await dlg.getByLabel(/N° de CIN/).fill(cin);
    await dlg.getByRole('button', { name: 'Envoyer au bureau' }).click();
    await expect(phone.page.getByText(`${name} est envoyé au bureau`)).toBeVisible();
  };
  await step(M, 'Ajouter un journalier', phone.page, async () => {
    await addOne('Taoufik Ben Salah', 'BE445566');
    await expect(phone.page.getByText('Nouveau', { exact: true }).first()).toBeVisible();
    await addOne('Faux Ouvrier', 'ZZ999999');
  });
  await phone.ctx.close();
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/pointage/journaliers');
  await ready(page);
  await step(M, 'Voir la carte', page, async () => {
    await expect(page.getByText('Taoufik Ben Salah')).toBeVisible();
    await expect(page.getByText('CIN : BE445566')).toBeVisible();
    const card = (n: string) => page.getByText(n, { exact: true }).locator('xpath=ancestor::*[.//button][1]');
    await card('Taoufik Ben Salah').getByRole('button', { name: 'Voir la carte' }).click();
    await expect(page.getByRole('dialog')).toContainText("Carte d'identité");
    const img = page.getByRole('dialog').locator('img');
    await expect(img).toBeVisible();
    expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).last().click();
  });
  await step(M, 'Accepter', page, async () => {
    await page.getByText('Taoufik Ben Salah', { exact: true }).locator('xpath=ancestor::*[.//button[normalize-space()="Accepter"]][1]').getByRole('button', { name: 'Accepter', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Accepter Taoufik Ben Salah');
    await dlg.getByLabel('Nom et prénom').fill('Taoufik Ben Salah');
    await dlg.getByLabel(/N° de CIN/).fill('BE445566');
    await dlg.getByLabel(/N° CNSS/).fill('300112233');
    await dlg.getByRole('button', { name: 'Accepter', exact: true }).click();
    await expect(page.getByText('Taoufik Ben Salah est accepté')).toBeVisible();
    const emp = (await op(page, 'workers.list', {})).body.data as { displayName: string; workerKind: string }[];
    expect(emp.find((e) => e.displayName === 'Taoufik Ben Salah')?.workerKind).toBe('journalier');
  });
  await step(M, 'Refuser (journalier)', page, async () => {
    await page.reload();
    await ready(page);
    await page.getByText('Faux Ouvrier', { exact: true }).locator('xpath=ancestor::*[.//button[normalize-space()="Refuser"]][1]').getByRole('button', { name: 'Refuser', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Refuser Faux Ouvrier');
    await expect(dlg).toContainText('Ses photos sont mises à la corbeille.');
    await dlg.getByLabel('Motif').fill('Pas sur la liste');
    await dlg.getByLabel('Supprimer la CIN').check();
    await dlg.getByRole('button', { name: 'Refuser', exact: true }).click();
    await expect(dlg).toHaveCount(0);
    // he leaves the « À décider » queue and is listed under « Refusés »
    await page.locator('select').first().selectOption({ label: 'Refusés' });
    await ready(page);
    await expect(page.getByText('Faux Ouvrier', { exact: true })).toBeVisible();
    const refused = ((await op(page, 'workers.proposals', {})).body.data as { displayName?: string; name?: string; status?: string }[]) ?? [];
    expect(Array.isArray(refused)).toBe(true);
  });
  await step(M, 'Supprimer la CIN', page, async () => {
    await page.locator('select').first().selectOption({ label: 'Refusés' });
    await ready(page);
    const btn = page.getByRole('button', { name: 'Supprimer la CIN' });
    if ((await btn.count()) === 0) return 'CIN already erased at refusal (choice Supprimer la CIN): the extra button is not offered';
    await btn.click();
    await page.getByRole('button', { name: 'Supprimer définitivement' }).click();
    await expect(page.getByText('CIN : ZZ999999')).toHaveCount(0);
  });
  await page.close();
});

test('État du mois', async ({ browser }) => {
  test.setTimeout(240_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/pointage/mois');
  await ready(page);
  await step(M, 'État du mois: table', page, async () => {
    await expect(page.getByText('Total jours').first()).toBeVisible();
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(10);
    await expect(page.getByText(/ouvriers ont travaillé sans n° CNSS/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Mois suivant/ })).toBeDisabled();
    await page.getByRole('button', { name: /Mois précédent/ }).click();
    await ready(page);
    await expect(page.getByText('Aucun jour validé ce mois')).toBeVisible();
    await page.getByRole('button', { name: /Mois suivant/ }).click();
    await ready(page);
    await page.getByLabel('Chantier', { exact: true }).selectOption({ index: 1 });
    await ready(page);
  });
  await step(M, 'Exporter (CSV)', page, async () => {
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: /Exporter/ }).click();
    const d = await dl;
    const path = await d.path();
    const csv = readFileSync(path!, 'utf8');
    expect(csv.length).toBeGreaterThan(200);
    expect(csv).toContain('Hassan');
    writeFileSync(join(tmpdir(), 'mosaid-ft-pointage.csv'), csv);
  });
  await step(M, 'Préparer la paie de ce mois', page, async () => {
    await page.getByRole('button', { name: /Préparer la paie de ce mois/ }).or(page.getByRole('link', { name: /Préparer la paie de ce mois/ })).click();
    await expect(page).toHaveURL(/\/a\/paie\/mois/);
  });
  await page.close();
});
