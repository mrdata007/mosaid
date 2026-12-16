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

const fr = 'Prépare une demande de prix pour ce fournisseur avec 2 S1 à 15,50 DH HT par unité TVA 20%.';
const cases = [
  { lang: 'ar', message: fr, expected: 'blocked' },
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'حضّر مسودة طلب شراء لهذا المورد فيها 2 من S1 بسعر 15,50 درهم للوحدة دون الضريبة وضريبة القيمة المضافة 20%.', expected: 'executed' },
  { lang: 'ary', message: 'صاوب ليا مسودة طلب شراء لهاد المورد فيها 2 ديال S1 بثمن 15,50 درهم للوحدة HT TVA 20%.', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('supplier draft $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic purchase ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  const [item] = await db.asAdmin(async q => {
    await q(`UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28',
      prices_include_vat=false WHERE id=$1`, [companyId]);
    return q<{ id: string }>(`INSERT INTO items(company_id, code, name, photo_path, base_unit_id, item_type)
      VALUES ($1, 'S1', $3, 'test/item.jpg', $2, 'stockable') RETURNING id`, [companyId, c.cat.piece, expected === 'blocked' ? 'LotRB٢' : 'S1']);
  });
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: { app: 'achats', action: 'fournisseurs', recordId: c.p.supplier },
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
  if (expected === 'blocked') {
    expect(results).toEqual([{ state: 'blocked', code: 'invalid_input' }]);
    expect(actions).toEqual([]);
    expect(asks).toEqual([]);
    expect(await db.asAdmin(q => q('SELECT id FROM purchase_orders WHERE company_id=$1', [companyId]))).toEqual([]);
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'purchase_order', change: 'create', id: null })]);
  expect(action.preview.amounts.map(a => [a.currency, a.centimes])).toEqual([['MAD', 3100], ['MAD', 620], ['MAD', 3720]]);
  const orders = () => db.asAdmin(q => q(`SELECT id, supplier_id, created_by, status, number, year, order_date, prices_include_vat
    FROM purchase_orders WHERE company_id=$1`, [companyId]));
  expect(await orders()).toEqual([]);
  if (expected === 'stale') {
    await db.asUser(c.as('owner'), q => q('SELECT app.set_company_prices_include_vat(true)'));
  }
  const decision = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(decision.state).toBe(expected);
  expect(await db.asAdmin(q => q('SELECT id FROM receipts WHERE company_id=$1', [companyId]))).toEqual([]);
  expect(await db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1', [companyId]))).toEqual([]);
  if (expected !== 'executed') {
    expect(await orders()).toEqual([]);
    return;
  }
  expect(decision.resultRefs).toEqual([{ type: 'purchase_order', id: expect.any(String) }]);
  const id = decision.resultRefs[0]!.id;
  expect(await orders()).toEqual([{
    id, supplier_id: c.p.supplier, created_by: userIds.owner, status: 'draft',
    number: null, year: null, order_date: null, prices_include_vat: false,
  }]);
  expect(await db.asAdmin(q => q(`SELECT item_id, unit_id, qty::text, unit_price_centimes::int,
    vat_rate_bp, line_total_centimes::int, vat_centimes::int FROM purchase_order_lines
    WHERE company_id=$1 AND purchase_order_id=$2`, [companyId, id]))).toEqual([{
    item_id: item!.id, unit_id: c.cat.piece, qty: '2.000', unit_price_centimes: 1550,
    vat_rate_bp: 2000, line_total_centimes: 3720, vat_centimes: 620,
  }]);
}, 90_000);
