import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await db.db.exec(await readFile(new URL('./fixtures/credit-metering.sql', import.meta.url), 'utf8'));
}, 600_000);
afterAll(async () => { await db?.db.close(); });

it('keeps legacy tier keys, removes new setup fees and sets login limits', async () => {
  const rows = await db.asAdmin(q => q('SELECT code,max_logins,setup_fee_dh FROM plan_tiers ORDER BY code'));
  expect(rows).toEqual([
    { code: 'atelier', max_logins: 2, setup_fee_dh: 0 },
    { code: 'marches', max_logins: null, setup_fee_dh: 0 },
    { code: 'pro', max_logins: 8, setup_fee_dh: 0 },
  ]);
});

it('accepts only six or twelve prepaid months for bank transfer', async () => {
  const c = await seedInvoicing(db, 'Cycles');
  const save = (cycle: string, method: string, months: number) => db.asAdmin(q => q(
    'INSERT INTO app.tenant_subscriptions VALUES ($1,$2,$3,$4) ON CONFLICT (company_id) DO UPDATE SET billing_cycle=$2,payment_method=$3,prepaid_months=$4',
    [c.co.companyId, cycle, method, months]));
  await expect(save('monthly','virement',1)).rejects.toThrow();
  await expect(save('monthly','virement',3)).rejects.toThrow();
  await save('monthly','cmi',1);
  await save('monthly','virement',6);
  await save('annual','virement',12);
});

it('charges one logical turn and retains costs on both attempts without prompt content', async () => {
  const c = await seedInvoicing(db, 'Ledger');
  const turn = randomUUID();
  const record = () => db.asAdmin(q => q(`INSERT INTO ai_usage(company_id,user_id,text_turn_id,task,model,input_tokens,
    cache_read_tokens,output_tokens,thoughts_tokens,cost_micro_usd,outcome)
    VALUES ($1,$2,$3,'text_chat','gemini-4-hydrogen',400,800,340,300,
      app._ai_cost_micro('gemini-4-hydrogen',400,340,0,800),'ok')`, [c.co.companyId,c.co.userIds.owner,turn]));
  await record();
  await record();
  const rows = await db.asAdmin(q => q(`SELECT sum(credits_deducted)::int AS units,sum(actual_usd_cost_micro_usd)::int AS cost,
    max(prompt_tokens)::int AS prompt,max(thoughts_tokens)::int AS thoughts FROM app.ai_credit_ledger WHERE company_id=$1`, [c.co.companyId]));
  expect(rows).toEqual([{ units: 1, cost: 6420, prompt: 1200, thoughts: 300 }]);
  await expect(db.asUser(c.as('owner'), q => q('SELECT * FROM app.ai_credit_ledger'))).rejects.toThrow();
});
