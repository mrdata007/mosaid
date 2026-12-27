// node-pg (production) returns bigint / numeric columns as JS strings; PGlite (most tests) returns
// numbers. An op whose TOP-LEVEL result column is bigint / numeric must convert it in its `map`, or the
// contract check fails on the real server only (output_mismatch -> 500). Values inside json / json_agg
// are JSON numbers on both and are safe.
// This test PREPAREs the SQL of every registry op (nothing runs) and reads the result column types
// (pg_prepared_statements.result_types). The list below was reviewed on 2026-11-21 (Postgres 16): each
// op's map converts those columns with Number(). A new op on the list -> check its map, then add it here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

const REVIEWED = [
  'ai.budget',
  'ai_tool_calls.list',
  // W5-3 (1202): total_open_centimes, unpaused_open_centimes, on_account_centimes (bigint), mapped with int().
  'collection.queue',
  // 1601: amount_centimes per refund (bigint), mapped with int() = Number().
  'customer_refunds.list',
  'customers.credit_check',
  'customers.exposure',
  'holdbacks.list',
  'issued.document_reserved',
  'items.list',
  'payables.aging',
  // Payroll C4 (0958): gross / net to pay / employer totals per run (bigint), mapped with int() = Number().
  'payroll.runs_list',
  'price_lists.preview',
  'projects.cost_lines',
  'projects.journal',
  'receivables.aging',
  // 1628: message numbers and unread counts (bigint), mapped with int() = Number().
  'team_chat.list',
  'team_chat.monitor_list',
  'team_chat.monitor_thread',
  'team_chat.state',
  'team_chat.thread',
  'team_chat.work',
  'tender_lines.price_from_calc',
  'tender_lines.price_from_estimate',
  'tenders.aggregate',
  'text_chat.finish',
  'voice.status',
  'voice_chat.finish',
];

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

describe('top-level bigint / numeric result columns', () => {
  it('maps a cheque reservation returned as a PostgreSQL bigint string to exact centimes', () => {
    const op = REGISTRY.get('issued.document_reserved');
    expect(op?.map?.([{ reserved: '120000' }])).toEqual({ reservedCentimes: 120000 });
  });

  it('only the reviewed ops return them, and each of those has a map', async () => {
    const found: string[] = [];
    const unprepared: string[] = [];
    for (const m of [REGISTRY, INTERNAL_REGISTRY]) {
      for (const [name, e] of m) {
        try {
          await t.db.query(`PREPARE p_types AS ${e.sql}`);
          const r = await t.db.query<{ types: string }>(`SELECT result_types::text AS types FROM pg_prepared_statements WHERE name = 'p_types'`);
          if (/bigint|numeric/.test(r[0]?.types ?? '')) {
            found.push(name);
            expect(e.map, `${name} returns a bigint / numeric column without a map`).toBeTypeOf('function');
          }
        } catch (err) {
          unprepared.push(`${name}: ${(err as Error).message}`);
        } finally {
          await t.db.exec('DEALLOCATE ALL');
        }
      }
    }
    expect(unprepared).toEqual([]);
    expect(found.sort()).toEqual(REVIEWED);
  }, 120_000);
});
