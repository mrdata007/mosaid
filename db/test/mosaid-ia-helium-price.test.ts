// 1573 (Ali 2026-12-18): Mosaid IA on Gemini Helium. app._ai_price knows 'gemini-helium' (Google's page, 2026-12-18:
// the same figures as Hydrogen) so text_chat_status / begin / finish accept it; Hydrogen (its fallback) and Neon
// (inbox reader) keep their figures; an unknown model is still refused.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
}, 600_000);

afterAll(async () => {
  await t?.db.close();
});

type PriceRow = { i: string; o: string; r: string; w: string };
const price = (model: string) =>
  t.asAdmin((q) => q<PriceRow>(`SELECT usd_in::text AS i, usd_out::text AS o, usd_cache_read::text AS r, usd_cache_write::text AS w FROM app._ai_price($1, 0)`, [model]));

describe('1573 gemini-helium price', () => {
  it('prices Helium at 1.5 in / 7.5 out / 0.075 cache read per million tokens', async () => {
    const [h] = await price('gemini-helium');
    expect(h!).toMatchObject({ i: '1.5', o: '7.5', r: '0.075' });
    expect(Number(h!.w)).toBe(1.875);
    const worst = await t.asAdmin((q) => q<{ w: string }>(`SELECT app._ai_worst_case('text_chat', 'gemini-helium')::text AS w`));
    expect(Number(worst[0]!.w)).toBe(120_000 * 1.5 + 4_096 * 7.5);
    // _ai_cost_micro(model, in, out, cache write, cache read), micro-USD.
    const cost = await t.asAdmin((q) => q<{ c: string }>(`SELECT app._ai_cost_micro('gemini-helium', 1000000, 100000, 0, 200000)::text AS c`));
    expect(Number(cost[0]!.c)).toBe(1_000_000 * 1.5 + 100_000 * 7.5 + 200_000 * 0.075);
  });

  it('keeps Hydrogen (the fallback), Neon and the Hetzner models unchanged', async () => {
    const [hy] = await price('gemini-4-hydrogen');
    expect(hy!).toMatchObject({ i: '1.5', o: '7.5', r: '0.075' });
    expect(Number(hy!.w)).toBe(1.875);
    const [ne] = await price('gemini-4-neon');
    expect(ne!).toMatchObject({ i: '3', o: '15', r: '0.30' });
    const [qw] = await price('Qwen/Qwen4-35B-A3B');
    expect(qw!).toMatchObject({ i: '0.06325', o: '0.3795', r: '0.0115' });
    const [haiku] = await t.asAdmin((q) => q<{ i: string }>(`SELECT usd_in::text AS i FROM app._ai_price('claude-haiku-5-5', 200000)`));
    expect(haiku!.i).toBe('0.50');
  });

  it('still refuses an unknown model, including the wrong Helium name', async () => {
    await expect(price('gemini-4-helium')).rejects.toThrow(/invalid_input/);
  });
});
