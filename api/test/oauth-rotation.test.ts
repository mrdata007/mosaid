// Issue #157: the pair a refresh token rotates into (pure, no database).
import { describe, expect, it } from 'vitest';
import { ACCESS_RE, newRefreshToken, REFRESH_RE, rotatedPair } from '../src/oauth/store.js';

describe('rotatedPair (#157)', () => {
  it('same key + same refresh token -> the same pair; token shapes as the random tokens', () => {
    const rt = newRefreshToken();
    const a = rotatedPair('k'.repeat(43), rt);
    expect(rotatedPair('k'.repeat(43), rt)).toEqual(a);
    expect(a.access).toMatch(ACCESS_RE);
    expect(a.refresh).toMatch(REFRESH_RE);
    expect(a.refresh).not.toBe(rt);
    expect(a.access.slice(7)).not.toBe(a.refresh.slice(7));
  });

  it('another key or another refresh token -> another pair (nobody without the key computes a child)', () => {
    const rt = newRefreshToken();
    const a = rotatedPair('k'.repeat(43), rt);
    const otherKey = rotatedPair('j'.repeat(43), rt);
    const otherToken = rotatedPair('k'.repeat(43), newRefreshToken());
    for (const b of [otherKey, otherToken]) {
      expect(b.access).not.toBe(a.access);
      expect(b.refresh).not.toBe(a.refresh);
    }
  });
});
