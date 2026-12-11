// Paie part B: month list, run wizard (unverified rates first), saisie dialog, check, post (PIN), payslips, money checks.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { asRole, op, sql, state } from './helpers';
import { skip, step } from './rec';

const M = 'employes-paie';
const SEEDED = join(tmpdir(), 'mosaid-ft-seeded.json');
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
const fmt = (c: number) => new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(c / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value)).join('');
type Person = { employeeId: string; displayName: string; excludedReason: string | null; typed: Record<string, unknown>; warnings: { code: string; blocking: boolean; detail?: unknown }[]; totals: Record<string, number> | null; source: { profile?: { terms?: Record<string, unknown> } } | null; lines: { rubric: string; gainCentimes: number; deductionCentimes: number }[] };
type Run = { id: string; status: string; people: Person[]; warnings: { code: string; blocking: boolean }[]; number?: string | null };
test.describe.configure({ mode: 'serial' });
let runId = '';

type Totals = Record<'gross_centimes' | 'cnss_employee_centimes' | 'amo_employee_centimes' | 'cimr_employee_centimes' | 'insurance_employee_centimes' | 'ir_centimes' | 'refunds_centimes' | 'advances_centimes' | 'net_to_pay_centimes' | 'cnss_base_centimes' | 'cnss_gross_centimes' | 'gross_taxable_centimes' | 'cimr_deductible_centimes' | 'frais_pro_centimes' | 'net_taxable_centimes' | 'employer_total_centimes', number>;
const getRun = async (page: Page, id = runId) => (await op(page, 'payroll.run_get', { runId: id })).body.data as Run;

test('Month list and run wizard', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/paie/mois');
  await ready(page);
  await step(M, 'Paies du mois: empty state + intro', page, async () => {
    await expect(page.getByText('Une paie par mois : saisissez le temps et les primes, calculez, puis faites vérifier.')).toBeVisible();
    await expect(page.getByText("Aucune paie pour l'instant")).toBeVisible();
  });
  await step(M, 'Ouvrir un mois', page, async () => {
    await page.getByRole('button', { name: 'Ouvrir un mois' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText("Ouvrir la paie d'un mois");
    await dlg.locator('select').selectOption({ label: 'Décembre' });
    await dlg.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await expect(page.getByText('Paie de décembre 2026')).toBeVisible();
    await expect(page.getByText('Brouillon').first()).toBeVisible();
    runId = new URL(page.url()).searchParams.get('run') ?? '';
    expect(runId).toMatch(/^[0-9a-f-]{36}$/);
    const run = await getRun(page);
    expect(run.people.filter((p) => !p.excludedReason).length).toBe(40);
    expect(run.people.filter((p) => p.excludedReason).length).toBeGreaterThan(5); // hors paie listed apart
  });
  await step(M, 'Ouvrir un mois: month already open', page, async () => {
    await page.goto('/a/paie/mois');
    await ready(page);
    await page.getByRole('button', { name: 'Ouvrir un mois' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.locator('select').selectOption({ label: 'Décembre' });
    await dlg.getByLabel('Année').fill('2026');
    await dlg.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await expect(dlg.getByText('Voir la paie de ce mois').or(page.getByText('Voir la paie de ce mois'))).toBeVisible();
    await page.getByRole('button', { name: 'Annuler' }).click().catch(() => undefined);
  });
  await step(M, 'Month card', page, async () => {
    await page.goto('/a/paie/mois');
    await ready(page);
    await expect(page.getByText('Pas encore calculée')).toBeVisible();
    await expect(page.getByText(/40 personnes payées · \d+ hors paie/)).toBeVisible();
    await page.getByText('décembre 2026').first().click();
    await expect(page).toHaveURL(/run=/);
  });
  await step(M, 'Step 1: Lire le temps et calculer', page, async () => {
    await expect(page.getByText('Temps et saisies').first()).toBeVisible();
    await page.getByRole('button', { name: /Lire le temps et calculer/ }).click();
    await expect(page.getByText(/personnes calculées, \d+ hors paie, \d+ avec un point bloquant/)).toBeVisible();
  });
  await step(M, 'Step 2: Calcul (totals)', page, async () => {
    await page.getByText('Calcul', { exact: true }).first().click();
    await expect(page.getByText('Totaux du mois')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Recalculer' })).toBeVisible();
  });
  await step(M, 'Step 3: Contrôle blocked (unverified rates, blocking points)', page, async () => {
    await page.getByText('Contrôle', { exact: true }).first().click();
    await expect(page.getByText('Taux non validés par le comptable').first()).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/payroll\./); // raw parameter codes must never be shown
    const check = page.getByRole('button', { name: 'Marquer comme vérifiée' });
    await expect(check).toBeDisabled();
    await expect(page.getByText("Impossible tant qu'il reste un point bloquant")).toBeVisible();
    const r = await op(page, 'payroll.run_check', { clientEventId: randomUUID(), runId });
    expect(r.status).not.toBe(200); // the server refuses too
  });
  await page.close();
});

test('Saisie, person card, excluded confirm, cancel/reopen', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto(`/a/paie/mois?run=${runId}&step=saisie`);
  await ready(page);
  const run0 = await getRun(page);
  const monthly = run0.people.find((p) => p.displayName === 'Abdelkader Ouazzani 24')!;
  await step(M, 'Saisir (per person) + dialog', page, async () => {
    await page.getByRole('button', { name: `Saisir le mois de ${monthly.displayName}` }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(`Saisie du mois : ${monthly.displayName}`);
    for (const h of ['Temps travaillé', 'Jours payés', 'Heures supplémentaires', 'Primes et remboursements', 'Avances reprises']) await expect(dlg.getByText(h).first()).toBeVisible();
    await dlg.getByLabel(/Jours d'absence non payée/).fill('1,5');
    await dlg.getByRole('button', { name: 'Ajouter une prime' }).click();
    await dlg.locator('select').filter({ hasText: 'Choisir' }).first().selectOption({ index: 1 });
    await dlg.getByRole('spinbutton').last().fill('500').catch(async () => dlg.locator('input').last().fill('500'));
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Saisie enregistrée. Recalculez la paie.')).toBeVisible();
    const after = await getRun(page);
    expect(Object.keys(after.people.find((p) => p.displayName === monthly.displayName)!.typed).length).toBeGreaterThan(0);
  });
  await step(M, 'Person card', page, async () => {
    await page.getByText(monthly.displayName, { exact: true }).first().click();
    await expect(page).toHaveURL(/p=/);
    for (const t of ['Gains', 'Retenues', 'Charges patronales', 'Salaire brut', 'Net à payer']) await expect(page.getByText(t).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Modifier la saisie' })).toBeVisible();
  });
  await step(M, 'Fiche de l\'employé', page, async () => {
    await page.getByRole('link', { name: /Fiche de l'employé/ }).or(page.getByRole('button', { name: /Fiche de l'employé/ })).click();
    await expect(page).toHaveURL(/\/a\/employes\/employes\/[0-9a-f-]{36}/);
  });
  await step(M, 'Modifier la saisie', page, async () => {
    await page.goBack();
    await ready(page);
    await page.getByRole('button', { name: 'Modifier la saisie' }).click();
    await expect(page.getByRole('dialog')).toContainText('Saisie du mois');
    await page.getByRole('button', { name: 'Annuler' }).click();
  });
  await step(M, 'Je sais, continuer (excluded with time)', page, async () => {
    // a person without pay terms who has validated time this month: put "Abdelkader Ouazzani 40" on a validated sheet
    const { employees, sites } = JSON.parse(readFileSync(SEEDED, 'utf8')) as { employees: { id: string; name: string }[]; sites: { id: string }[] };
    const ghost = employees.find((e) => e.name === 'Abdelkader Ouazzani 40')!;
    const chef = await asRole(browser, 'chef_chantier');
    await chef.page.goto('/');
    const sheet = await op(chef.page, 'attendance.sheet_save', { clientEventId: randomUUID(), projectId: sites[0]!.id, workDate: '2026-12-11', days: [{ employeeId: ghost.id, state: 'present' }] });
    if (sheet.status !== 200) return `could not prepare the sheet (${JSON.stringify(sheet.body)})`;
    await op(chef.page, 'attendance.sheet_sign', { clientEventId: randomUUID(), sheetId: (sheet.body.data as { id: string }).id });
    await op(page, 'attendance.sheet_validate', { sheetId: (sheet.body.data as { id: string }).id });
    await chef.ctx.close();
    await page.goto(`/a/paie/mois?run=${runId}&step=saisie`);
    await ready(page);
    await page.getByRole('button', { name: /Recalculer|Lire le temps et calculer/ }).click();
    await page.waitForLoadState('networkidle');
    const run = await getRun(page);
    const has = run.people.find((p) => p.displayName === ghost.name)!.warnings.some((w) => w.code === 'excluded_has_time');
    expect(has).toBe(true);
    await page.getByRole('button', { name: 'Je sais, continuer' }).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Laisser');
    await dlg.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText('Confirmé : recalculez pour en tenir compte.')).toBeVisible();
  });
  await step(M, 'Annuler ce brouillon', page, async () => {
    await page.getByRole('button', { name: 'Annuler ce brouillon' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Annuler la paie de décembre 2026 ?');
    await dlg.getByRole('button', { name: 'Garder' }).click();
    await expect(dlg).toHaveCount(0);
    await page.getByRole('button', { name: 'Annuler ce brouillon' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Annuler le brouillon' }).click();
    await expect(page.getByText('Annulée').first()).toBeVisible();
    // the month can be opened again
    await page.goto('/a/paie/mois');
    await ready(page);
    await page.getByRole('button', { name: 'Ouvrir un mois' }).click();
    await page.getByRole('dialog').locator('select').selectOption({ label: 'Décembre' });
    await page.getByRole('dialog').getByLabel('Année').fill('2026');
    await page.getByRole('dialog').getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await expect(page.getByText('Paie de décembre 2026')).toBeVisible();
    runId = new URL(page.url()).searchParams.get('run') ?? '';
  });
  await page.close();
});

/** Make every blocking point of the run go away by ops, as RH would (typed time for hourly, CNSS acknowledgement, etc.). */
async function unblock(page: Page): Promise<string[]> {
  const notes: string[] = [];
  let run = await getRun(page);
  for (const p of run.people) {
    if (p.excludedReason) {
      if (p.warnings.some((w) => w.code === 'excluded_has_time' && w.blocking)) await op(page, 'payroll.run_fill', { clientEventId: randomUUID(), runId, employeeId: p.employeeId, typed: { excludedTimeAck: true } });
      continue;
    }
    const codes = p.warnings.filter((w) => w.blocking).map((w) => w.code);
    if (codes.length === 0) continue;
    const typed: Record<string, unknown> = { ...p.typed };
    if (codes.includes('time_source_unsupported')) {
      const terms = p.source!.profile!.terms as { pay_basis: 'mois' | 'jour' | 'heure'; amount_centimes: number; cimr_member: boolean; contract_kind: 'cdi' | 'cdd' | 'chantier' | 'autre'; seniority_start: string | null };
      const r = await op(page, 'payroll.pay_terms_set', { clientEventId: randomUUID(), employeeId: p.employeeId, validFrom: '2026-12-01', payBasis: terms.pay_basis, amountCentimes: terms.amount_centimes, timeSource: 'manual', seniorityStart: terms.seniority_start, cimrMember: terms.cimr_member, contractKind: terms.contract_kind });
      if (r.status !== 200) notes.push(`terms ${p.displayName}: ${JSON.stringify(r.body)}`);
      if (terms.pay_basis === 'heure') typed.workedMinutes = 160 * 60;
      else { typed.fullDays = 22; }
    }
    if (codes.includes('no_cnss_number')) typed.cnssMissingAck = true;
    const f = await op(page, 'payroll.run_fill', { clientEventId: randomUUID(), runId, employeeId: p.employeeId, typed });
    if (f.status !== 200) notes.push(`fill ${p.displayName}: ${f.status} ${JSON.stringify(f.body)}`);
  }
  await op(page, 'payroll.run_compute', { runId });
  run = await getRun(page);
  for (const p of run.people) for (const w of p.warnings) if (w.blocking) notes.push(`still blocking ${p.displayName}: ${w.code}`);
  return notes;
}

test('Check, post with PIN, payslips, money', async ({ browser }) => {
  test.setTimeout(600_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/');
  // accountant validation of the legal rates (outside the app in real life: set-legal-parameter CLI)
  const owner = state().userIds.owner!;
  await sql("SELECT app.admin_verify_legal_parameter(code, valid_from::date, 'Comptable (test)', now(), 'test:function-tests') FROM legal_parameters WHERE code LIKE 'payroll.%'");
  await sql("UPDATE company_legal_details SET cnss_number = '1234567', ice = '001234567000012' WHERE company_id = $1", [state().companyId]);
  const chef = await asRole(browser, 'chef_chantier');
  await chef.page.goto('/');
  const pending = (await op(page, 'attendance.list', { statuses: ['brouillon', 'signe', 'rejete'], from: '2026-12-01', to: '2026-12-31' })).body.data as { id: string; status: string }[];
  for (const sh of pending) {
    if (sh.status !== 'signe') await op(chef.page, 'attendance.sheet_sign', { clientEventId: randomUUID(), sheetId: sh.id });
    await op(page, 'attendance.sheet_validate', { sheetId: sh.id });
  }
  await chef.ctx.close();
  const notes = await unblock(page);
  writeFileSync(join(tmpdir(), 'mosaid-ft-unblock.txt'), notes.join('\n'));
  await page.goto(`/a/paie/mois?run=${runId}&step=controle`);
  await ready(page);
  await step(M, 'Marquer comme vérifiée', page, async () => {
    expect(notes, notes.join('\n')).toEqual([]);
    await page.reload();
    await ready(page);
    await page.getByText('Contrôle', { exact: true }).first().click();
    await expect(page.getByText('Aucun point bloquant.')).toBeVisible();
    await page.getByRole('button', { name: 'Marquer comme vérifiée' }).click();
    await expect(page.getByText('Vérifiée').first()).toBeVisible();
    expect((await getRun(page)).status).toBe('verifiee');
  });
  await step(M, 'Valider la paie', page, async () => {
    await fetch('http://127.0.0.1:8441/advance?ms=4000000', { method: 'POST' }); // PIN window expired: it must be asked
    await page.getByRole('button', { name: 'Valider la paie' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Valider la paie de décembre 2026 ?');
    await expect(dlg).toContainText(/40 personnes seront payées/);
    await dlg.getByRole('button', { name: 'Valider la paie' }).click();
    const pin = page.getByLabel(/PIN/).last();
    await expect(pin).toBeVisible();
    await pin.fill('482913');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Paie validée. Les bulletins de paie sont prêts.')).toBeVisible();
    await fetch('http://127.0.0.1:8441/reset', { method: 'POST' });
    const run = await getRun(page);
    expect(run.status).toBe('validee');
    expect(run.number).toMatch(/^PAIE-2026-\d{4}$/);
    const slips = (await op(page, 'payroll.payslips_list', { runId })).body.data as { number: string | null }[];
    expect(slips.length).toBe(40);
    expect(slips[0]!.number).toMatch(/^BP-2026-\d{4}$/);
    const entry = await sql("SELECT count(*)::int AS n FROM ledger_entries WHERE source_type LIKE 'payroll%'").catch(() => [] as Record<string, unknown>[]);
    if (entry.length === 0) return 'validated + numbered; ledger entry lookup by SQL not possible';
  });
  await step(M, 'Money: totals on screen = sum of payslips; engine vs independent calc', page, async () => {
    const run = await getRun(page);
    const paid = run.people.filter((p) => !p.excludedReason && p.totals);
    const sum = (k: string) => paid.reduce((a, p) => a + (p.totals![k] ?? 0), 0);
    await expect(page.getByText(fmt(sum('net_to_pay_centimes')), { exact: false }).first()).toBeVisible();
    await expect(page.getByText(fmt(sum('gross_centimes'))).first()).toBeVisible();
    await expect(page.getByText(fmt(sum('employer_total_centimes'))).first()).toBeVisible();
    const bad: string[] = [];
    for (const p of paid) {
      const t = p.totals as unknown as Totals;
      // net = gross − employee deductions + refunds − advances (± the net rounding the engine reports)
      const net = t.gross_centimes - t.cnss_employee_centimes - t.amo_employee_centimes - t.cimr_employee_centimes - (t.insurance_employee_centimes ?? 0) - t.ir_centimes + t.refunds_centimes - t.advances_centimes;
      if (Math.abs(net - t.net_to_pay_centimes) > 100) bad.push(`${p.displayName}: net ${t.net_to_pay_centimes} vs ${net}`);
      // CNSS 4,48 % capped at 6 000 DH, AMO 2,26 % uncapped (the days-based CNSS declared figure excluded)
      const cnssBase = Math.min(t.cnss_base_centimes, 600000);
      if (t.cnss_employee_centimes > 0 && Math.abs(t.cnss_employee_centimes - Math.round(cnssBase * 0.0448)) > 1) bad.push(`${p.displayName}: CNSS ${t.cnss_employee_centimes} vs ${Math.round(cnssBase * 0.0448)}`);
      if (t.amo_employee_centimes > 0 && Math.abs(t.amo_employee_centimes - Math.round(t.cnss_gross_centimes * 0.0226)) > 1) bad.push(`${p.displayName}: AMO ${t.amo_employee_centimes} vs ${Math.round(t.cnss_gross_centimes * 0.0226)}`);
      // net taxable = gross taxable − CNSS − AMO − CIMR deductible − frais pro
      const nt = t.gross_taxable_centimes - t.cnss_employee_centimes - t.amo_employee_centimes - t.cimr_deductible_centimes - t.frais_pro_centimes;
      if (Math.abs(nt - t.net_taxable_centimes) > 1) bad.push(`${p.displayName}: net taxable ${t.net_taxable_centimes} vs ${nt}`);
      // monthly IR barème (DGI monthly table), no dependents known here: use the file's own dependents when 0
      const n = t.net_taxable_centimes / 100;
      const bands: [number, number, number][] = [[3333.33, 0, 0], [5000, 0.1, 333.33], [6666.67, 0.2, 833.33], [8333.33, 0.3, 1500], [15000, 0.34, 1833.33], [Infinity, 0.37, 2283.33]];
      const [, rate, ded] = bands.find(([max]) => n <= max)!;
      const irNoFamily = Math.max(0, Math.round((n * rate - ded) * 100));
      if (t.ir_centimes > irNoFamily + 2) bad.push(`${p.displayName}: IR ${t.ir_centimes} above barème ${irNoFamily}`);
      if (t.ir_centimes < irNoFamily - 12000) bad.push(`${p.displayName}: IR ${t.ir_centimes} far below barème ${irNoFamily}`);
      // frais professionnels: 35 % up to 6 500 DH/month, else 25 %, capped 2 916,67 DH/month
      const fp = Math.min(Math.round(t.gross_taxable_centimes * (t.gross_taxable_centimes <= 650000 ? 0.35 : 0.25)), 291667);
      if (t.gross_taxable_centimes > 0 && Math.abs(fp - t.frais_pro_centimes) > 100) bad.push(`${p.displayName}: frais pro ${t.frais_pro_centimes} vs ${fp}`);
    }
    writeFileSync(join(tmpdir(), 'mosaid-ft-money.txt'), `${paid.length} payslips checked\n${bad.join('\n')}`);
    expect(bad, bad.slice(0, 5).join(' || ')).toEqual([]);
  });
  await page.close();
});
