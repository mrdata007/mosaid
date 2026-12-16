import { randomUUID } from 'node:crypto';
import { AgentPreview, z } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing } from '../../../db/test/fixtures/invoicing.js';
import { decideAction } from '../../src/agent/decide.js';
import { AgentMessage, claimTurn, runTurn } from '../../src/agent/loop.js';
import { agentTools } from '../../src/agent/routes.js';
import { aiChannel } from '../../src/ai/channel.js';
import type { ExecDeps } from '../../src/executor.js';
import { fakeSessions, poolFor } from '../helpers.js';

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); }, 600_000);
afterAll(async () => { await db?.db.close(); });

const fr = 'Prépare un brouillon de réception pour tout le reliquat de cette commande fournisseur.';
const cases = [
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'حضّر مسودة استلام لجميع الكميات المتبقية من طلب الشراء هذا.', expected: 'executed' },
  { lang: 'ary', message: 'صاوب ليا مسودة استلام لكاع الكميات اللي بقاو من هاد طلب الشراء.', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('full remaining receipt $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic receipt ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  const { wood, screw, piece, box, warehouse } = c.cat;
  const supplier = c.p.supplier;
  await db.asAdmin(async q => {
    await q(`UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1`, [companyId]);
    await q(`UPDATE items SET item_type='stockable', active=true, tracks_batches=false
      WHERE company_id=$1 AND id IN ($2,$3)`, [companyId, wood, screw]);
  });
  const [order] = await db.asUser(c.as('achats'), q => q<{ id: string }>(
    'SELECT app.create_purchase_order_once($1,$2,$3::jsonb,NULL,NULL) AS id', [randomUUID(), supplier, JSON.stringify([
      { item_id: wood, unit_id: piece, qty: 4, unit_price_centimes: 1200, vat_rate_bp: 2000 },
      { item_id: screw, unit_id: box, qty: 1, unit_price_centimes: 6000, vat_rate_bp: 2000 },
    ])]));
  const po = order!.id;
  await db.asUser(c.as('achats'), q => q('SELECT app.send_purchase_order($1)', [po]));
  const [first, second] = await db.asAdmin(q => q<{ id: string }>(
    'SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1 ORDER BY position', [po]));
  const manualDraft = async () => {
    const [draft] = await db.asUser(c.as('magasin'), q => q<{ id: string }>(
      'SELECT app.draft_receipt($1,$2,NULL,NULL,$3::jsonb,$4) AS id', [randomUUID(), supplier,
        JSON.stringify([{ item_id: wood, unit_id: piece, qty: 1, po_line_id: first!.id }]), po]));
    return draft!.id;
  };
  // One order has already received a piece. Preserve this prior movement and
  // draft only the remaining three pieces plus one box converted to base units.
  const partial = lang === 'fr' && expected === 'executed';
  if (partial) {
    const previous = await manualDraft();
    await db.asUser(c.as('admin'), q => q('SELECT app.post_receipt($1)', [previous]));
  }
  const movements = () => db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1 ORDER BY seq', [companyId]));
  const before = await movements();
  const drafts = () => db.asAdmin(q => q(`SELECT id, number, year, posted_by, posted_at, drafted_by,
    supplier_id, purchase_order_id, location_id FROM receipts WHERE company_id=$1 AND status='draft'`, [companyId]));
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: { app: 'achats', action: 'bons', recordId: po },
  });
  const tools = agentTools(exec);
  const signal = AbortSignal.timeout(60_000);
  const proposal = z.strictObject({ id: z.uuid(), preview: AgentPreview });
  const actions: z.output<typeof proposal>[] = [];
  const results: unknown[] = [];
  const asks: unknown[] = [];
  await aiChannel(async () => {
    const claim = await claimTurn(exec, token, input);
    await runTurn(exec, token, input, claim, tools, async (workflow, _system, text, schema) => {
      asks.push([workflow, text]);
      return schema.parse({ outcome: 'approval_required' });
    }, signal, (event, data) => {
      if (event === 'proposal') actions.push(proposal.parse(data));
      if (event === 'result') results.push({ state: data.state, code: data.code });
    });
  })();
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  const qty = partial ? 3 : 4;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'receipt', change: 'create', id: null })]);
  expect(action.preview.amounts).toEqual([]);
  expect(action.preview.diff.map(d => d.after)).toEqual(['WOOD · Planche bois × ' + qty + ' piece', 'SCREW · Vis × 100 piece']);
  expect(await drafts()).toEqual([]);
  const competing = expected === 'stale' ? await manualDraft() : undefined;
  const result = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(result.state).toBe(expected);
  expect(await movements()).toEqual(before);
  expect(await db.asAdmin(q => q(`SELECT id FROM receipts WHERE company_id=$1 AND status='posted'`, [companyId])))
    .toHaveLength(partial ? 1 : 0);
  if (expected !== 'executed') {
    expect(result.resultRefs).toEqual([]);
    expect(await drafts()).toEqual(competing ? [expect.objectContaining({ id: competing, drafted_by: userIds.magasin })] : []);
    return;
  }
  expect(result.resultRefs).toEqual([{ type: 'receipt', id: expect.any(String) }]);
  const id = result.resultRefs[0]!.id;
  expect(await drafts()).toEqual([{
    id, number: null, year: null, posted_by: null, posted_at: null, drafted_by: userIds.owner,
    supplier_id: supplier, purchase_order_id: po, location_id: warehouse,
  }]);
  const unpriced = { unit_id: piece, line_total_centimes: null, vat_centimes: null, stock_movement_id: null };
  expect(await db.asAdmin(q => q(`SELECT item_id, po_line_id, unit_id, qty::text, qty_base::text,
    line_total_centimes, vat_centimes, stock_movement_id FROM receipt_lines WHERE receipt_id=$1 ORDER BY position`, [id])))
    .toEqual([
      { ...unpriced, item_id: wood, po_line_id: first!.id, qty: qty + '.000', qty_base: qty + '.000' },
      { ...unpriced, item_id: screw, po_line_id: second!.id, qty: '100.000', qty_base: '100.000' },
    ]);
}, 90_000);
