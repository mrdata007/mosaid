import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { actualCostUSD, estimateCostUSD, PRICES } from '../../src/photo/cost.js';
import { main } from '../../src/photo/run.js';

describe('PRICES', () => {
  it('has the agreed USD per million token prices', () => {
    expect(PRICES).toEqual({
      'claude-opus-5-5': { in: 4, out: 20 },
      'claude-sonnet-5-5': { in: 2, out: 10 },
      'claude-haiku-5-5': { in: 0.1, out: 0.5 },
    });
  });
});

describe('estimateCostUSD', () => {
  it('assumes 2,500 input + 400 output tokens per photo', () => {
    expect(estimateCostUSD('claude-opus-5-5', 50)).toBeCloseTo(0.9, 10);
  });
  it('is 0 for no photos', () => {
    expect(estimateCostUSD('claude-sonnet-5-5', 0)).toBe(0);
  });
  it('throws on an unknown model', () => {
    expect(() => estimateCostUSD('gpt-9', 1)).toThrow(/unknown model/i);
  });
});

describe('actualCostUSD', () => {
  it('prices real token counts', () => {
    expect(actualCostUSD('claude-haiku-5-5', 1_000_000, 1_000_000)).toBeCloseTo(0.6, 10);
  });
  it('throws on an unknown model', () => {
    expect(() => actualCostUSD('nope', 1, 1)).toThrow(/unknown model/i);
  });
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

/** Photos p1, p2 (with truth) and no-truth.jpg; truth also names missing.jpg. */
function fixture(): { dir: string; argv: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'gate-tests-run-'));
  const photos = join(dir, 'photos');
  mkdirSync(photos);
  writeFileSync(join(dir, 'items.csv'), 'code,name_fr,unit\nA,Planche,piece\nB,Vis,box\n');
  writeFileSync(
    join(dir, 'truth.csv'),
    'photo,item_code,quantity,unit\np1.jpg,A,3,piece\np2.jpg,B,1,box\nmissing.jpg,A,1,piece\n',
  );
  writeFileSync(join(photos, 'p1.jpg'), JPEG);
  writeFileSync(join(photos, 'p2.jpg'), JPEG);
  writeFileSync(join(photos, 'no-truth.jpg'), JPEG);
  return {
    dir,
    argv: ['--photos', photos, '--catalog', join(dir, 'items.csv'), '--truth', join(dir, 'truth.csv')],
  };
}

describe('photo-test CLI cost guard', () => {
  it('without --confirm-spend prints the estimate, exits 0 and never builds a client', async () => {
    const { dir, argv } = fixture();
    const createClient = vi.fn();
    const lines: string[] = [];
    const code = await main(argv, {
      createClient,
      log: (s) => lines.push(s),
      outDir: join(dir, 'out'),
    });
    const out = lines.join('\n');
    expect(code).toBe(0);
    expect(createClient).not.toHaveBeenCalled();
    // 2 photos with truth on Opus: 2 x 0.018 = 0.036
    expect(out).toContain('Re-run with --confirm-spend to spend about $0.04');
    expect(out).toContain('no-truth.jpg');
    expect(out).toContain('missing.jpg');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('rejects an unknown model before building a client', async () => {
    const { dir, argv } = fixture();
    const createClient = vi.fn();
    const code = await main([...argv, '--model', 'gpt-9', '--confirm-spend'], {
      createClient,
      log: () => undefined,
      error: () => undefined,
      outDir: join(dir, 'out'),
    });
    expect(code).toBe(1);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('with --confirm-spend reads each photo, keeps going after an error, writes report + raw json', async () => {
    const { dir, argv } = fixture();
    const parse = vi
      .fn()
      .mockResolvedValueOnce({
        stop_reason: 'end_turn',
        parsed_output: { lines: [{ item_code: 'A', quantity: 3, unit: 'piece' }] },
        usage: { input_tokens: 1000, output_tokens: 100 },
        content: [],
      })
      .mockRejectedValueOnce(new Error('rate limited'));
    const createClient = vi.fn(() => ({ messages: { parse } }) as unknown as Anthropic);
    const outDir = join(dir, 'out');
    const code = await main([...argv, '--confirm-spend'], {
      createClient,
      log: () => undefined,
      outDir,
      now: () => new Date('2026-11-17T10:00:00Z'),
    });
    expect(code).toBe(0);
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledTimes(2);
    const files = readdirSync(outDir).sort();
    expect(files).toHaveLength(2);
    const md = files.find((f) => f.endsWith('.md'));
    const json = files.find((f) => f.endsWith('.json'));
    expect(md).toMatch(/^photo-report-claude-opus-5-5-/);
    expect(json).toMatch(/^photo-raw-claude-opus-5-5-/);
    const report = readFileSync(join(outDir, md ?? ''), 'utf8');
    expect(report).toContain('Errors: 1');
    expect(report).toContain('## Data problems');
    const raw = JSON.parse(readFileSync(join(outDir, json ?? ''), 'utf8')) as { photos: unknown[] };
    expect(raw.photos).toHaveLength(2);
  });

  it('--limit caps how many photos are read', async () => {
    const { dir, argv } = fixture();
    const lines: string[] = [];
    const code = await main([...argv, '--limit', '1'], {
      createClient: vi.fn(),
      log: (s) => lines.push(s),
      outDir: join(dir, 'out'),
    });
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('Photos to read: 1');
  });
});
