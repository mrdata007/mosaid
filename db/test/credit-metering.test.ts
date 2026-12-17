import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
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

it('grants prepaid credits once per admin event and rejects tenant grants', async () => {
  const c = await seedInvoicing(db, 'Pack');
  const event = randomUUID();
  const sql = 'SELECT app.admin_grant_credit_pack($1,$2,$3)::int AS bonus';
  const grant = (pack: string) => db.asAdmin(q => q(sql,[c.co.companyId,event,pack]));
  await expect(db.asUser(c.as('owner'),q => q(sql,[c.co.companyId,event,'pack_boost']))).rejects.toThrow();
  expect(await grant('pack_boost')).toEqual([{ bonus: 1000 }]);
  expect(await grant('pack_boost')).toEqual([{ bonus: 1000 }]);
  await expect(grant('pack_pro')).rejects.toThrow('invalid_event');
});

it('warns at the spend threshold, pauses at the hard cap and reopens on a pack', async () => {
  const c = await seedInvoicing(db, 'Spend');
  await db.asAdmin(q => q("UPDATE companies SET plan_state='active',plan_tier='pro' WHERE id=$1",[c.co.companyId]));
  const status = async () => (await db.asUser(c.as('owner'),q => q<{state: Record<string,unknown>}>(
    'SELECT app.ai_credits_status() AS state')))[0]!.state;
  const charge = (n: number) => db.asAdmin(q => q(`INSERT INTO ai_usage(company_id,user_id,task,model,input_tokens,
    output_tokens,cost_micro_usd,outcome) VALUES ($1,$2,'text_chat','gemini-4-hydrogen',1,1,$3,'ok')`,
    [c.co.companyId,c.co.userIds.owner,n]));
  expect(await status()).toMatchObject({ currentTier:'pro', baseCredits:5500, xhighAllowed:true });
  await charge(17_600_000);
  expect(await status()).toMatchObject({ usedCredits:1, pctUsed:80, throttleState:'warning_80', xhighAllowed:false });
  await charge(4_400_000);
  expect(await status()).toMatchObject({ pctUsed:100, throttleState:'exhausted' });
  await db.asAdmin(q => q("SELECT app.admin_grant_credit_pack($1,$2,'pack_pro')",[c.co.companyId,randomUUID()]));
  const after = await status();
  expect(after).toMatchObject({ pctUsed:64, throttleState:'ok', bonusCredits:3000, totalCredits:8500, xhighAllowed:true });
  expect(JSON.stringify(after)).not.toMatch(/token|usd|cost/i);
});

it.each(['monthly','annual'])('carries unspent packs and only annual base credits for 30 days (%s)', async cycle => {
  const c = await seedInvoicing(db, 'Rollover ' + cycle);
  const id = c.co.companyId;
  await db.asAdmin(async q => {
    await q("UPDATE companies SET plan_state='active',plan_tier='atelier' WHERE id=$1",[id]);
    await q(`INSERT INTO app.ai_credit_periods(company_id,starts_on,is_trial,base_credits,bonus_credits,annual)
      VALUES ($1, (date_trunc('month',app._casablanca_day(now())) - interval '1 month')::date, false,2000,1000,$2)`,[id,cycle==='annual']);
    await q("INSERT INTO app.tenant_subscriptions VALUES ($1,$2,'cmi',$3)",[id,cycle,cycle==='annual'?12:1]);
  });
  if (cycle === 'annual') {
    const periods = await db.asAdmin(q => q('SELECT starts_on FROM app.ai_credit_periods WHERE company_id=$1',[id]));
    expect(periods).toHaveLength(2);
  }
  const status = async () => (await db.asUser(c.as('owner'),q => q<{state: Record<string,unknown>}>(
    'SELECT app.ai_credits_status() AS state')))[0]!.state;
  const {day} = (await db.asAdmin(q=>q<{day:number}>('SELECT extract(day from app._casablanca_day(now()))::int AS day')))[0]!;
  expect(await status()).toMatchObject({ currentTier:'basic', baseCredits:2000, bonusCredits:1000,
    rolloverCredits:cycle==='annual' && day<=30 ? 2000 : 0, xhighAllowed:false });
  await db.asAdmin(q=>q('SELECT app._credit_period($1)',[id]));
  await db.asAdmin(q=>q('UPDATE app.ai_credit_periods SET carry_expires_on=app._casablanca_day(now()) WHERE company_id=$1',[id]));
  expect(await status()).toMatchObject({rolloverCredits:0, bonusCredits:1000});
});

it('refuses overcommitted units and spend independently and rejects basic xhigh',async () => {
  const c = await seedInvoicing(db,'Guard');
  await db.asAdmin(q=>q("UPDATE companies SET plan_state='active',plan_tier='atelier' WHERE id=$1",[c.co.companyId]));
  const guard = (level:string, units:number, cost:number) => db.asAdmin(q=>q(
    'SELECT app._credit_guard($1,$2,1,$3,$4) AS level',[c.co.companyId,level,units,cost]));
  await expect(guard('xhigh',0,0)).rejects.toThrow('ai_xhigh_disabled');
  await expect(guard('low',2000,0)).rejects.toThrow('ai_budget_exceeded');
  await expect(guard('low',0,8_000_000)).rejects.toThrow('ai_budget_exceeded');
  expect(await guard('low',1999,7_999_999)).toEqual([{level:'low'}]);
});

it('computes a trial balance across calendar boundaries without creating state on a status read', async () => {
  const c = await seedInvoicing(db,'Trial');
  const id = c.co.companyId;
  await db.asAdmin(q => q("UPDATE companies SET plan_state='trial',trial_ends_on=app._casablanca_day(now())+7 WHERE id=$1",[id]));
  const status = await db.asUser(c.as('owner'),q=>q<{s:unknown}>('SELECT app.ai_credits_status() AS s'));
  expect(status[0]!.s).toMatchObject({currentTier:'trial',totalCredits:200,xhighAllowed:false,multiUserRolesAllowed:false});
  expect(await db.asAdmin(q=>q('SELECT * FROM app.ai_credit_periods WHERE company_id=$1',[id]))).toEqual([]);
  await expect(db.asAdmin(q=>q("SELECT app._credit_guard($1,'xhigh',1,0,0)",[id]))).rejects.toThrow('ai_xhigh_disabled');
});

it('prices six prepaid months without changing historical quarterly periods', async () => {
  const rows = await db.asAdmin(q => q(`SELECT app._subscription_months('semiannual') AS months,
    app._subscription_price_centimes('atelier','semiannual')::int AS ht,
    app._subscription_price_centimes('pro','yearly')::int AS annual,
    app._subscription_period_end('2026-01-01','semiannual')::text AS finish,
    app._subscription_period_end('2026-01-01','quarterly')::text AS legacy`));
  expect(rows).toEqual([{months:6,ht:179400,annual:799000,finish:'2026-06-30',legacy:'2026-03-31'}]);
});

it('preserves pre-upgrade monthly spend once and refuses another unit at the existing staff cap', async () => {
  const c = await seedInvoicing(db, 'Opening spend');
  const id = c.co.companyId;
  const sql = readFileSync(new URL('../migrations/1560_hybrid_credits.sql', import.meta.url), 'utf8');
  await db.asAdmin(async q => {
    await q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [id]);
    await q('SELECT app.admin_set_ai_budget($1,10000)', [id]);
    // Reproduce 1557 usage without any corresponding ledger rows.
    await q('ALTER TABLE public.ai_usage DISABLE TRIGGER ai_credit_settle');
    await q(`INSERT INTO public.ai_usage(company_id,user_id,task,model,input_tokens,output_tokens,cost_micro_usd,outcome,created_at)
      VALUES ($1,$2,'text_chat','gemini-4-hydrogen',10,10,10000,'ok',now()),
             ($1,$2,'text_chat','gemini-4-hydrogen',10,10,9000,'ok',now()-interval '40 days')`, [id,c.co.userIds.owner]);
    await q('ALTER TABLE public.ai_usage ENABLE TRIGGER ai_credit_settle');
  });
  for (let replay = 0; replay < 2; replay++) {
    await db.db.exec(sql);
    expect(await db.asAdmin(q => q('SELECT spent_micro::int AS spent, used::int AS used, pct FROM app._credit_balance($1)', [id])))
      .toEqual([{ spent: 10000, used: 0, pct: 100 }]);
    await expect(db.asAdmin(q => q("SELECT app._credit_guard($1,'low',1,0,0)", [id]))).rejects.toThrow('ai_budget_exceeded');
  }
});
