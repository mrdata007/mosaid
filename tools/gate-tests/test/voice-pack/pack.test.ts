import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as speech from '../../../../contract/src/index.js';
import { loadCatalogue, packItems, testSentences } from '../../src/voice-pack/items.js';
import { main, type PackDeps } from '../../src/voice-pack/run.js';
import type { SpeechProvider } from '../../src/voice-pack/provider.js';

function fakeProvider() {
  const calls: string[] = [];
  const p: SpeechProvider = {
    async synthesize(text) { calls.push(text); return { audio: new TextEncoder().encode(`mp3:${text}`), characters: text.length }; },
  };
  return { p, calls };
}
function deps(out: string, provider: SpeechProvider, logs: string[] = []): PackDeps {
  return { outDir: out, createProvider: () => provider, log: (s) => logs.push(s), error: (s) => logs.push(s), postProcess: null };
}
const tmp = () => mkdtempSync(join(tmpdir(), 'vpack-'));

describe('pack items', () => {
  it('ids are unique and cover numbers, phrases and test names', () => {
    for (const lang of ['ary', 'fr'] as const) {
      const items = packItems(lang, { includeUnchecked: true });
      expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
      expect(items.some((i) => i.id === `${lang}.n.50`)).toBe(true);
      expect(items.some((i) => i.id.startsWith(`${lang}.p.alert.customer_late.`))).toBe(true);
      expect(items.some((i) => i.id === `${lang}.name.benali`)).toBe(true);
      expect(items.every((i) => i.text.trim().length > 0)).toBe(true);
    }
  });
  it('unchecked phrases are left out by default', () => {
    const [example] = loadCatalogue();
    const stub = vi.spyOn(speech, 'parseCatalogue').mockReturnValue([
      {...example!, key:'approved', checked:true}, {...example!, key:'pending', checked:false},
    ]);
    try {
      const checked = packItems('ary', {includeUnchecked:false}).map(i=>i.id);
      expect(checked).toContain('ary.p.approved.0');
      expect(checked).not.toContain('ary.p.pending.0');
      expect(packItems('ary',{includeUnchecked:true}).map(i=>i.id)).toContain('ary.p.pending.0');
    } finally { stub.mockRestore(); }
  });
  it('15 test sentences, every clip in the pack', () => {
    for (const lang of ['ary', 'fr'] as const) {
      const ids = new Set(packItems(lang, { includeUnchecked: true }).map((i) => i.id));
      const s = testSentences(lang);
      expect(s.map((x) => x.id)).toEqual(['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10', 'L01', 'L02', 'L03', 'L04', 'L05']);
      for (const x of s) for (const c of x.clips) expect(ids.has(c), `${x.id} ${c}`).toBe(true);
    }
  });
});

describe('voice-pack run', () => {
  const base = ['--voices', 'badr', '--langs', 'ary', '--include-unchecked'];
  it('dry run: estimate, no provider call', async () => {
    const { p, calls } = fakeProvider(); const logs: string[] = []; const out = tmp();
    expect(await main(base, deps(out, p, logs))).toBe(0);
    expect(calls.length).toBe(0);
    expect(logs.join('\n')).toMatch(/USD/);
    expect(logs.join('\n')).toMatch(/--confirm-spend/);
  });
  it('makes clips once, then never pays twice; changed text is remade', async () => {
    const { p, calls } = fakeProvider(); const out = tmp();
    expect(await main([...base, '--confirm-spend'], deps(out, p))).toBe(0);
    const n = calls.length;
    expect(n).toBe(packItems('ary', { includeUnchecked: true }).length);
    const dir = join(out, 'v1', 'badr', 'ary');
    expect(existsSync(join(dir, 'ary.n.50.mp3'))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.model).toBe('eleven_v4');
    expect(manifest.clips['ary.n.50'].text).toBe('خمسين');
    expect(await main([...base, '--confirm-spend'], deps(out, p))).toBe(0);
    expect(calls.length).toBe(n);
    manifest.clips['ary.n.50'].text = 'old';
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
    expect(await main([...base, '--confirm-spend'], deps(out, p))).toBe(0);
    expect(calls.length).toBe(n + 1);
  });
  it('refuses above --max-usd with no call', async () => {
    const { p, calls } = fakeProvider(); const out = tmp();
    expect(await main([...base, '--confirm-spend', '--max-usd', '0.01'], deps(out, p))).toBe(1);
    expect(calls.length).toBe(0);
  });
  it('writes a review page listing every clip and the test sentences', async () => {
    const { p } = fakeProvider(); const out = tmp();
    await main([...base, '--confirm-spend'], deps(out, p));
    const html = readFileSync(join(out, 'v1', 'review.html'), 'utf8');
    expect(html).toContain('ary.n.50');
    expect(html).toContain('L05');
  });
});

describe('review fixes: never pay twice', () => {
  const base = ['--voices', 'badr', '--langs', 'fr', '--include-unchecked'];
  const n = () => packItems('fr', { includeUnchecked: true }).length;
  it('duplicate voices or languages are planned once', async () => {
    const { p, calls } = fakeProvider(); const out = tmp();
    await main(['--voices', 'badr,badr', '--langs', 'fr,fr', '--include-unchecked', '--confirm-spend'], deps(out, p));
    expect(calls.length).toBe(n());
  });
  it('a failing post-process still records the paid clip; a re-run pays nothing', async () => {
    const { p, calls } = fakeProvider(); const out = tmp(); const logs: string[] = [];
    const d = { ...deps(out, p, logs), postProcess: () => { throw new Error('ffmpeg broke'); } };
    expect(await main([...base, '--confirm-spend'], d)).toBe(0);
    expect(existsSync(join(out, 'v1', 'badr', 'fr', 'fr.n.50.mp3'))).toBe(true);
    expect(await main([...base, '--confirm-spend'], deps(out, p))).toBe(0);
    expect(calls.length).toBe(n());
  });
  it('a deleted final file is rebuilt from raw without paying', async () => {
    const { p, calls } = fakeProvider(); const out = tmp();
    await main([...base, '--confirm-spend'], deps(out, p));
    rmSync(join(out, 'v1', 'badr', 'fr', 'fr.n.50.mp3'));
    expect(await main([...base, '--confirm-spend'], deps(out, p))).toBe(0);
    expect(calls.length).toBe(n());
    expect(existsSync(join(out, 'v1', 'badr', 'fr', 'fr.n.50.mp3'))).toBe(true);
  });
  it('a different model in the manifest remakes everything', async () => {
    const { p, calls } = fakeProvider(); const out = tmp();
    await main([...base, '--confirm-spend'], deps(out, p));
    const m = join(out, 'v1', 'badr', 'fr', 'manifest.json');
    writeFileSync(m, JSON.stringify({ ...JSON.parse(readFileSync(m, 'utf8')), model: 'eleven_v3' }));
    await main([...base, '--confirm-spend'], deps(out, p));
    expect(calls.length).toBe(2 * n());
  });
  it('a broken manifest stops the run, names the file, pays nothing', async () => {
    const { p, calls } = fakeProvider(); const out = tmp(); const logs: string[] = [];
    mkdirSync(join(out, 'v1', 'badr', 'fr'), { recursive: true });
    writeFileSync(join(out, 'v1', 'badr', 'fr', 'manifest.json'), '{"clips":');
    expect(await main([...base, '--confirm-spend'], deps(out, p, logs))).toBe(1);
    expect(logs.join('\n')).toMatch(/manifest\.json/);
    expect(calls.length).toBe(0);
  });
  it('--max-usd must be a finite number', async () => {
    const { p, calls } = fakeProvider();
    for (const v of ['Infinity', 'abc', '-1']) expect(await main([...base, '--confirm-spend', '--max-usd', v], deps(tmp(), p))).toBe(1);
    expect(calls.length).toBe(0);
  });
});

describe('elevenlabs provider', () => {
  it('needs the key before any call', async () => {
    const { createElevenLabs } = await import('../../src/voice-pack/provider.js');
    expect(() => createElevenLabs({})).toThrow(/ELEVENLABS_API_KEY/);
  });
  it('retries a dropped connection or a 429/5xx, not a 400', async () => {
    const { createElevenLabs } = await import('../../src/voice-pack/provider.js');
    const answers: (Error | Response)[] = [new TypeError('terminated'), new Response('busy', { status: 503 }), new Response('ok')];
    let n = 0;
    const f = (async () => { const a = answers[n++]!; if (a instanceof Error) throw a; return a; }) as unknown as typeof fetch;
    const p = createElevenLabs({ ELEVENLABS_API_KEY: 'k' }, f, 0);
    expect(new TextDecoder().decode((await p.synthesize('x', 'badr', 'fr')).audio)).toBe('ok');
    expect(n).toBe(3);
    let m = 0;
    const bad = (async () => { m++; return new Response('bad', { status: 400 }); }) as unknown as typeof fetch;
    await expect(createElevenLabs({ ELEVENLABS_API_KEY: 'k' }, bad, 0).synthesize('x', 'badr', 'fr')).rejects.toThrow(/400/);
    expect(m).toBe(1);
  });
});
