// Result recorder: each map row gets one verdict, keyed by (a part of) the row's first cell. A step that throws is a ❌
// with its first error line and a screenshot in docs/functions/shots/<module>/<key>.png.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

const FILE = join(tmpdir(), 'mosaid-ft-results.json');
const SHOTS = join(process.cwd(), '..', 'docs', 'functions', 'shots');
type Results = Record<string, Record<string, string>>;
const load = (): Results => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Results) : {});

export function setResult(module: string, key: string, verdict: string): void {
  const all = load();
  (all[module] ??= {})[key] = verdict;
  writeFileSync(FILE, JSON.stringify(all, null, 1));
}

/** Run one row's check. fn returns undefined (✅) or a string (⚠️ partial note). A throw is ❌. */
export async function step(module: string, key: string, page: Page | null, fn: () => Promise<string | void>): Promise<void> {
  try {
    const note = await fn();
    setResult(module, key, note ? `⚠️ ${note}` : '✅');
  } catch (e) {
    // eslint-disable-next-line no-control-regex
    const lines = String((e as Error).message ?? e).replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
    const pick = lines.filter((l) => /^(Locator|Expected|Received|Error|Call log|- waiting|locator\.|expect)/.test(l) || l.startsWith('Timeout')).slice(0, 3).join(' | ');
    setResult(module, key, `❌ ${(pick || lines.slice(0, 2).join(' | ')).slice(0, 220)}`);
    if (page) {
      try {
        const dir = join(SHOTS, module);
        mkdirSync(dir, { recursive: true });
        await page.screenshot({ path: join(dir, `${key.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.png`) });
      } catch { /* page gone */ }
    }
  }
}

export const skip = (module: string, key: string, why: string) => setResult(module, key, `— not testable: ${why}`);
