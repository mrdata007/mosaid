import { randomUUID } from 'node:crypto';
import { MoneyEmailDraft, moneyReceivables } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { REGISTRY } from '../src/registry/index.js';
import { aiChannel } from '../src/ai/channel.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';

const from = 'finance@sender.test';
const to = 'client@recipient.test';
const sent: Record<string, unknown>[] = [];
const senders: Record<string, string> = {};
let onProvider: (() => Promise<void>) | undefined;
let code = 201;
let db: TestDb;
let co: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const review = '/v1/finance/review-email';
const send = '/v1/finance/send-email';
const post = (url: string, payload: object, role = 'owner') =>
  app.inject({ method: 'POST', url, headers: bearer(role), payload });

beforeAll(async () => {
  db = await createTestDb();
  co = await seedInvoicing(db, 'Finance fixture');
  const companyId = co.co.companyId;
  await db.db.query('UPDATE companies SET weekly_money_brief = true WHERE id = $1', [companyId]);
  await db.db.query('UPDATE company_legal_details SET email = $1 WHERE company_id = $2', [from, companyId]);
  await db.db.query("UPDATE customers SET email = $1, preferred_language='fr' WHERE id = $2", [to, co.p.customer]);
  pool = poolFor(db, 2);
  app = buildServer({
    db: pool,
    config: testConfig({
      mailUnsubscribeSecret: 'fixture-only'.repeat(4),
      mailPublicUrl: 'https://app.example.test',
      moneyEmailSenders: senders,
      recovery: { sms: null, email: {
        url: 'https://api.brevo.com/v3/smtp/email', key: 'fixture', authHeader: 'api-key', authValue: '{{key}}',
        body: '{"sender":{"email":"platform@example.test"},"bcc":[{"email":"copy@example.test"}]}',
        from: 'platform@example.test', format: 'json',
      } },
    }),
    sessions: mirrorSessions(async (_c, token) => ({
      userId: co.co.userIds[token === 'owner' ? 'owner' : 'office'], companyId,
      deviceId: co.co.deviceId, isShop: false, pinVerifiedAt: new Date(),
    })),
    moneyEmailFetch: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      const hook = onProvider;
      onProvider = undefined;
      await hook?.();
      if (!code) throw new Error('lost reply');
      return { ok: code === 201, status: code };
    },
  });
  await app.ready();
}, 300_000);
afterAll(async () => { await app?.close(); await pool?.end(); await db?.db.close(); });

async function list() {
  return db.asUser(co.as('owner'), async q => moneyReceivables.output.parse(
    (await q<{v: unknown}>('SELECT app.money_receivables(NULL) AS v'))[0]!.v));
}
async function openItem() {
  const invoiceId = await db.asUser(co.as('owner'), async q => (await q<{id: string}>(
    'SELECT app.add_customer_open_item_once(gen_random_uuid(), $1,$2,$3,app.today()-60,app.today()-5) AS id',
    [co.p.customer, randomUUID().slice(0, 8), 123456]))[0]!.id);
  const row = (await list()).rows.find(r => r.invoiceId === invoiceId)!;
  expect(row.action).toBe('allowed');
  return { invoiceId, revision: row.revision };
}

it('excludes delivery claims and their associated outbox and contact history from company copies', async () => {
  const schema = await catalog(db.db);
  const skipped = Object.values(skippedTables).flat();
  for (const table of ['app.money_email_claims', 'mail_outbox', 'collection_reminders', 'collection_reminder_invoices']) {
    expect(schema.has(table)).toBe(true);
    expect(skipped).toContain(table);
    expect(copyTables).not.toContain(table);
  }
});

it('reviews one proof, rejects tampering, stale recipients and non-owners, sends only once and logs the reviewed contact', async () => {
  for (const name of ['review','claim','finish']) expect(REGISTRY.has('money._email_' + name)).toBe(false);
  const item = await openItem();
  expect((await post(review, item)).statusCode).toBe(503);
  expect(sent).toHaveLength(0);
  senders[co.co.companyId] = from;
  expect((await post(review, item, 'office')).statusCode).toBe(403);
  // Fastify inject is a lazy thenable. Start and await it inside the AI scope.
  expect((await aiChannel(async () => await post(review, item))()).statusCode).toBe(403);
  await expect(db.asUser(co.as('owner'), async q => {
    await q("SELECT set_config('app.ai_channel', '1', true)");
    return q('SELECT app.money_email_review($1, $2)', [item.invoiceId, item.revision]);
  })).rejects.toThrow(/forbidden_role/);
  const preview = await post(review, item);
  expect(preview.statusCode, preview.body).toBe(200);
  const draft = MoneyEmailDraft.parse(preview.json());
  expect(draft).toMatchObject({ from, to, language: 'fr' });
  expect(draft.text).toContain('1234,56 DH');
  expect(sent).toHaveLength(0);
  const confirm = { ...item, approval: draft.approval, confirm: true };
  expect((await post(send, confirm, 'office')).statusCode).toBe(403);
  expect((await post(send, item)).statusCode).toBe(400);
  expect((await post(send, { ...confirm, to })).statusCode).toBe(400);
  expect((await post(send, { ...confirm, approval: '0'.repeat(64) })).statusCode).toBe(409);
  await db.db.query("UPDATE customers SET email='different@recipient.test' WHERE id=$1", [co.p.customer]);
  expect((await post(send, confirm)).statusCode).toBe(409);
  await db.db.query('UPDATE customers SET email=$1, email_optout_at=now() WHERE id=$2', [to, co.p.customer]);
  expect((await post(send, confirm)).statusCode).toBe(409);
  await db.db.query('UPDATE customers SET email_optout_at=NULL WHERE id=$1', [co.p.customer]);
  await db.db.query("UPDATE company_legal_details SET email='other@sender.test' WHERE company_id=$1", [co.co.companyId]);
  expect((await post(send, confirm)).statusCode).toBe(503);
  await db.db.query('UPDATE company_legal_details SET email=$1 WHERE company_id=$2', [from, co.co.companyId]);
  expect(sent).toHaveLength(0);
  let duplicateStatus = 0;
  onProvider = async () => { duplicateStatus = (await post(send, confirm)).statusCode; };
  const result = await post(send, confirm);
  expect(duplicateStatus).toBe(409);
  expect(result.json()).toEqual({ status: 'sent' });
  expect((await post(send, confirm)).statusCode).toBe(409);
  expect(sent).toEqual([{
    sender: { email: from }, to: [{ email: to }], subject: draft.subject, textContent: draft.text,
    headers: { 'List-Unsubscribe': expect.stringContaining('https://app.example.test/') },
  }]);
  expect((await list()).rows[0]?.lastContact?.channel).toBe('email');
  expect(await db.db.query(`SELECT r.sent_by, o.status, ri.open_centimes::text AS amount
    FROM collection_reminders r JOIN mail_outbox o ON o.id=r.outbox_id
    JOIN collection_reminder_invoices ri ON ri.reminder_id=r.id WHERE ri.invoice_id=$1`, [item.invoiceId]))
    .toEqual([{ sent_by: co.co.userIds.owner, status: 'sent', amount: '123456' }]);
}, 60_000);

it('uses Arabic for that recipient and never retries an uncertain POST or records it as contact', async () => {
  senders[co.co.companyId] = from;
  await db.db.query("UPDATE customers SET preferred_language='ar' WHERE id=$1", [co.p.customer]);
  const item = await openItem();
  const draft = MoneyEmailDraft.parse((await post(review, item)).json());
  expect(draft.text).toContain('1234,56 درهم');
  const confirm = { ...item, approval: draft.approval, confirm: true };
  const before = sent.length;
  code = 0;
  expect((await post(send, confirm)).json()).toEqual({ status: 'unknown' });
  expect((await post(send, confirm)).statusCode).toBe(409);
  expect(sent.length).toBe(before + 1);
  expect((await list()).rows.find(r => r.invoiceId === item.invoiceId)?.lastContact).toBeNull();
}, 60_000);

it('invalidates a reviewed message if a promise is recorded before approval', async () => {
  senders[co.co.companyId] = from;
  const item = await openItem();
  const draft = MoneyEmailDraft.parse((await post(review, item)).json());
  const before = sent.length;
  await db.asUser(co.as('owner'), q => q(
    "SELECT app.money_record_contact($1,$2,'call',app.today()+1,$3)",
    [item.invoiceId, item.revision, randomUUID()]));
  expect((await post(send, { ...item, approval: draft.approval, confirm: true })).statusCode).toBe(409);
  expect(sent.length).toBe(before);
}, 60_000);
