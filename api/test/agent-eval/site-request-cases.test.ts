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

const fr = 'Prépare une demande de matériel pour ce chantier, 2 unités de l’article S1';
const cases = [
  { lang: 'ar', message: fr, expected: 'blocked' },
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'حضّر طلب مواد لهذا الورش، 2 وحدات من المادة S1', expected: 'executed' },
  { lang: 'ary', message: 'صاوب ليا طلب مواد لهاد الورش 2 وحدات ديال المادة S1', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
  { lang: 'fr', message: fr, expected: 'during-write' },
];

it.each(cases)('site request $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic site ' + lang + ' ' + expected);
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
  const [site] = await db.asUser(c.as('owner'), q => q<{ id: string }>(
    "SELECT app.create_chantier_once($1, NULL, 'Site A', NULL, '{}'::jsonb, 'direct', NULL) AS id", [randomUUID()]));
  const projectId = site!.id;
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: { app: 'chantiers', action: 'chantiers', recordId: projectId },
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
    expect(await db.asAdmin(q => q('SELECT id FROM site_requests WHERE company_id=$1', [companyId]))).toEqual([]);
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'site_request', change: 'create', id: null })]);
  expect(action.preview.diff.map(d => d.after)).toEqual(['Site A', 'S1 · S1', expect.stringMatching(/^2 /)]);
  const requests = () => db.asAdmin(q => q('SELECT id, project_id, asked_by, status, purchase_order_id, transfer_ids FROM site_requests WHERE company_id=$1', [companyId]));
  expect(await requests()).toEqual([]);
  if (expected === 'stale') {
    await db.asAdmin(q => q("UPDATE items SET name='Autre' WHERE id=$1 AND company_id=$2", [item!.id, companyId]));
  }
  if (expected === 'during-write') {
    // Simulate a change visible only after the last pre-write catalogue read.
    await db.asAdmin(async q => {
      await q(`CREATE FUNCTION public.test_deactivate_site_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp AS $test$
        BEGIN
          UPDATE public.items SET active=false WHERE company_id=NEW.company_id AND id=NEW.item_id;
          RETURN NEW;
        END $test$`);
      await q(`CREATE TRIGGER test_deactivate_site_item AFTER INSERT ON public.site_request_lines
        FOR EACH ROW WHEN (NEW.company_id = '${z.uuid().parse(companyId)}'::uuid)
        EXECUTE FUNCTION public.test_deactivate_site_item()`);
    });
  }
  const decide = () => decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  let decision;
  try {
    decision = await decide();
  } finally {
    if (expected === 'during-write') {
      await db.asAdmin(async q => {
        await q('DROP TRIGGER test_deactivate_site_item ON public.site_request_lines');
        await q('DROP FUNCTION public.test_deactivate_site_item()');
      });
    }
  }
  expect(decision.state).toBe(expected === 'during-write' ? 'stale' : expected);
  expect(await db.asAdmin(q => q('SELECT id FROM purchase_orders WHERE company_id=$1', [companyId]))).toEqual([]);
  expect(await db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1', [companyId]))).toEqual([]);
  if (expected !== 'executed') {
    expect(await requests()).toEqual([]);
    return;
  }
  expect(decision.resultRefs).toEqual([{ type: 'site_request', id: expect.any(String) }]);
  const id = decision.resultRefs[0]!.id;
  expect(await requests()).toEqual([{ id, project_id: projectId, asked_by: userIds.owner,
    status: 'demande', purchase_order_id: null, transfer_ids: [] }]);
  expect(await db.asAdmin(q => q('SELECT item_id, unit_id, qty::int FROM site_request_lines WHERE company_id=$1 AND request_id=$2',
    [companyId, id]))).toEqual([{ item_id: item!.id, unit_id: c.cat.piece, qty: 2 }]);
}, 90_000);
