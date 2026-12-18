// 1575 then 1576 (Ali 2026-12-18): Mosaid IA thinks by plan, so a text chat hold (the chat's turn, each agent model call)
// is reserved at the worst case of the company's tier: 120 000 in + 4 x the tier's output cap. Since 1576 (bigger answer
// budgets): Basic / trial 2048, Pro 4096, Marchés 4096 like Pro (medium; xhigh unused); api/src/ai/router/routes.ts
// THINKING_OUTPUT_CAP. A change of tier applies to the next reservation. Every other task and app._ai_worst_case are
// unchanged. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

const MODEL = 'gemini-helium';
let t: TestDb;
let A: SeededCompany;
const owner = (): UserCtx => ({ companyId: A.companyId, userId: A.userIds.owner, deviceId: A.deviceId });
const usd = (out: number) => 120_000 * 1.5 + out * 7.5; // micro-USD on Helium (1.5 in / 7.5 out per million)

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Thinking Plan');
  await t.asUser(owner(), (q) => q(`SELECT app.set_company_text_chat(true, '2026-11-28')`));
}, 600_000);

afterAll(async () => {
  await t?.db.close();
});

async function setPlan(state: 'trial' | 'active', tier: 'atelier' | 'pro' | 'marches'): Promise<void> {
  await t.asAdmin((q) => q(`UPDATE companies SET plan_state=$2, plan_tier=$3, trial_ends_on=app._casablanca_day(now())+7 WHERE id=$1`, [A.companyId, state, tier]));
}

/** One text_chat_begin (a fresh turn) and the hold it left, then the hold is released. */
async function holdWorst(): Promise<number> {
  const turn = randomUUID();
  const r = await t.asUser(owner(), (q) => q<{ limited: string | null }>(`SELECT limited FROM app.text_chat_begin($1, 100, 1000, $2::uuid)`, [MODEL, turn]));
  expect(r).toEqual([{ limited: null }]);
  const rows = await t.asAdmin((q) => q<{ w: string }>(`DELETE FROM app.ai_credit_holds WHERE company_id=$1 AND turn_id=$2 RETURNING worst_micro::text AS w`, [A.companyId, turn]));
  expect(rows).toHaveLength(1);
  return Number(rows[0]!.w);
}

describe('1575 + 1576 text chat worst case by tier', () => {
  it('_text_chat_worst_case: trial and Basic 4 x 2048, Pro and Marchés 4 x 4096; unknown company = Basic', async () => {
    const worst = async () => Number((await t.asAdmin((q) => q<{ w: string }>(`SELECT app._text_chat_worst_case($1, $2)::text AS w`, [A.companyId, MODEL])))[0]!.w);
    await setPlan('trial', 'marches');
    expect(await worst()).toBe(usd(8_192));
    await setPlan('active', 'atelier');
    expect(await worst()).toBe(usd(8_192));
    await setPlan('active', 'pro');
    expect(await worst()).toBe(usd(16_384));
    await setPlan('active', 'marches');
    expect(await worst()).toBe(usd(16_384));
    const none = await t.asAdmin((q) => q<{ w: string }>(`SELECT app._text_chat_worst_case($1, $2)::text AS w`, [randomUUID(), MODEL]));
    expect(Number(none[0]!.w)).toBe(usd(8_192));
    // The generic worst case (status bar, other callers) is unchanged.
    const generic = await t.asAdmin((q) => q<{ w: string }>(`SELECT app._ai_worst_case('text_chat', $1)::text AS w`, [MODEL]));
    expect(Number(generic[0]!.w)).toBe(usd(4_096));
  });

  it('the hold of a text chat turn uses it; an upgrade or a downgrade applies to the very next turn', async () => {
    await setPlan('active', 'atelier');
    expect(await holdWorst()).toBe(usd(8_192));
    await setPlan('active', 'marches');
    expect(await holdWorst()).toBe(usd(16_384));
    await setPlan('active', 'atelier');
    expect(await holdWorst()).toBe(usd(8_192));
    await setPlan('active', 'pro');
    expect(await holdWorst()).toBe(usd(16_384));
    await setPlan('active', 'atelier');
    expect(await holdWorst()).toBe(usd(8_192));
  });

  it('a Marchés turn that would not fit its worst case under the cap is refused (no overspend by design)', async () => {
    await setPlan('active', 'marches');
    // Leave less than one Marchés worst case (0.30288 USD) but more than a Basic one (0.24144 USD) under the cap.
    const cap = Number((await t.asAdmin((q) => q<{ c: string }>(`SELECT cap_micro::text AS c FROM app._credit_balance($1)`, [A.companyId])))[0]!.c);
    const spend = cap - 270_000;
    await t.asAdmin((q) => q(`INSERT INTO ai_usage(company_id,user_id,task,model,input_tokens,output_tokens,cost_micro_usd,outcome)
      VALUES ($1,$2,'tender_read','gemini-4-hydrogen',1,1,$3,'ok')`, [A.companyId, A.userIds.owner, spend]));
    await expect(t.asUser(owner(), (q) => q(`SELECT limited FROM app.text_chat_begin($1, 100, 1000, $2::uuid)`, [MODEL, randomUUID()]))).rejects.toThrow(/ai_budget_exceeded/);
    // With 1575's numbers the same turn was reserved at 0.24144 USD and would have been let in with 0.27 USD left.
    expect(usd(8_192)).toBeLessThan(270_000);
    expect(usd(16_384)).toBeGreaterThan(270_000);
    // The exact amounts (Helium 1.5 in / 7.5 out per million): Basic 0.24144 USD, Pro / Marchés 0.30288 USD.
    expect([usd(8_192), usd(16_384)]).toEqual([241_440, 302_880]);
    expect(await t.asAdmin((q) => q(`SELECT 1 FROM app.ai_credit_holds WHERE company_id=$1`, [A.companyId]))).toEqual([]);
  });
});
