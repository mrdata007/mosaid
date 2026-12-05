import { describe, expect, it } from 'vitest';
import { picKey } from '../page';

describe('picKey', () => {
  it('keeps a drawn key, drops an unknown or empty one', () => {
    expect(picKey('btp')).toBe('btp');
    expect(picKey('second_oeuvre')).toBe('second_oeuvre');
    expect(picKey('zzz')).toBeUndefined();
    expect(picKey('')).toBeUndefined();
    expect(picKey(null)).toBeUndefined();
  });
});
