import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as contract from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { Db } from '../../db/src/db.js';
import { loadNoticeTags } from '../../knowledge/src/notice-tags.js';
import { NO_USAGE } from '../src/ai/client.js';
import { singleConnectionPool, type DbPool } from '../src/db.js';
import { runBatch, runOp, type ExecDeps } from '../src/executor.js';
import { runFinanceWorker } from '../src/finance/worker.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { FakeDocReader } from '../src/inbox/reader.js';
import { ModelDocReader } from '../src/inbox/model-reader.js';
import { diskStore } from '../src/files/store.js';
import { dbReaderStore } from '../src/notice-reader/store.js';
import { runNoticeReader } from '../src/notice-reader/worker.js';
import { runReadTool, type ToolDeps } from '../src/mcp/run.js';
import { DRAFT_TOOL_OPS, MCP_INTERNAL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { registerOp, REGISTRY } from '../src/registry/index.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { fakeSessions, poolFor } from './helpers.js';
import { MCP } from './mcp-helpers.js';

const prefixes = ['payroll.', 'payslips.', 'pay_runs.', 'salary_advances.'];
const privateOps = (names: readonly string[]) => names.filter((name) => prefixes.some((prefix) => name.startsWith(prefix)));

it('pins the payroll namespaces and excludes them from every model-facing operation list', () => {
  expect(contract.PAYROLL_OP_PREFIXES).toEqual(prefixes);
  for (const mapping of [TOOL_OPS, READ_TOOL_OPS, DRAFT_TOOL_OPS]) {
    expect(privateOps([...Object.keys(mapping), ...Object.values(mapping).flat()])).toEqual([]);
  }
  expect(privateOps([...MCP_INTERNAL_OPS, ...VOICE_TOOLS, ...VOICE_TOOLS.flatMap((tool) => [...READ_TOOL_OPS[tool]])])).toEqual([]);
});

const schema = contract.z.strictObject({});
const channel = registerOp(contract.defineOp({ name: 'test.channel', input: schema, output: contract.z.boolean() }), {
  sql: "SELECT current_setting('app.ai_channel', true) IS NOT DISTINCT FROM '1' AS marked",
  params: () => [], guard: 'member', map: (rows) => rows[0]?.marked === true,
});
const entries = prefixes.map((prefix) => registerOp(contract.defineOp({
  name: prefix + 'probe', input: schema, output: contract.z.boolean(),
}), { sql: 'SELECT true AS ok', params: () => [], guard: 'member', map: (rows) => rows[0]?.ok === true }));

it('marks the actual finance, inbox and public notice worker queries before they read their queues', async () => {
  let marked = false;
  let timeoutOverridden = false;
  const calls = new Set<string>();
  const recordingDb: Db = {
    async exec() {}, async close() {},
    async query<T>(sql: string) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        marked = false;
        timeoutOverridden = false;
      }
      if (sql.startsWith('SET LOCAL statement_timeout')) timeoutOverridden = true;
      if (sql === "SET LOCAL app.ai_channel = '1'") marked = true;
      const name = sql.match(/\b((?:finance|intake|notice_reader)\.\w+)\(/)?.[1];
      if (name) {
        expect(marked, name).toBe(true);
        if (name.startsWith('notice_reader.')) expect(timeoutOverridden).toBe(false);
        calls.add(name);
      }
      const rows = name === 'finance.tz_ok' ? [{ ok: true }] : [];
      return rows as T[];
    },
  };
  const pool = singleConnectionPool(recordingDb);
  await runFinanceWorker({ pool, mode: 'test', kind: 'both', checkNodeTz: () => true });
  // An empty queue never opens a file or calls a provider.
  await runInboxOnce({ pool, files: diskStore('unused-empty-queue'), masterKey: null, reader: new FakeDocReader() });
  await dbReaderStore(recordingDb).claim(1);
  expect([...calls].sort()).toEqual(['finance.next_runs', 'finance.tz_ok', 'intake.next_jobs_for', 'notice_reader.claim']);
  expect(marked).toBe(false);
});

describe('AI database transactions and the company payroll switch', () => {
  let t: TestDb;
  let c: SeededCompany;
  let pool: DbPool;
  let exec: ExecDeps;
  let tools: ToolDeps;
  beforeAll(async () => {
    t = await createTestDb();
    c = await seedCompany(t, 'Essai confidentialité');
    pool = poolFor(t, 1);
    const sessions = fakeSessions({ owner: { userId: c.userIds.owner, companyId: c.companyId, deviceId: c.deviceId } });
    exec = { pool, sessions, now: () => new Date() };
    tools = {
      pool, mcp: MCP, now: exec.now, registry: new Map([channel, ...entries].map((entry) => [entry.op.name, entry])),
      host: { sessions: () => sessions, webBase: 'https://example.invalid' },
      audit: { begin: async () => ({ callId: '1', limited: null }), end: async () => true },
    };
  }, 240_000);
  afterAll(async () => {
    await pool?.end();
    await t?.db.close();
  });

  it('keeps direct personal-pay reads out of the SQL functions used by the three background workers', async () => {
    const functions = await t.asAdmin((q) => q<{ name: string; body: string }>(
      `SELECT n.nspname || '.' || p.proname AS name, p.prosrc AS body
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('finance', 'intake', 'notice_reader') AND p.prokind = 'f'`));
    expect(new Set(functions.map(({ name }) => name.split('.')[0]))).toEqual(new Set(['finance', 'intake', 'notice_reader']));
    const payTables = /\b(?:employee_pay_(?:terms|facts)|salary_advances|pay_runs|pay_run_(?:employees|payments)|payslips|payslip_lines|payslip_mentions|pay_adjustments_due|pay_declarations|payroll_access_log)\b/i;
    for (const { name, body } of functions) expect(body, name).not.toMatch(payTables);
  });

  it('marks a hosted read as AI in its own transaction and clears the marker before the next personal read', async () => {
    const result = await runReadTool(tools, { token: 'owner', clientId: 'test', scopes: ['mosaid.read'] },
      'test_read', [channel.op.name], {}, async (call) => {
        const marked = await call(channel.op.name, {});
        return { text: 'probe', structured: { marked }, rows: 1 };
      });
    expect(result.structuredContent).toEqual({ marked: true });
    expect(await runOp(exec, channel, 'owner', {})).toBe(false);
  });

  it('inherits the marker inside inbox and notice callbacks while a concurrent personal read stays unmarked', async () => {
    // Neither injected callback opts in. Both use the same one-connection pool as the personal read.
    const read = () => runOp({ ...exec, aiChannel: false }, channel, 'owner', {});
    const inbox = new ModelDocReader({
      async complete(req) {
        expect(await read()).toBe(true);
        return { model: req.model, stopReason: 'end_turn', usage: NO_USAGE, text: '{"doc_type":"other"}' };
      },
    });
    const [receipt, notice, personal] = await Promise.all([
      inbox.read([{ mime: 'image/png', bytes: Buffer.from('synthetic page'), sha256: '1'.repeat(64) }]),
      runNoticeReader({
        store: { ...dbReaderStore(t.db), tzOk: async () => (await read()) === true, claim: async () => [] },
        tags: loadNoticeTags(fileURLToPath(new URL('../../knowledge/', import.meta.url))),
        client: null, dryRun: true, limit: 1, nodeTz: () => true, log() {}, alert() {},
      }),
      read(),
    ]);
    expect(receipt.reading.class).toBe('other');
    expect(notice.started).toBe(true);
    expect(personal).toBe(false);
    expect(await read()).toBe(false);
  });

  it('checks the switch before each payroll operation, including reads inside another batch', async () => {
    // 0972: a Marches company has payroll from its plan; the owner switches it off to start from "off" (was the default).
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId },
      (q) => q('SELECT app.set_payroll_enabled(false)'));
    for (const entry of entries) {
      await expect(runOp(exec, entry, 'owner', {})).rejects.toThrow('forbidden_role');
      await expect(runBatch(exec, 'owner', { name: 'test.batch', stepUp: false, shop: false }, {},
        (tx) => tx.run(entry, {}), { commit: false, allowEntry: () => true })).rejects.toThrow('forbidden_role');
    }
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId },
      (q) => q('SELECT app.set_payroll_enabled(true)'));
    try {
      const permissions = REGISTRY.get('me.permissions')!;
      expect(await runOp(exec, permissions, 'owner', {})).toContain('payroll.view');
      const advertised = await runOp({ ...exec, aiChannel: true }, permissions, 'owner', {});
      expect(privateOps(advertised as string[])).toEqual([]);
      for (const entry of entries) {
        expect(await runOp(exec, entry, 'owner', {})).toBe(true);
        await expect(runOp({ ...exec, aiChannel: true }, entry, 'owner', {})).rejects.toThrow('forbidden_role');
      }
      expect(await runOp(exec, channel, 'owner', {})).toBe(false);
    } finally {
      await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId },
        (q) => q('SELECT app.set_payroll_enabled(false)'));
    }
  });
});
