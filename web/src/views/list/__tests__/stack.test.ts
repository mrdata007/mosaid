// G1: a report table of amounts only (Balance âgée) turns into cards when it does not fit, and back when it does.
import { describe, expect, it } from 'vitest';
import { nextStacked } from '../useStackWhenNarrow';

describe('nextStacked', () => {
  const table = { stacked: false, need: 0 };

  it('stays a table while it fits its box (1 px of rounding allowed)', () => {
    expect(nextStacked(table, 900, 900)).toEqual(table);
    expect(nextStacked(table, 900, 901)).toEqual(table);
  });

  it('becomes cards when the table needs more than the box, and remembers what it needed', () => {
    expect(nextStacked(table, 862, 1140)).toEqual({ stacked: true, need: 1140 });
  });

  it('stays cards until the box is as wide as the table needed', () => {
    const cards = { stacked: true, need: 1140 };
    expect(nextStacked(cards, 1000, null)).toBe(cards);
    expect(nextStacked(cards, 1140, null)).toEqual({ stacked: false, need: 1140 });
  });

  it('a box not laid out (0 px, tests) changes nothing', () => {
    expect(nextStacked(table, 0, 1140)).toBe(table);
  });
});
