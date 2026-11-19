// @vitest-environment node
// Voice core (voice slice 5, part A): clip lists from pieces, pack manifest, back-to-back player, cache.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { amountToSpeech, daysToSpeech, integerToSpeech } from '@erp/contract';
import { testSentences } from '../../../../tools/gate-tests/src/voice-pack/items';
import { buildScript, loadCatalogue } from '../script';
import { cachePack, loadPack, playable, type Pack } from '../pack';
import { createPlayer } from '../player';

describe('buildScript', () => {
  const catalogue = loadCatalogue();

  it('loads the catalogue from phrases.csv', () => {
    expect(catalogue.find((p) => p.key === 'alert.customer_late')).toBeTruthy();
    expect(catalogue.find((p) => p.key === 'voice.sample')).toBeTruthy();
  });

  it('L01 in ary gives the pack tool clips, the name in skipped', () => {
    const l01 = testSentences('ary').find((s) => s.id === 'L01')!;
    const out = buildScript(
      [{ kind: 'phrase', key: 'alert.customer_late', slots: { name: 'Benali', amount: 1_240_000, days: 30 } }],
      'ary', catalogue,
    );
    expect(out.clips).toEqual(l01.clips.filter((c) => c !== 'ary.name.benali'));
    expect(l01.clips).toContain('ary.name.benali');
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0]).toContain('Benali');
  });

  it('L01 in fr matches the pack tool too', () => {
    const l01 = testSentences('fr').find((s) => s.id === 'L01')!;
    const out = buildScript(
      [{ kind: 'phrase', key: 'alert.customer_late', slots: { name: 'Benali', amount: 1_240_000, days: 30 } }],
      'fr', catalogue,
    );
    expect(out.clips).toEqual(l01.clips.filter((c) => c !== 'fr.name.benali'));
  });

  it('amount, count and days pieces use the contract clips, in order', () => {
    const out = buildScript(
      [{ kind: 'amount', centimes: 45_000 }, { kind: 'count', n: 3 }, { kind: 'days', n: 12 }], 'fr', catalogue,
    );
    expect(out.clips).toEqual([
      ...amountToSpeech(45_000, 'fr')!.clips, ...integerToSpeech(3, 'fr')!.clips, ...daysToSpeech(12, 'fr')!.clips,
    ]);
    expect(out.skipped).toEqual([]);
  });

  it('a phrase with no slot gives its text clips', () => {
    expect(buildScript([{ kind: 'phrase', key: 'voice.sample' }], 'ary', catalogue).clips).toEqual(['ary.p.voice.sample.0']);
  });

  it('unknown key, missing slot value and unsayable value are skipped, not thrown', () => {
    const out = buildScript([
      { kind: 'phrase', key: 'no.such.key' },
      { kind: 'amount', centimes: -5 },
      { kind: 'count', n: 1.5 },
      { kind: 'phrase', key: 'alert.customer_late', slots: { amount: 100 } },
    ], 'ary', catalogue);
    expect(out.skipped.length).toBeGreaterThanOrEqual(4);
    expect(out.skipped.some((s) => s.includes('no.such.key'))).toBe(true);
    expect(out.clips).toContain('ary.p.alert.customer_late.0');
  });
});

describe('loadPack', () => {
  const manifest = { version: 'v1', voice: 'badr', lang: 'ary', clips: { 'ary.n.50': { text: 'x', file: 'ary.n.50.mp3', chars: 1 } } };

  it('reads the manifest and answers has() and url()', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    const pack = await loadPack('badr', 'ary', fetchFn as unknown as typeof fetch);
    expect(fetchFn).toHaveBeenCalledWith('/voice-pack/v1/badr/ary/manifest.json');
    expect(pack.voice).toBe('badr');
    expect(pack.lang).toBe('ary');
    expect(pack.has('ary.n.50')).toBe(true);
    expect(pack.has('ary.n.nope')).toBe(false);
    expect(pack.url('ary.n.50')).toBe('/voice-pack/v1/badr/ary/ary.n.50.mp3');
  });

  it('the shipped badr/ary pack has ary.n.50', async () => {
    const { readFileSync } = await import('node:fs');
    const fetchFn = vi.fn(async (url: string) =>
      new Response(readFileSync(new URL(`../../../public${url}`, import.meta.url), 'utf8'), { status: 200 }));
    const pack = await loadPack('badr', 'ary', fetchFn as unknown as typeof fetch);
    expect(pack.has('ary.n.50')).toBe(true);
    expect(pack.has('ary.n.unknown')).toBe(false);
  });

  it('rejects when the manifest is missing', async () => {
    const fetchFn = vi.fn(async () => new Response('nope', { status: 404 }));
    await expect(loadPack('ghalia', 'fr', fetchFn as unknown as typeof fetch)).rejects.toThrow();
  });
});

describe('cachePack', () => {
  const pack: Pack = { voice: 'badr', lang: 'ary', has: () => true, url: (id) => `/voice-pack/v1/badr/ary/${id}.mp3`, clipIds: () => ['a', 'b'] };
  afterEach(() => vi.unstubAllGlobals());

  it('resolves when there is no Cache Storage', async () => {
    vi.stubGlobal('caches', undefined);
    await expect(cachePack(pack)).resolves.toBeUndefined();
  });

  it('adds every clip to the mosaid-voice-v1 cache', async () => {
    const addAll = vi.fn(async () => undefined);
    const open = vi.fn(async () => ({ addAll }));
    vi.stubGlobal('caches', { open });
    await cachePack(pack);
    expect(open).toHaveBeenCalledWith('mosaid-voice-v1');
    expect(addAll).toHaveBeenCalledWith(['/voice-pack/v1/badr/ary/manifest.json', '/voice-pack/v1/badr/ary/a.mp3', '/voice-pack/v1/badr/ary/b.mp3']);
  });

  it('never throws when the cache fails', async () => {
    vi.stubGlobal('caches', { open: vi.fn(async () => { throw new Error('quota'); }) });
    await expect(cachePack(pack)).resolves.toBeUndefined();
  });

  it('also keeps the manifest, so the pack can be read again offline', async () => {
    const addAll = vi.fn(async (_urls: string[]) => undefined);
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ addAll })) });
    await cachePack(pack);
    expect(addAll.mock.calls[0]![0]).toContain('/voice-pack/v1/badr/ary/manifest.json');
  });
});

describe('offline (review fix)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const manifest = JSON.stringify({ clips: { 'ary.n.50': { file: 'ary.n.50.mp3' } } });

  it('loadPack reads the cached manifest when the network fails', async () => {
    const match = vi.fn(async (url: string) => (url.endsWith('manifest.json') ? new Response(manifest) : undefined));
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ match })) });
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    const p = await loadPack('badr', 'ary', offline);
    expect(p.has('ary.n.50')).toBe(true);
  });

  it('loadPack still rejects when offline and nothing is cached', async () => {
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ match: async () => undefined })) });
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(loadPack('badr', 'ary', offline)).rejects.toThrow();
  });

  it('playable() turns cached clips into local URLs and leaves the others as they are', async () => {
    const match = vi.fn(async (url: string) => (url === '/a.mp3' ? new Response(new Blob(['x'])) : undefined));
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ match })) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:local-a' }));
    expect(await playable(['/a.mp3', '/b.mp3'])).toEqual(['blob:local-a', '/b.mp3']);
  });

  it('playable() without Cache Storage returns the URLs unchanged', async () => {
    vi.stubGlobal('caches', undefined);
    expect(await playable(['/a.mp3'])).toEqual(['/a.mp3']);
  });
});

/** A fake audio element: play() ends the clip on the next tick, or errors for urls in `failing`. */
function fakeAudioFactory(failing: string[] = [], hold = false) {
  const played: string[] = [];
  const made: FakeAudio[] = [];
  class FakeAudio extends EventTarget {
    paused = true;
    constructor(public src: string) { super(); }
    play() {
      if (failing.includes(this.src)) {
        setTimeout(() => this.dispatchEvent(new Event('error')), 0);
        return Promise.reject(new Error('load failed'));
      }
      played.push(this.src);
      this.paused = false;
      if (!hold) setTimeout(() => this.dispatchEvent(new Event('ended')), 0);
      return Promise.resolve();
    }
    pause() { this.paused = true; }
  }
  const make = (url: string) => { const a = new FakeAudio(url); made.push(a); return a as unknown as HTMLAudioElement; };
  return { make, played, made };
}

describe('createPlayer', () => {
  it('plays the clips back to back in order and reports each index', async () => {
    const f = fakeAudioFactory();
    const idx: number[] = [];
    const res = await createPlayer(f.make).play(['/a.mp3', '/b.mp3', '/c.mp3'], (i) => idx.push(i));
    expect(res).toBe('done');
    expect(f.played).toEqual(['/a.mp3', '/b.mp3', '/c.mp3']);
    expect(idx).toEqual([0, 1, 2]);
  });

  it('skips a clip that fails to load', async () => {
    const f = fakeAudioFactory(['/b.mp3']);
    const res = await createPlayer(f.make).play(['/a.mp3', '/b.mp3', '/c.mp3']);
    expect(res).toBe('done');
    expect(f.played).toEqual(['/a.mp3', '/c.mp3']);
  });

  it('stop() resolves the current play with stopped and pauses the clip', async () => {
    const f = fakeAudioFactory([], true);
    const player = createPlayer(f.make);
    const p = player.play(['/a.mp3', '/b.mp3']);
    await new Promise((r) => setTimeout(r, 5));
    player.stop();
    await expect(p).resolves.toBe('stopped');
    expect(f.played).toEqual(['/a.mp3']);
    expect(f.made[0]!.paused).toBe(true);
  });

  it('play() while playing stops the first', async () => {
    const f = fakeAudioFactory([], true);
    const player = createPlayer(f.make);
    const first = player.play(['/a.mp3', '/b.mp3']);
    await new Promise((r) => setTimeout(r, 5));
    const second = player.play(['/x.mp3']);
    await expect(first).resolves.toBe('stopped');
    await new Promise((r) => setTimeout(r, 5));
    player.stop();
    await expect(second).resolves.toBe('stopped');
    expect(f.played).toEqual(['/a.mp3', '/x.mp3']);
  });

  it('an empty list is done at once', async () => {
    await expect(createPlayer(fakeAudioFactory().make).play([])).resolves.toBe('done');
  });
});
