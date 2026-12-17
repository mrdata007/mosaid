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

const fr = 'Prépare un brouillon de facture fournisseur à partir de ce document';
const cases = [
  { lang: 'fr', message: fr, expected: 'executed', role: 'achats' as const },
  { lang: 'fr', message: fr, expected: 'executed', role: 'finance' as const },
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'حضّر مسودة فاتورة المورد من هذه الوثيقة', expected: 'executed' },
  { lang: 'ary', message: 'صاوب ليا مسودة فاتورة ديال المورد من هاد الورقة', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('full remaining inbox bill (%#) $lang — $expected', async ({ lang, message, expected, role }) => {
  const c = await seedInvoicing(db, 'Synthetic inbox bill ' + lang + ' ' + expected + ' ' + (role ?? 'owner'));
  const { companyId, deviceId, userIds } = c.co;
  const id = randomUUID();
  const file = randomUUID();
  const reading = {
    class: 'supplier_invoice',
    fields: { partnerName: 'Atlas', partnerIce: '000000000000003', reference: 'INV-123',
      documentDate: '2026-11-01', htCentimes: 10000, totalCentimes: 12000, vatCentimes: 2000 },
    confidence: { reference: 0.97, documentDate: 0.95, totalCentimes: 0.99 },
    lines: [{ description: 'PRIVATE', qty: 1, htCentimes: 10000, unitHtCentimes: 10000, totalCentimes: 12000, vatRateBp: 2000 }],
  };
  await db.asAdmin(async q => {
    await q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]);
    await q("INSERT INTO role_permissions (company_id,role_id,permission_code) SELECT r.company_id,r.id,tp.permission_code FROM company_roles r JOIN template_role_permissions tp ON tp.template_key=r.template_key AND tp.permission_code LIKE 'inbox.%' WHERE r.company_id=$1 ON CONFLICT DO NOTHING", [companyId]);
  });
  const [uploaded] = await db.asUser(c.as('rep'), async q => {
    const [key] = await q<{ key_id: string }>('SELECT key_id FROM app.inbox_upload_key(gen_random_uuid(), $1)', ['k1:' + 'A'.repeat(80)]);
    await q("SELECT app.register_inbox_file($1, 'image/jpeg', 1234, $2, $3::uuid)", [file, 'a'.repeat(64), key!.key_id]);
    return q<{ item: string }>('SELECT app.inbox_upload_once($1, ARRAY[$2::uuid], NULL) AS item', [id, file]);
  });
  const item = uploaded!.item;
  await db.asAdmin(async q => {
    await q('SET LOCAL ROLE app_auth');
    await q("SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')", [item]);
    await q('SELECT * FROM intake.next_jobs(50)');
    await q("SELECT intake.apply_reading($1, $2::jsonb, 'fake-reader', 10, 5, 0)", [item, JSON.stringify(reading)]);
  });
  // Finance needs an explicit draft grant. No AI log permission is added.
  if (role === 'finance') await db.asAdmin(q => q("INSERT INTO role_permissions(company_id,role_id,permission_code) SELECT company_id,id,'purchases.draft' FROM company_roles WHERE company_id=$1 AND template_key='finance' ON CONFLICT DO NOTHING", [companyId]));
  if (role) {
    const rows = await db.asUser(c.as(role), q => q("SELECT app.has_permission('ai_log.view') AS logs, (SELECT count(*)::int FROM ai_proposals WHERE source_ref=$1) AS visible", ['inbox:' + item]));
    expect(rows).toEqual([{ logs: false, visible: 0 }]);
  }
  const drafts = () => db.asAdmin(q => q('SELECT id, number, supplier_id, total_centimes::text AS total FROM supplier_invoices WHERE company_id=$1', [companyId]));
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds[role ?? 'owner'], companyId, deviceId } }),
  };
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: { app: 'inbox', action: 'boite', recordId: item },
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
  expect(action.preview.amounts.map(a => a.centimes)).toEqual([2000, 12000]);
  expect(JSON.stringify(action.preview)).not.toContain('PRIVATE');
  expect(await drafts()).toEqual([]);
  if (expected === 'stale') await db.asUser(c.as('owner'), q => q("SELECT app.inbox_reject($1)", [item]));
  const result = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(result.state).toBe(expected);
  if (expected !== 'executed') {
    expect(await drafts()).toEqual([]);
    return;
  }
  expect(await drafts()).toEqual([{ id: result.resultRefs[0]!.id, number: null, supplier_id: c.p.supplier, total: '12000' }]);
}, 120_000);
