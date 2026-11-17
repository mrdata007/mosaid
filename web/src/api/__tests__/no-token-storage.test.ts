// "No code path stores a token" (plan W3, W-D3): the session lives in an httpOnly cookie the script
// cannot read. No file under src/ (tests aside) may touch browser storage or document.cookie.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : sources(p);
    return /\.(ts|tsx)$/.test(n) && !/\.test\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe('no token storage', () => {
  it('no source touches localStorage, sessionStorage, indexedDB or document.cookie', () => {
    const banned = /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/;
    const files = sources(join(process.cwd(), 'src'));
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter((f) => banned.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
