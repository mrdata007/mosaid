import { describe, expect, it } from 'vitest';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { salesEntryAllowed, salesRecipes, type SalesRecipe } from '../src/text-chat/sales-recipes.js';
import { pinOp } from '../src/mcp/run.js';

describe('sales recipe boundaries', () => {
  for (const recipe of Object.keys(salesRecipes) as SalesRecipe[]) {
    it(recipe, () => {
      const entries = [...REGISTRY.values(), ...INTERNAL_REGISTRY.values()];
      const accepted = entries.filter(entry => salesEntryAllowed(recipe, entry));
      expect(accepted.map(entry => entry.op.name).sort()).toEqual([...salesRecipes[recipe]].sort());
      expect(accepted.some(entry => pinOp(entry.op.name, entry))).toBe(false);
    });
  }

  it('refuses a different recipe, a forged entry and an inherited property', () => {
    const entry = REGISTRY.get('quotes.confirm')!;
    expect(salesEntryAllowed('createQuote', entry)).toBe(false);
    expect(salesEntryAllowed('acceptQuote', { ...entry })).toBe(false);
    expect(salesEntryAllowed('constructor' as SalesRecipe, entry)).toBe(false);
  });
});
