import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { main, type RunDeps } from '../../src/photo/run.js';

const CATALOG = 'code,name_fr,unit\nA,Planche hêtre,piece\nB,Vis 4x40,box\n';

interface Fixture {
  photosDir: string;
  catalog: string;
  truth: string;
  outDir: string;
}

/** Temp photos dir + catalog + truth CSV. Photos are tiny fake JPEG bytes. */
function fixture(photos: string[], truthCsv: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'gate-tests-run-'));
  const photosDir = join(root, 'photos');
  const outDir = join(root, 'out');
  mkdirSync(photosDir, { recursive: true });
  for (const p of photos) writeFileSync(join(photosDir, p), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const catalog = join(root, 'items.csv');
  const truth = join(root, 'truth.csv');
  writeFileSync(catalog, CATALOG, 'utf8');
  writeFileSync(truth, truthCsv, 'utf8');
  return { photosDir, catalog, truth, outDir };
}

function okMessage(lines: unknown[]): Record<string, unknown> {
  return {
    stop_reason: 'end_turn',
    parsed_output: { lines },
    usage: { input_tokens: 1000, output_tokens: 50 },
    content: [],
  };
}

/** Fake client: answers each call from `answers` in order; a thrown Error becomes api_error. Never touches the network. */
function fakeClient(answers: Array<() => Promise<unknown>>): { client: Anthropic; parse: ReturnType<typeof vi.fn> } {
  let call = 0;
  const parse = vi.fn(async () => {
    const next = answers[call++];
    if (next === undefined) throw new Error('unexpected extra call');
    return next();
  });
  return { client: { messages: { parse } } as unknown as Anthropic, parse };
}

function deps(f: Fixture, client: Anthropic | null, log: string[]): RunDeps {
  return {
    createClient: () => {
      if (client === null) throw new Error('client must not be created');
      return client;
    },
    log: (s) => log.push(s),
    error: (s) => log.push(`ERR ${s}`),
    outDir: f.outDir,
    now: () => new Date('2026-11-17T10:00:00Z'),
  };
}

function args(f: Fixture, extra: string[] = []): string[] {
  return ['--photos', f.photosDir, '--catalog', f.catalog, '--truth', f.truth, ...extra];
}

function readReport(outDir: string): string {
  const name = readdirSync(outDir).find((n) => n.startsWith('photo-report-'));
  if (name === undefined) throw new Error('no report written');
  return readFileSync(join(outDir, name), 'utf8');
}

const TRUTH_ABC = 'photo,item_code,quantity,unit\na.jpg,A,3,piece\nb.jpg,A,1,piece\nc.jpg,B,2,box\n';

describe('photo-test main()', () => {
  it('keeps going after an api_error, writes the report and scores the other photos', async () => {
    const f = fixture(['a.jpg', 'b.jpg', 'c.jpg'], TRUTH_ABC);
    const { client, parse } = fakeClient([
      async () => okMessage([{ item_code: 'A', quantity: 3, unit: 'piece' }]),
      async () => {
        throw new Error('rate limited');
      },
      async () => okMessage([{ item_code: 'B', quantity: 2, unit: 'box' }]),
    ]);
    const log: string[] = [];
    const code = await main(args(f, ['--confirm-spend']), deps(f, client, log));

    expect(code).toBe(0);
    expect(parse).toHaveBeenCalledTimes(3);
    const md = readReport(f.outDir);
    expect(md).toContain('Errors: 1');
    expect(md).toContain('Photos scored: 2');
    expect(md).toMatch(/\| a\.jpg \| 1 \| 1 \| 1 \|/);
    expect(md).toMatch(/\| c\.jpg \| 1 \| 1 \| 1 \|/);
    expect(md).toMatch(/\| b\.jpg \| - \|[^\n]*api_error: rate limited/);
    expect(md).toContain('INCOMPLETE — re-run before deciding');
  });

  it('lists photo-without-truth and truth-without-photo as data problems and does not score them', async () => {
    const f = fixture(
      ['a.jpg', 'orphan.jpg'],
      'photo,item_code,quantity,unit\na.jpg,A,3,piece\nmissing.jpg,B,1,box\n',
    );
    const { client, parse } = fakeClient([async () => okMessage([{ item_code: 'A', quantity: 3, unit: 'piece' }])]);
    const log: string[] = [];
    const code = await main(args(f, ['--confirm-spend']), deps(f, client, log));

    expect(code).toBe(0);
    expect(parse).toHaveBeenCalledTimes(1);
    const md = readReport(f.outDir);
    const [scoresPart, problems] = md.split('## Data problems');
    expect(problems).toContain('photo without truth: orphan.jpg');
    expect(problems).toContain('truth without photo: missing.jpg');
    expect(scoresPart).not.toContain('orphan.jpg');
    expect(scoresPart).not.toContain('missing.jpg');
    expect(md).toContain('Photos scored: 1');
  });

  it('marks a --limit run INCOMPLETE even when every photo read is right', async () => {
    const f = fixture(['a.jpg', 'b.jpg', 'c.jpg'], TRUTH_ABC);
    const { client, parse } = fakeClient([async () => okMessage([{ item_code: 'A', quantity: 3, unit: 'piece' }])]);
    const code = await main(args(f, ['--confirm-spend', '--limit', '1']), deps(f, client, []));

    expect(code).toBe(0);
    expect(parse).toHaveBeenCalledTimes(1);
    const md = readReport(f.outDir);
    expect(md).toContain('INCOMPLETE — re-run before deciding (0 API errors, --limit used)');
    expect(md).not.toContain('PASS');
  });

  it('without --confirm-spend prints the estimate and its token assumption, and never creates a client', async () => {
    const f = fixture(['a.jpg', 'b.jpg', 'c.jpg'], TRUTH_ABC);
    const log: string[] = [];
    const code = await main(args(f), deps(f, null, log));

    expect(code).toBe(0);
    expect(log).toContain('Estimate assumes ~2,500 input + 400 output tokens per photo; real cost may differ.');
    expect(log.some((l) => l.startsWith('ERR'))).toBe(false);
  });
});
