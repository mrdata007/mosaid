// W10a Marchés publics against the REAL API (api/src on PGlite, every migration incl. 0068 / 0100): ventes creates a
// tender (pasted portal link), adds a lot, pastes 7 lines of 1 x 10,12 DH (the screen's foot = tender_lines.list to
// the centime: TVA 14,17 on the lot's total, not 14,14), clears the papers, asks the check; the Checker approves it;
// the owner says go; W10b: the Checker approves the bid in Vérification (M-MP-12), ventes sets the caution up in its
// form (bank, reference, date, Activer, Demander la vérification), the Checker approves it there too, and "Argent
// bloqué en banque" on Cautions is tenders.aggregate's figure; the "prêt à déposer ?" list turns green; the owner files with the PIN and marks it won. A second tender is
// filed and lost (its caution goes "à libérer"); a third is typed after its deadline (the harness moves the
// deadline into the past) with time + note + receipt and is marked. Role run: ventes has no Go / Déposé and sends
// no cost request; the Checker edits nothing.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
type Codes = { owner: string; ventes: string; checker: string };
const state = () => JSON.parse(readFileSync(join(tmpdir(), process.env.MOSAID_E2E_STATE ?? 'mosaid-real-api-e2e.json'), 'utf8')) as { marchesCodes: Codes; customerId: string };
const codes = () => state().marchesCodes;
// formatMoney of src/i18n/format.ts (that module loads the i18n JSON, which Node cannot import here)
const n2 = new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true });
const money = (c: number) => `${n2.formatToParts(c / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value)).join('')} DH`;
const flat = (s: string | null) => (s ?? '').replace(/\s/g, ' ');

async function signIn(browser: Browser, code: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}

function op<T = unknown>(page: Page, name: string, input: object): Promise<{ status: number; data: T; code?: string }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await r.json()) as { data?: unknown; code?: string };
      return { status: r.status, data: j.data as never, code: j.code };
    },
    [name, input] as const,
  );
}

async function ok<T>(p: Promise<{ status: number; data: T; code?: string }>): Promise<T> {
  const r = await p;
  expect(r.code ?? 'ok', JSON.stringify(r)).toBe('ok');
  return r.data;
}

type Req = { id: string; docType: string | null; askedFrom: string };
type Totals = { isTotal: boolean; lotId: string | null; htCentimes: number; vatCentimes: number; ttcCentimes: number; vatByRate: { rateBp: number; vatCentimes: number }[] };

/** Every paper cleared through the API: no doc type -> ready, a doc type -> sans objet (no company papers in this database). */
async function clearPapers(page: Page, tenderId: string) {
  const list = await ok(op<{ rows: Req[] }>(page, 'tender_requirements.list', { tenderId }));
  for (const r of list.rows) await ok(op(page, 'tender_requirements.save', { tenderId, requirementId: r.id, fields: r.docType ? { notApplicable: true } : { markedReady: true } }));
}

/** The Checker approves the waiting check of this subject. */
async function approve(checker: Page, subjectId: string) {
  const waiting = await ok(op<{ id: string; subjectId: string }[]>(checker, 'checks.waiting', {}));
  const c = waiting.find((w) => w.subjectId === subjectId);
  expect(c, `a waiting check for ${subjectId}`).toBeTruthy();
  await ok(op(checker, 'checks.decide', { checkId: c!.id, approve: true, note: null }));
}

/** W10b: the Checker opens the waiting check of this subject in Vérification and approves it on screen. */
async function approveOnScreen(checker: Page, subjectId: string, heading: RegExp) {
  const waiting = await ok(op<{ id: string; subjectId: string }[]>(checker, 'checks.waiting', {}));
  const c = waiting.find((w) => w.subjectId === subjectId);
  expect(c, `a waiting check for ${subjectId}`).toBeTruthy();
  await checker.goto(`/a/verification/attente?c=${c!.id}`);
  await expect(checker.getByRole('heading', { name: heading })).toBeVisible();
  await checker.getByRole('button', { name: 'Approuver' }).click();
  await expect(checker.locator('.o-verif__state')).toContainText('Approuvée');
}

/** The tender's provisoire set up (bank paper typed) and its check asked by ventes, approved by the Checker. */
async function cautionReady(ventes: Page, checker: Page, tenderId: string) {
  const gl = await ok(op<{ rows: { id: string; kind: string }[] }>(ventes, 'guarantees.list', { tenderId }));
  const g = gl.rows.find((x) => x.kind === 'provisoire')!;
  await ok(op(ventes, 'guarantees.save', { clientEventId: crypto.randomUUID(), guaranteeId: g.id, fields: { status: 'active', bank: 'Banque E2E', reference: `CP-${tenderId.slice(0, 6)}`, issuedOn: new Date().toISOString().slice(0, 10) } }));
  await ok(op(ventes, 'guarantees.request_check', { guaranteeId: g.id }));
  await approve(checker, g.id);
  return g.id;
}

/** A tender made ready through the API (lines, papers, checks, go, caution): what the UI test did by hand. */
async function readyTender(ventes: Page, checker: Page, owner: Page, ref: string, deadline: string): Promise<string> {
  const { id } = await ok(op<{ id: string }>(ventes, 'tenders.create', { clientEventId: crypto.randomUUID(), reference: ref, buyerName: 'Commune E2E', object: `Objet ${ref}`, nature: 'travaux', submissionDeadline: deadline, cautionCentimes: 150_000 }));
  await ok(op(ventes, 'tender_lines.import', { tenderId: id, lotId: null, lines: [{ designation: 'Ligne unique', unit: 'U', quantity: 2, unitPriceCentimes: 50_000, vatRateBp: 2000 }] }));
  await clearPapers(ventes, id);
  await ok(op(ventes, 'tenders.request_check', { tenderId: id }));
  await approve(checker, id);
  await ok(op(owner, 'tenders.decide_go', { tenderId: id, go: true, note: null }));
  await cautionReady(ventes, checker, id);
  return id;
}

// The enrolment codes are single-use: every test of this file shares the three signed-in pages (one worker).
let signedIn: Promise<{ ventes: Page; owner: Page; checker: Page }> | null = null;
function people(browser: Browser) {
  const c = codes();
  signedIn ??= (async () => ({ ventes: await signIn(browser, c.ventes), owner: await signIn(browser, c.owner), checker: await signIn(browser, c.checker) }))();
  return signedIn;
}

async function pinIfAsked(page: Page) {
  const pin = page.getByLabel(/^Code PIN/);
  await pin.waitFor({ timeout: 10_000 }).catch(() => undefined);
  if (await pin.isVisible()) {
    await pin.fill(PIN);
    await page.getByRole('button', { name: 'Valider' }).click();
  }
}

test('real API Marchés: create -> lot -> lines (14,17) -> papers -> check (ventes asks, Checker approves) -> go -> caution checked -> filed with PIN -> won; lost; late filing; roles', async ({ browser }) => {
  test.setTimeout(300_000);
  const { ventes, owner, checker } = await people(browser);
  const asked: string[] = [];
  for (const p of [ventes, checker]) p.on('request', (r) => asked.push(new URL(r.url()).pathname));

  // 1. ventes creates the tender with the pasted portal link (the deadline as Casablanca text)
  await ventes.goto('/a/marches/appels-offres');
  await ventes.getByRole('link', { name: 'Nouveau' }).click();
  const create = ventes.getByRole('dialog', { name: "Nouvel appel d'offres" });
  await create.getByRole('textbox', { name: "Lien de l'avis" }).fill('https://www.marchespublics.gov.ma/index.php?refConsultation=REALAPI1');
  await create.getByLabel('Référence').fill('AO E2E-1');
  await create.getByLabel("Maître d'ouvrage", { exact: true }).fill('Commune E2E');
  await create.getByLabel('Objet').fill('Réfection de la voirie E2E');
  await create.getByLabel('Date limite de dépôt').fill('15/03/2027 10:00');
  await create.getByLabel('Caution provisoire').fill('1 500');
  await create.getByRole('button', { name: 'Créer' }).click();
  await expect(ventes).toHaveURL(/\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/);
  const id = ventes.url().split('/').at(-1)!;
  const got = await ok(op<{ submissionDeadlineLocal: string; stage: string; canSubmit: boolean }>(ventes, 'tenders.get', { tenderId: id }));
  expect(got.submissionDeadlineLocal).toBe('2027-03-15T10:00');
  expect(got.canSubmit).toBe(false);
  // ventes prepares: no Go, no Marquer déposé
  await expect(ventes.getByRole('button', { name: 'Demander la vérification' })).toBeVisible();
  await expect(ventes.getByRole('button', { name: "Répondre à l'appel d'offres", exact: true })).toHaveCount(0);
  await expect(ventes.getByRole('button', { name: 'Marquer comme déposé' })).toHaveCount(0);

  // 2. a lot
  await ventes.getByRole('tab', { name: 'Lots' }).click();
  await ventes.getByRole('button', { name: 'Ajouter un lot' }).click();
  const lot = ventes.getByRole('dialog', { name: 'Ajouter un lot' });
  await lot.getByLabel('Objet du lot').fill('Lot unique E2E');
  await lot.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(ventes.getByRole('cell', { name: 'Lot unique E2E', exact: true })).toBeVisible();

  // 3. seven lines of 1 x 10,12 DH pasted into it: the foot on screen = tender_lines.list (TVA on the total: 14,17)
  await ventes.getByRole('tab', { name: 'Bordereau des prix' }).click();
  await ventes.getByRole('button', { name: 'Coller depuis un tableur' }).click();
  const paste = ventes.getByRole('dialog', { name: 'Coller des lignes' });
  await paste.getByRole('textbox', { name: 'Lignes collées' }).fill(Array.from({ length: 7 }, (_, i) => `${i + 1}\tPrise E2E ${i + 1}\tU\t1\t10,12`).join('\n'));
  await paste.getByRole('button', { name: 'Ajouter 7 lignes' }).click();
  const bpu = ventes.getByRole('table', { name: 'Bordereau des prix' });
  await expect(bpu.getByRole('cell', { name: 'Prise E2E 7', exact: true })).toBeVisible();
  const lines = await ok(op<{ totals: Totals[]; lines: { estimatedCostCentimes: number | null }[] }>(ventes, 'tender_lines.list', { tenderId: id }));
  const lotTotal = lines.totals.find((t) => !t.isTotal && t.lotId !== null)!;
  expect([lotTotal.htCentimes, lotTotal.vatCentimes, lotTotal.ttcCentimes]).toEqual([7084, 1417, 8501]);
  const text = flat(await bpu.textContent());
  expect(text).toContain(`Total HT${flat(money(lotTotal.htCentimes))}`);
  expect(text).toContain(`TVA 20 %${flat(money(lotTotal.vatByRate[0]!.vatCentimes))}`);
  expect(text).toContain(`Total TTC${flat(money(lotTotal.ttcCentimes))}`);
  await expect(bpu.getByRole('columnheader', { name: 'Coût estimé' })).toHaveCount(0);

  // 4. papers: the UI ticks one, the API clears the rest; the gate's papers line turns green
  await ventes.getByRole('tab', { name: 'Dossier' }).click();
  const decl = ventes.getByRole('row').filter({ hasText: 'Déclaration sur l' });
  await decl.getByRole('checkbox', { name: 'Prête' }).click();
  await expect(decl.getByRole('checkbox', { name: 'Prête' })).toBeChecked();
  await clearPapers(ventes, id);
  await ventes.reload();

  // 5. ventes asks the check; the Checker cannot edit and approves it
  await ventes.getByRole('button', { name: 'Demander la vérification' }).click();
  await expect(ventes.getByText('En attente du Vérificateur')).toBeVisible();
  await checker.goto(`/a/marches/appels-offres/${id}`);
  await expect(checker.getByRole('list', { name: 'Prêt à déposer ?' })).toBeVisible();
  for (const b of ['Demander la vérification', 'Marquer comme déposé', "Répondre à l'appel d'offres"]) await expect(checker.getByRole('button', { name: b, exact: true })).toHaveCount(0);
  await approveOnScreen(checker, id, /AO E2E-1/);

  // 6. the owner says go
  await owner.goto(`/a/marches/appels-offres/${id}`);
  await expect(owner.getByText('Approuvée', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: "Répondre à l'appel d'offres", exact: true }).click();
  await owner.getByRole('dialog', { name: "Répondre à cet appel d'offres ?" }).getByRole('button', { name: 'Confirmer' }).click();
  const gate = owner.getByRole('list', { name: 'Prêt à déposer ?' });
  await expect(gate.getByText('Décision de répondre prise')).toBeVisible();
  await expect(gate.getByText('1 caution provisoire pas encore active')).toBeVisible();

  // 7. W10b: ventes sets the caution up in its form and asks the check; the Checker approves it in Vérification
  const gid = (await ok(op<{ rows: { id: string; kind: string }[] }>(ventes, 'guarantees.list', { tenderId: id }))).rows.find((x) => x.kind === 'provisoire')!.id;
  await ventes.goto(`/a/marches/cautions/${gid}`);
  await ventes.getByLabel('Banque', { exact: true }).fill('Banque E2E');
  await ventes.getByLabel('Référence', { exact: true }).fill('CP-E2E-UI-1');
  const today = new Date().toISOString().slice(0, 10);
  await ventes.getByLabel("Date d'émission").fill(`${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(0, 4)}`);
  await ventes.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(ventes.getByRole('button', { name: 'Activer' })).toBeVisible();
  await expect.poll(async () => (await ok(op<{ bank: string | null }>(ventes, 'guarantees.get', { guaranteeId: gid }))).bank).toBe('Banque E2E');
  await ventes.getByRole('button', { name: 'Activer' }).click();
  await ventes.getByRole('dialog', { name: 'La banque a remis la caution ?' }).getByRole('button', { name: 'Confirmer' }).click();
  await ventes.getByRole('button', { name: 'Demander la vérification' }).click();
  await expect(ventes.getByText('En attente du Vérificateur.')).toBeVisible();
  await approveOnScreen(checker, gid, /AO E2E-1 — Banque E2E/);
  // "Argent bloqué en banque" = tenders.aggregate, to the centime
  const agg = await ok(op<{ blockedCentimes: number }>(owner, 'tenders.aggregate', {}));
  await owner.goto('/a/marches/cautions');
  await expect.poll(async () => flat(await owner.getByTestId('blocked-amount').textContent())).toBe(flat(money(agg.blockedCentimes)));
  await owner.goto(`/a/marches/appels-offres/${id}`);
  await expect(owner.getByText("Tout est prêt pour marquer l'offre déposée.")).toBeVisible();

  // 8. filed with the PIN, then won
  await owner.getByRole('button', { name: 'Marquer comme déposé' }).click();
  const file = owner.getByRole('dialog', { name: "Marquer l'offre déposée" });
  await expect(file.getByText('Caution vérifiée par le Vérificateur')).toBeVisible();
  await file.getByRole('button', { name: 'Marquer comme déposé' }).click();
  await pinIfAsked(owner);
  await expect(owner.getByText('Offre déposée : elle ne peut plus être modifiée.')).toBeVisible();
  await owner.getByRole('button', { name: 'Gagné' }).click();
  await owner.getByRole('dialog', { name: 'Marché gagné ?' }).getByRole('button', { name: 'Gagné' }).click();
  await expect(owner.getByRole('button', { name: 'Gagné' })).toHaveCount(0);
  expect((await ok(op<{ stage: string; winningAmountCentimes: number }>(owner, 'tenders.get', { tenderId: id }))).stage).toBe('gagne');

  // 9. a second tender filed then lost: its caution goes "à libérer"
  const id2 = await readyTender(ventes, checker, owner, 'AO E2E-2', '2027-04-01T10:00');
  const filed = await op(owner, 'tenders.mark_submitted', { clientEventId: crypto.randomUUID(), tenderId: id2 });
  expect(filed.code ?? 'ok').toBe('ok');
  await owner.goto(`/a/marches/appels-offres/${id2}`);
  await owner.getByRole('button', { name: 'Actions', exact: true }).click();
  await owner.getByRole('menuitem', { name: 'Perdu' }).click();
  const lost = owner.getByRole('dialog', { name: 'Marché perdu' });
  await lost.getByLabel('Attributaire').fill('Société Concurrente E2E');
  await lost.getByLabel('Montant retenu').fill('950,00');
  await lost.getByRole('button', { name: 'Perdu' }).click();
  await expect(owner.getByRole('button', { name: 'Perdu' })).toHaveCount(0);
  await owner.goto('/a/marches/cautions');
  await expect(owner.getByRole('row').filter({ hasText: 'AO E2E-2' }).getByText('À libérer')).toBeVisible();

  // 10. a third tender, typed after its deadline: time + note + receipt, then marked
  const id3 = await readyTender(ventes, checker, owner, 'AO E2E-3', '2027-05-01T10:00');
  const moved = await fetch(`http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}/sql/tender-past?id=` + id3, { method: 'POST' });
  expect(await moved.text()).toBe('ok');
  const t3 = await ok(op<{ submissionDeadlineLocal: string; deadlineChip: string }>(owner, 'tenders.get', { tenderId: id3 }));
  expect(t3.deadlineChip).toBe('grey');
  // one hour before the deadline, as wall-clock text (test side only; the screen never converts)
  const [day, hm] = t3.submissionDeadlineLocal.split('T') as [string, string];
  const h = Number(hm.slice(0, 2));
  const before = h >= 1 ? `${day.split('-').reverse().join('/')} ${String(h - 1).padStart(2, '0')}:${hm.slice(3)}` : `${day.split('-').reverse().join('/')} 00:00`;
  await owner.goto(`/a/marches/appels-offres/${id3}`);
  await expect(owner.getByText(/Date limite passée. Offre déposée à temps/)).toBeVisible();
  await owner.getByRole('button', { name: 'Marquer comme déposé' }).click();
  const late = owner.getByRole('dialog', { name: 'Dépôt déjà fait sur le portail ?' });
  await expect(late.getByText('Offre vérifiée par le Vérificateur')).toBeVisible();
  await late.getByLabel('Heure du dépôt sur le portail').fill(before);
  await late.getByLabel('Motif de la saisie tardive').fill('Déposé à temps sur le portail, saisi le lendemain au bureau.');
  await late.getByLabel('Reçu du portail').setInputFiles({ name: 'recu-portail-e2e.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% e2e receipt\n') });
  await late.getByRole('button', { name: 'Enregistrer le dépôt' }).click();
  await pinIfAsked(owner);
  await expect(owner.getByText(/Dépôt saisi après la date limite : Déposé à temps/)).toBeVisible();
  const t3b = await ok(op<{ stage: string; submittedLateEntry: boolean; portalReceiptDocumentId: string | null }>(owner, 'tenders.get', { tenderId: id3 }));
  expect(t3b).toMatchObject({ stage: 'depose', submittedLateEntry: true });
  expect(t3b.portalReceiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);

  // role run: neither ventes nor the Checker sent a cost request from the screens
  expect(asked.filter((p) => p.endsWith('/tender_lines.price_from_estimate'))).toEqual([]);
});

// W2-B BTP-001 (trade swarm BTP Souss): a décompte was stuck after "Proposer" (no button even after a reload: the
// screen followed canEdit, false once proposed) and décompte 2 was refused. Here, on the REAL API, the whole
// décompte 1 -> 2 run on screen: create, quantities, Proposer, reload, the buyer's figures, the check (the Checker
// approves), the invoice with the PIN, then décompte 2. The contract, its terms check and its commencement order are
// set up through the API (other screens).
test('real API Marchés BTP-001: décompte 1 -> proposé -> chiffres approuvés -> vérifié -> facturé -> décompte 2', async ({ browser }) => {
  test.setTimeout(300_000);
  const { owner, checker } = await people(browser);
  const customerId = state().customerId;
  await ok(op(owner, 'public_buyers.set', { customerId, isPublicBuyer: true, buyerType: 'etat' }));
  const number = `M-E2E-${Date.now().toString().slice(-6)}`;
  const { id: K } = await ok(
    op<{ id: string }>(owner, 'contracts.create', {
      clientEventId: crypto.randomUUID(),
      number,
      object: 'Réfection de voirie E2E',
      nature: 'travaux',
      clientKind: 'public',
      customerId,
      approvalNotifiedOn: '2026-01-05',
      executionDays: 365,
      lines: [
        { kind: 'prix', priceNo: '1.01', designation: 'Terrassement E2E', unit: 'm3', quantity: 100, unitPriceCentimes: 45000, vatRateBp: 2000 },
        { kind: 'prix', priceNo: '1.02', designation: 'Béton E2E', unit: 'm2', quantity: 50, unitPriceCentimes: 78000, vatRateBp: 2000 },
      ],
    }),
  );
  const { checkId } = await ok(op<{ checkId: string }>(owner, 'contracts.request_terms_check', { contractId: K }));
  await ok(op(checker, 'checks.decide', { checkId, approve: true, note: null }));
  await ok(op(owner, 'service_orders.save', { clientEventId: crypto.randomUUID(), contractId: K, fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' } }));
  const today = new Date().toISOString().slice(0, 10);
  const fr = (iso: string) => iso.split('-').reverse().join('/');

  // 1. Nouveau décompte from the contract's Décomptes tab
  await owner.goto(`/a/marches/contrats/${K}`);
  await owner.getByRole('tab', { name: 'Décomptes' }).click();
  await owner.getByRole('tabpanel', { name: 'Décomptes' }).getByRole('button', { name: 'Nouveau décompte' }).click();
  let dialog = owner.getByRole('dialog', { name: 'Nouveau décompte' });
  await dialog.getByLabel('Arrêté au').fill(fr(today));
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(owner).toHaveURL(/\/a\/marches\/decomptes\/[0-9a-f-]{36}$/);
  const D1 = owner.url().split('/').at(-1)!;

  // 2. quantities, then Proposer
  await owner.getByLabel('Notre quantité cumulée — Terrassement E2E').fill('40');
  await owner.getByLabel('Notre quantité cumulée — Béton E2E').fill('20');
  await owner.getByRole('button', { name: 'Enregistrer les quantités' }).click();
  await expect.poll(async () => (await ok(op<{ ours: { cumulative: { net: number } } }>(owner, 'decomptes.get', { decompteId: D1 }))).ours.cumulative.net).toBe(3_628_800);
  await owner.getByRole('button', { name: 'Proposer' }).click();
  await owner.getByRole('dialog', { name: 'Proposer ce décompte ?' }).getByRole('button', { name: 'Confirmer' }).click();
  await expect.poll(async () => (await ok(op<{ status: string }>(owner, 'decomptes.get', { decompteId: D1 }))).status).toBe('propose');

  // 3. THE bug: after a reload the next button is there
  await owner.reload();
  await expect(owner.getByRole('button', { name: 'Saisir les chiffres approuvés' })).toBeVisible();

  // 4. décompte 2 is not offered while décompte 1 is open: said in the dialog, Créer disabled
  await owner.goto(`/a/marches/contrats/${K}`);
  await owner.getByRole('tab', { name: 'Décomptes' }).click();
  await owner.getByRole('tabpanel', { name: 'Décomptes' }).getByRole('button', { name: 'Nouveau décompte' }).click();
  dialog = owner.getByRole('dialog', { name: 'Nouveau décompte' });
  await expect(dialog.getByText("Le décompte n° 1 n'est pas encore facturé")).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Créer' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Annuler' }).click();

  // 5. the buyer's figures (the net printed on his paper), then the check
  await owner.goto(`/a/marches/decomptes/${D1}`);
  await owner.getByRole('button', { name: 'Saisir les chiffres approuvés' }).click();
  dialog = owner.getByRole('dialog', { name: /Chiffres approuvés par le/ });
  await dialog.getByLabel('Approuvé le').fill(fr(today));
  await dialog.getByLabel('Net cumulé imprimé').fill('36 288,00');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(owner.getByRole('button', { name: 'Demander la vérification' })).toBeVisible();
  await owner.getByRole('button', { name: 'Demander la vérification' }).click();
  await expect.poll(async () => (await ok(op<{ checkState: string }>(owner, 'decomptes.get', { decompteId: D1 }))).checkState).toBe('waiting');
  await approve(checker, D1);

  // 6. the invoice, with the PIN
  await owner.reload();
  await owner.getByRole('button', { name: 'Créer la facture' }).click();
  dialog = owner.getByRole('dialog', { name: 'Créer la facture du décompte' });
  await dialog.getByRole('button', { name: 'Créer la facture' }).click();
  await pinIfAsked(owner);
  await expect.poll(async () => (await ok(op<{ status: string }>(owner, 'decomptes.get', { decompteId: D1 }))).status).toBe('facture');

  // 7. décompte 2
  await owner.goto(`/a/marches/contrats/${K}`);
  await owner.getByRole('tab', { name: 'Décomptes' }).click();
  await owner.getByRole('tabpanel', { name: 'Décomptes' }).getByRole('button', { name: 'Nouveau décompte' }).click();
  dialog = owner.getByRole('dialog', { name: 'Nouveau décompte' });
  await expect(dialog.getByText("n'est pas encore facturé")).toHaveCount(0);
  await dialog.getByLabel('Arrêté au').fill(fr(today));
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(owner).toHaveURL(/\/a\/marches\/decomptes\/[0-9a-f-]{36}$/);
  const D2 = owner.url().split('/').at(-1)!;
  expect(D2).not.toBe(D1);
  const d2 = await ok(op<{ number: number; status: string; lines: { qtyCumOurs: number }[] }>(owner, 'decomptes.get', { decompteId: D2 }));
  expect(d2).toMatchObject({ number: 2, status: 'brouillon' });
  expect(d2.lines.map((l) => l.qtyCumOurs)).toEqual([40, 20]);
  await expect(owner.getByRole('button', { name: 'Proposer' })).toBeVisible();
});

test('real API Marchés: releases a posted guarantee holdback from Paiements', async ({ browser, request }) => {
  test.setTimeout(300_000);
  const control = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? '8081'}`;
  // Reuse the isolated invoicing fixture, including the approved legal details and fictional customer.
  const setup = await request.post(`${control}/top12/setup`);
  expect(setup.ok()).toBe(true);
  const { codes: access } = await setup.json() as { codes: Pick<Codes, 'owner' | 'checker'> };
  const owner = await signIn(browser, access.owner);
  const checker = await signIn(browser, access.checker);
  const customers = await ok(op<{ rows: { id: string }[] }>(owner, 'customers.list', {}));
  expect(customers.rows).toHaveLength(1);
  const customerId = customers.rows[0]!.id;
  await ok(op(owner, 'public_buyers.set', { customerId, isPublicBuyer: true, buyerType: 'etat' }));
  const { id: contractId } = await ok(op<{ id: string }>(owner, 'contracts.create', {
    clientEventId: crypto.randomUUID(), number: 'M-RET-E2E', object: 'Voirie exemple',
    nature: 'travaux', clientKind: 'public', customerId,
    approvalNotifiedOn: '2026-01-05', executionDays: 90,
    lines: [{ kind: 'prix', priceNo: '1', designation: 'Terrassement exemple', unit: 'm3', quantity: 100, unitPriceCentimes: 10_000, vatRateBp: 2000 }],
  }));
  await ok(op(owner, 'contracts.request_terms_check', { contractId }));
  await approve(checker, contractId);
  await ok(op(owner, 'service_orders.save', {
    clientEventId: crypto.randomUUID(), contractId,
    fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' },
  }));
  const [line] = await ok(op<{ id: string }[]>(owner, 'contract_lines.list', { contractId }));
  const { id: decompteId } = await ok(op<{ id: string }>(owner, 'decomptes.create', {
    clientEventId: crypto.randomUUID(), contractId, kind: 'provisoire', periodTo: '2026-02-28',
  }));
  await ok(op(owner, 'decomptes.save', {
    decompteId, fields: { penaltyDaysOurs: 0 }, lines: [{ priceLineId: line!.id, qtyCumOurs: 50 }],
  }));
  await ok(op(owner, 'decomptes.propose', { decompteId }));
  await ok(op(owner, 'decomptes.record_approved', { decompteId, approvedOn: '2026-03-10', buyerNetCumCentimes: 540_000 }));
  await ok(op(owner, 'decomptes.request_check', { decompteId }));
  await approve(checker, decompteId);
  const { invoiceId } = await ok(op<{ invoiceId: string }>(owner, 'decomptes.create_invoice', {
    clientEventId: crypto.randomUUID(), decompteId, invoiceDate: '2026-03-15',
  }));
  await ok(op(owner, 'invoices.request_check', { invoiceId }));
  await approve(checker, invoiceId);
  await ok(op(owner, 'invoices.post', { invoiceId }));

  const list = () => ok(op<{ openCentimes: number; rows: { id: string; invoiceNumber: string; releasedOn: string | null }[] }>(
    owner, 'holdbacks.list', { contractId, state: 'all', offset: 0, limit: 80 },
  ));
  const held = await list();
  expect(held).toMatchObject({
    openCentimes: 60_000, rows: [{ invoiceNumber: expect.any(String), kind: 'retenue_garantie', amountCentimes: 60_000, releasedOn: null }],
  });
  const row = held.rows[0]!;
  const waitForHoldbacks = () => owner.waitForResponse((response) =>
    new URL(response.url()).pathname === '/v1/op/holdbacks.list' && response.request().method() === 'POST',
  );
  const [opened] = await Promise.all([waitForHoldbacks(), owner.goto(`/a/marches/paiements?contract=${contractId}`)]);
  expect(opened.ok()).toBe(true);
  const table = owner.getByRole('table', { name: 'Retenues sur factures' });
  await expect(table.getByText(row.invoiceNumber, { exact: true })).toBeVisible();
  const release = table.getByRole('button', { name: 'Libérer', exact: true });
  await expect(release).toBeVisible();
  await release.click();
  const dialog = owner.getByRole('dialog', { name: 'Libérer la retenue de garantie' });
  await expect(dialog).toBeVisible();
  expect(flat(await dialog.innerText())).toContain(money(60_000));
  const date = dialog.getByLabel('Date de libération');
  await expect(date).toHaveValue('');
  await date.fill('01/05/2026');

  const pin = owner.getByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  try {
    const expired = await request.post(`${control}/advance?ms=${61 * 60_000}`);
    expect(expired.ok()).toBe(true);
    await dialog.getByRole('button', { name: 'Libérer', exact: true }).click();
    await expect(pin).toBeVisible();
  } finally {
    await request.post(`${control}/reset`);
  }
  await pin.getByLabel(/^Code PIN/).fill(PIN);
  await pin.getByRole('button', { name: 'Valider' }).click();
  await expect(dialog).toBeHidden();
  const [reloaded] = await Promise.all([waitForHoldbacks(), owner.reload()]);
  expect(reloaded.ok()).toBe(true);
  await expect(table.getByText('01/05/2026', { exact: true })).toBeVisible();
  await expect(release).toHaveCount(0);
  expect(await list()).toMatchObject({ openCentimes: 0, rows: [{ id: row.id, releasedOn: '2026-05-01' }] });
});
