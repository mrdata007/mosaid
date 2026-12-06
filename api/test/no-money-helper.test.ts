import { describe, expect, it } from 'vitest';
import { expectNoMoney } from './helpers/no-money.js';

describe('expectNoMoney', () => {
  const uuid = '8989aaaa-1090-4040-8989-109010901090';
  it('ignores digits inside UUIDs and hex ids', () => {
    expectNoMoney({ id: uuid, nested: [{ quoteLineId: uuid, h: 'a'.repeat(10) + '1090' + 'b'.repeat(14) }] }, { amounts: [8989, 1090, '8989'], keys: /cost/i });
    expectNoMoney(JSON.stringify({ id: uuid }), { amounts: [1090] });
  });
  it('catches a secret number, as number, string, text, or inside a JSON string', () => {
    expect(() => expectNoMoney({ a: { b: 1090 } }, { amounts: [1090] })).toThrow();
    expect(() => expectNoMoney({ a: '1090' }, { amounts: [1090] })).toThrow();
    expect(() => expectNoMoney({ a: 'Coût 1090 DH' }, { amounts: [1090] })).toThrow();
    expect(() => expectNoMoney({ a: '6 000,00' }, { amounts: ['6 000,00'] })).toThrow();
    expect(() => expectNoMoney({ text: JSON.stringify({ x: [1090] }) }, { amounts: [1090] })).toThrow();
  });
  it('does not confuse a longer number with the secret', () => {
    expectNoMoney({ a: 10905, b: '210903' }, { amounts: [1090] });
  });
  it('catches a money key and forbidden text', () => {
    expect(() => expectNoMoney({ a: [{ unitCost: 0 }] }, { keys: /cost/i })).toThrow();
    expect(() => expectNoMoney({ a: 'pl:x:v1' }, { text: /^pl:/ })).toThrow();
  });
});
