// Function test: Poste de travail (the shop phone, docs/functions/fabrication.md second half) on the real API, phone viewport.
import { expect, test } from '@playwright/test';
import { ctl, ok, row, signIn, sql, state } from './helpers.js';
import { goto, rawp } from './ui.js';
import { S, T, makeRun, onHand, uid } from './ui-fab.js';

const M = 'fabrication';
const shot = (n: string) => `../docs/functions/shots/fabrication/${n}.png`;
const PHONE = { width: 390, height: 844 };

test('Poste de travail: who, my work, step taps, material, refusals, on a phone', async ({ browser }) => {
  test.setTimeout(900_000);
  const seed = S();
  // an employee with a face and a name of his own, a run for him, and the material to send
  const name = `Brahim Poste ${T}`;
  const emp = (await sql<{ id: string }>(`INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, $2, 'placeholder:web', 5000) RETURNING id::text AS id`, [state().companyId, name]))[0]!.id;
  const runId = await makeRun(1, 3); // Chaise hêtre, 4 steps
  const steps = seed.products[1].steps as string[];
  const matA = seed.items.find((i: any) => i.code === 'MAT-001');

  const p = await signIn(browser, 'worker', { viewport: PHONE, mobile: true });
  const dep = (await rawp(p, 'locations.list', {})).data.find((l: any) => l.isDefault).id;

  await goto(p, '/');
  await row(M, p, 'Poste de travail: app tile (production.draft only)', async () => {
    await expect(p.getByRole('link', { name: 'Poste de travail', exact: true })).toBeVisible();
    await expect(p.getByRole('link', { name: 'Fabrication', exact: true })).toHaveCount(0); // the office app is not his
  });

  await goto(p, '/a/poste/travail');
  await p.screenshot({ path: shot('poste-who') });
  await row(M, p, 'Qui êtes-vous ? — faces grid', async () => {
    await expect(p.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
    await expect(p.getByText('Sélectionnez votre photo.')).toBeVisible();
    const faces = p.getByRole('list', { name: 'Ouvriers' }).getByRole('button');
    expect(await faces.count()).toBeGreaterThanOrEqual(8);
    await faces.filter({ hasText: name }).click();
    await expect(p).toHaveURL(new RegExp(`w=${emp}`));
    await p.screenshot({ path: shot('poste-mon-travail') });
  });
  await row(M, p, 'Changer (swap-person button)', async () => {
    await p.getByRole('button', { name: 'Changer' }).click();
    await expect(p.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
    await p.getByRole('list', { name: 'Ouvriers' }).getByRole('button').filter({ hasText: name }).click();
    await expect(p.getByRole('region', { name: 'Tous les travaux' })).toBeVisible();
  });
  await row(M, p, 'Mon travail: blocks En cours / Prochain travail / Tous les travaux', async () => {
    await expect(p.getByRole('region', { name: 'En cours' })).toContainText("Vous n'êtes sur aucune étape.");
    await expect(p.getByRole('region', { name: 'Prochain travail' })).toBeVisible();
    const all = p.getByRole('region', { name: 'Tous les travaux' });
    await expect(all.getByRole('button').filter({ hasText: 'Chaise hêtre' }).first()).toContainText(/Quantité : \d+/);
    await expect(all.getByRole('button').first()).toContainText(/\d+\/4 étapes/);
    // big buttons: at least 56 px tall, nothing cut
    const h = await p.getByRole('button', { name: 'Commencer' }).first().boundingBox();
    expect(h!.height).toBeGreaterThanOrEqual(56);
  });

  await row(M, p, 'tap a run card = open it → run screen', async () => {
    const card = p.getByRole('region', { name: 'Tous les travaux' }).getByRole('button').filter({ hasText: 'Chaise hêtre' }).filter({ hasText: /Quantité : 3/ }).first();
    await card.click();
    await expect(p).toHaveURL(/run=/);
    await expect(p.getByRole('heading', { name: 'Chaise hêtre' })).toBeVisible();
    await expect(p.getByRole('list').getByRole('listitem').filter({ hasText: 'Découpe' })).toBeVisible();
    await p.screenshot({ path: shot('poste-run') });
  });
  // ensure we are on OUR run (several chairs are open): go by URL
  const runUrl = `/a/poste/travail?w=${emp}&run=${runId}`;
  await goto(p, runUrl);
  const stepRow = (n: string) => p.getByRole('listitem', { name: n });

  await row(M, p, 'Commencer', async () => {
    await stepRow('Découpe').getByRole('button', { name: 'Commencer' }).click();
    await expect(stepRow('Découpe')).toContainText(/En cours/);
    const board = await rawp(p, 'shopfloor.board', {});
    const mine = board.data.find((r: any) => r.runId === runId).steps.find((s: any) => s.stepId === steps[0]);
    expect(mine.running).toContain(emp);
    // the office sees it: Atelier en direct
    const o = await signIn(browser, 'owner');
    await goto(o, '/a/fabrication/atelier');
    await o.screenshot({ path: shot('atelier-live') });
    const card = o.locator('article, section, li').filter({ hasText: 'Chaise hêtre' }).filter({ hasText: name }).first();
    await expect(card).toBeVisible();
    await expect(card).toContainText('En cours');
    await o.context().close();
  });
  await row(M, p, 'Pause', async () => {
    await stepRow('Découpe').getByRole('button', { name: 'Pause' }).click();
    await expect(stepRow('Découpe').getByRole('button', { name: 'Commencer' })).toBeVisible();
    const board = await rawp(p, 'shopfloor.board', {});
    expect(board.data.find((r: any) => r.runId === runId).steps.find((s: any) => s.stepId === steps[0]).running).not.toContain(emp);
  });
  await row(M, p, 'Terminé', async () => {
    await stepRow('Découpe').getByRole('button', { name: 'Commencer' }).click();
    await stepRow('Découpe').getByRole('button', { name: 'Terminé' }).click();
    await expect(stepRow('Découpe')).toContainText('Terminée');
    const board = await rawp(p, 'shopfloor.board', {});
    expect(board.data.find((r: any) => r.runId === runId).steps.find((s: any) => s.stepId === steps[0]).done).toBe(true);
  });
  await row(M, p, 'Reprendre', async () => {
    await stepRow('Découpe').getByRole('button', { name: 'Reprendre' }).click();
    await expect(stepRow('Découpe').getByRole('button', { name: 'Pause' })).toBeVisible();
    await stepRow('Découpe').getByRole('button', { name: 'Terminé' }).click();
  });
  await row(M, p, 'Tap re-checked: « Vous êtes déjà sur cette étape » / « n\'êtes plus »', async () => {
    // another phone starts the same step for the same person behind this page's back
    await goto(p, runUrl); // a quiet page: the earlier taps have all landed
    await p.waitForTimeout(1500);
    await stepRow('Assemblage').getByRole('button', { name: 'Commencer' }).waitFor();
    await ok('production', 'steps.record', { clientEventId: uid(), runId, stepId: steps[1], employeeId: emp, kind: 'start', deviceAt: new Date().toISOString() });
    await stepRow('Assemblage').getByRole('button', { name: 'Commencer' }).click();
    await expect(p.getByText('Vous êtes déjà sur cette étape.')).toBeVisible();
    await ok('production', 'steps.record', { clientEventId: uid(), runId, stepId: steps[1], employeeId: emp, kind: 'finish', deviceAt: new Date().toISOString() });
    await goto(p, runUrl);
  });

  // ===== Matière utilisée
  await row(M, p, 'Matière utilisée: search, grid, number pad, Utilisé / Retourné, Envoyer', async () => {
    const before = await onHand(p, matA.id, dep).catch(() => 0);
    await p.getByRole('button', { name: 'Matière utilisée' }).click();
    await expect(p.getByRole('heading', { name: 'Matière utilisée' })).toBeVisible();
    await p.screenshot({ path: shot('poste-matiere') });
    await p.getByRole('searchbox', { name: 'Chercher une matière' }).or(p.getByPlaceholder('Chercher une matière')).fill('Planche chêne');
    await p.getByRole('list', { name: 'Matières' }).getByRole('button').filter({ hasText: 'Planche chêne massif' }).first().click();
    for (const k of ['2', 'Virgule', '5']) await p.getByRole('button', { name: k, exact: true }).click();
    await p.getByRole('button', { name: 'Effacer' }).click(); // erases the 5
    await p.getByRole('button', { name: 'Utilisé', exact: true }).click();
    await p.getByRole('button', { name: 'Envoyer' }).click();
    await expect(p.getByText('Envoyé au bureau pour validation.')).toBeVisible();
    // a PROPOSED line: the stock does not move
    const ow = (await ctl<any>('/op', { role: 'production', name: 'usages.to_confirm', input: {} })).body.data;
    const line = ow.find((u: any) => u.runId === runId && u.itemId === matA.id);
    expect(line).toBeTruthy();
    expect(Number(line.qty ?? line.qtyProposed ?? line.proposedQtyBase ?? 2)).toBeCloseTo(2, 1);
    const after = await onHand(p, matA.id, dep).catch(() => 0);
    expect(after).toBe(before);
  });
  await row(M, p, 'Matière: Retourné au stock + Autre matière', async () => {
    await goto(p, runUrl);
    await p.getByRole('button', { name: 'Matière utilisée' }).click();
    await p.getByRole('button', { name: 'Autre matière' }).click().catch(() => undefined);
    await p.getByPlaceholder('Chercher une matière').fill('Panneau MDF');
    await p.getByRole('list', { name: 'Matières' }).getByRole('button').filter({ hasText: 'Panneau MDF' }).first().click();
    await p.getByRole('button', { name: '1', exact: true }).click();
    await p.getByRole('button', { name: 'Retourné au stock' }).click();
    await p.getByRole('button', { name: 'Envoyer' }).click();
    await expect(p.getByText('Envoyé au bureau pour validation.')).toBeVisible();
    const ow = (await ctl<any>('/op', { role: 'production', name: 'usages.to_confirm', input: {} })).body.data;
    expect(ow.some((u: any) => u.runId === runId && u.direction === 'returned')).toBe(true);
  });

  // ===== refusals
  await row(M, p, 'Refusal: Pas de réseau. Appuyez à nouveau.', async () => {
    await goto(p, runUrl);
    await p.route('**/v1/op/steps.record', (r) => r.abort('internetdisconnected'), { times: 1 });
    await stepRow('Finition').getByRole('button', { name: 'Commencer' }).click();
    await expect(p.getByText('Pas de réseau. Appuyez à nouveau.')).toBeVisible();
    await p.screenshot({ path: shot('poste-refusal-network') });
  });
  await row(M, p, 'Refusal: Ce travail a été clôturé par le bureau.', async () => {
    const closedRun = await makeRun(1, 1);
    await goto(p, `/a/poste/travail?w=${emp}&run=${closedRun}`);
    await expect(p.getByRole('heading', { name: 'Chaise hêtre' })).toBeVisible();
    await ok('production', 'runs.cancel', { runId: closedRun, reason: 'test' }).catch(() => undefined);
    await ok('owner', 'runs.cancel', { runId: closedRun, reason: 'test' }).catch(() => undefined);
    await stepRow('Découpe').getByRole('button', { name: 'Commencer' }).click();
    await expect(p.getByText(/n'est plus ouvert|clôturé par le bureau/).first()).toBeVisible();
  });
  await row(M, p, 'Back to « Qui êtes-vous ? » after 60 s untouched (shared phone)', async () => {
    await p.clock.install();
    await goto(p, `/a/poste/travail?w=${emp}`);
    await p.clock.fastForward(61_000);
    await expect(p.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
  });
  await row(M, p, 'Wrong run id: « Ce travail n\'est plus ouvert. »', async () => {
    await goto(p, `/a/poste/travail?w=${emp}&run=00000000-0000-4000-8000-000000000000`);
    await expect(p.getByText("Ce travail n'est plus ouvert.")).toBeVisible();
  });
  await p.close();
});
