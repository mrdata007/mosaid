// Voice slice 6 meta-test (spec §5, §11): the ElevenLabs URL and the key's name live only in
// api/src/voice/ and api/src/config.ts, never anywhere else in api/src, never anywhere in web/.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// Built from parts so this file itself never matches a scan of the repo.
const NEEDLES = [['eleven', 'labs.io'].join(''), ['ELEVENLABS', 'API_KEY'].join('_')];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'test-results', 'playwright-report', '.vite']);
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|json|html|css|md|txt|env|yml|yaml|toml)$|^\.env/;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...files(p));
    else if (TEXT.test(name) && st.size < 2_000_000) out.push(p);
  }
  return out;
}
const hits = (paths: string[]) =>
  paths.flatMap((p) => {
    const text = readFileSync(p, 'utf8');
    return NEEDLES.filter((n) => text.includes(n)).map((n) => `${relative(ROOT, p).split(sep).join('/')}: ${n}`);
  });

describe('ElevenLabs stays in the API voice folder', () => {
  it('api/src: only api/src/voice/ and api/src/config.ts name the URL or the key', () => {
    const all = files(join(ROOT, 'api', 'src'));
    const found = hits(all);
    // sanity: the scan sees the real places
    expect(found.some((h) => h.startsWith('api/src/voice/'))).toBe(true);
    expect(found.some((h) => h.startsWith('api/src/config.ts'))).toBe(true);
    expect(found.filter((h) => !h.startsWith('api/src/voice/') && !h.startsWith('api/src/config.ts:'))).toEqual([]);
  });

  it('web/: never', () => {
    expect(hits(files(join(ROOT, 'web')))).toEqual([]);
  });
});
