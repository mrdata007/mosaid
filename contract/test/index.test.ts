import { describe, expect, it } from 'vitest';
import { z } from '../src/index.js';

describe('contract', () => {
  it('re-exports the one Zod instance', () => {
    expect(z.strictObject({ a: z.string() }).safeParse({ a: 'x', b: 1 }).success).toBe(false);
  });
});
