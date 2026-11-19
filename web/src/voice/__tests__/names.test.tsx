// Names spoken at run time (voice slice 6, Part W): fetchNameClip (POST /v1/voice/name, Cache Storage, 3 s
// limit, never throws) and useSpeak putting the name clip in its place in the sentence. Nothing real is
// fetched or heard: fetch is stubbed, the clips "play" in a fake Audio, blob URLs are made up.
import { phraseClipId, voiceStatus, type OpOutput } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { fetchNameClip, forgetNameClips, NAME_CACHE, normaliseName, resetNameClips } from '../name';

const CO_A = '00000000-0000-4000-8000-00000000000a';
const CO_B = '00000000-0000-4000-8000-00000000000b';
import { buildScript, loadCatalogue, type SpeechPiece } from '../script';
import { SpeakerButton } from '../SpeakerButton';
import { resetVoicePacks, useSpeak } from '../useVoice';

type Status = OpOutput<typeof voiceStatus>;
const STATUS: Status = {
  voice: 'ghalia', language: 'fr', packVersion: 'v1', names: true, listening: false, consented: false, available: true,
};

const audio = () => new Response(new Blob(['ID3-fake'], { type: 'audio/mpeg' }), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
const refusal = (status: number, code: string) =>
  new Response(JSON.stringify({ code }), { status, headers: { 'Content-Type': 'application/json' } });

let blobs = 0;
beforeEach(() => {
  resetNameClips();
  resetVoicePacks();
  blobs = 0;
  vi.stubGlobal('caches', undefined);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:name-${++blobs}`, revokeObjectURL: () => {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('normaliseName', () => {
  it('is the server rule: NFC, trimmed, inner spaces folded', () => {
    expect(normaliseName('  Ben\u00a0  Ali \t ')).toBe('Ben Ali');
    expect(normaliseName('Cafe\u0301')).toBe('Café'.normalize('NFC'));
  });
});

describe('fetchNameClip', () => {
  it('POSTs /v1/voice/name like the API client (cookie, X-Mosaid-Web, JSON) and returns a blob URL', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => audio());
    vi.stubGlobal('fetch', fetchFn);
    const url = await fetchNameClip('  Benali  ', 'ary');
    expect(url).toBe('blob:name-1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [path, init] = fetchFn.mock.calls[0]!;
    expect(path).toBe('/v1/voice/name');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('same-origin');
    expect(init?.headers).toMatchObject({ 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' });
    expect(JSON.parse(init?.body as string)).toEqual({ text: 'Benali', lang: 'ary' });
  });

  it('the same name again (other spacing) is not fetched again; another language is', async () => {
    const fetchFn = vi.fn(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    expect(await fetchNameClip('Benali', 'ary')).not.toBeNull();
    expect(await fetchNameClip(' Benali ', 'ary')).not.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await fetchNameClip('Benali', 'fr');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('after a change of company voice the old clip is not reused', async () => {
    const fetchFn = vi.fn(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    await fetchNameClip('Benali', 'ary', 'badr');
    await fetchNameClip('Benali', 'ary', 'badr');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await fetchNameClip('Benali', 'ary', 'ghalia');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('two taps at once make one request', async () => {
    const fetchFn = vi.fn(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    const [a, b] = await Promise.all([fetchNameClip('Benali', 'ary'), fetchNameClip('Benali', 'ary')]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'unauthenticated'], [400, 'invalid_input'], [403, 'voice_names_off'], [402, 'voice_budget_reached'],
    [429, 'rate_limited'], [502, 'voice_provider_error'], [503, 'voice_off'],
  ])('a refusal %i %s gives null', async (status, code) => {
    vi.stubGlobal('fetch', vi.fn(async () => refusal(status, code)));
    await expect(fetchNameClip('Benali', 'ary')).resolves.toBeNull();
  });

  it('a 200 that is not audio gives null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } })));
    await expect(fetchNameClip('Benali', 'ary')).resolves.toBeNull();
  });

  it('offline (fetch throws) gives null, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchNameClip('Benali', 'ary')).resolves.toBeNull();
  });

  it('a refusal is not remembered: the next tap asks again', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(refusal(503, 'voice_off'))
      .mockResolvedValueOnce(audio());
    vi.stubGlobal('fetch', fetchFn);
    expect(await fetchNameClip('Benali', 'ary')).toBeNull();
    expect(await fetchNameClip('Benali', 'ary')).toBe('blob:name-1');
  });

  it('gives null after 3 s', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const p = fetchNameClip('Benali', 'ary');
    let done: string | null | undefined;
    void p.then((v) => { done = v; });
    await vi.advanceTimersByTimeAsync(2_900);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBeNull();
  });

  it.each([[''], ['   '], ['12345'], ['Ben\nAli'], ['x'.repeat(61)]])('%j is refused without a request', async (text) => {
    const fetchFn = vi.fn(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    await expect(fetchNameClip(text, 'ary')).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('keeps the clip in Cache Storage and plays it from there offline', async () => {
    const store = new Map<string, Response>();
    const cache = {
      put: vi.fn(async (key: string, res: Response) => { store.set(key, res); }),
      match: vi.fn(async (key: string) => store.get(key)?.clone()),
    };
    const open = vi.fn(async () => cache);
    vi.stubGlobal('caches', { open });
    vi.stubGlobal('fetch', vi.fn(async () => audio()));
    expect(await fetchNameClip('Benali', 'ary', 'badr', CO_A)).not.toBeNull();
    expect(open).toHaveBeenCalledWith(NAME_CACHE);
    expect(cache.put).toHaveBeenCalledTimes(1);

    resetNameClips(); // a new page load: memory is gone, the device cache is not
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', offline);
    expect(await fetchNameClip('Benali', 'ary', 'badr', CO_A)).toMatch(/^blob:/);
    expect(offline).not.toHaveBeenCalled();
    // the key holds the language and the normalised text, never another language's clip
    expect(await fetchNameClip('Benali', 'fr', 'badr', CO_A)).toBeNull();
  });

  it("a shared PC: another company never plays the first company's copy (review fix)", async () => {
    const store = new Map<string, Response>();
    vi.stubGlobal('caches', { open: vi.fn(async () => ({
      put: async (k: string, r: Response) => { store.set(k, r); },
      match: async (k: string) => store.get(k)?.clone(),
    })) });
    const fetchFn = vi.fn(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    await fetchNameClip('Benali', 'ary', 'badr', CO_A);
    resetNameClips();
    await fetchNameClip('Benali', 'ary', 'badr', CO_B);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('company not known yet: nothing is kept on or read from the device (review fix)', async () => {
    const open = vi.fn();
    vi.stubGlobal('caches', { open });
    vi.stubGlobal('fetch', vi.fn(async () => audio()));
    expect(await fetchNameClip('Benali', 'ary', 'badr')).toMatch(/^blob:/);
    expect(open).not.toHaveBeenCalled();
  });

  it('logout forgets every name: the device copies and this page (review fix)', async () => {
    const del = vi.fn(async () => true);
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ put: async () => {}, match: async () => undefined })), delete: del });
    const fetchFn = vi.fn(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    await fetchNameClip('Benali', 'ary', 'badr', CO_A);
    await forgetNameClips();
    expect(del).toHaveBeenCalledWith(NAME_CACHE);
    await fetchNameClip('Benali', 'ary', 'badr', CO_A);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('a broken Cache Storage does not stop the name', async () => {
    vi.stubGlobal('caches', { open: vi.fn(async () => { throw new Error('quota'); }) });
    vi.stubGlobal('fetch', vi.fn(async () => audio()));
    await expect(fetchNameClip('Benali', 'ary')).resolves.toMatch(/^blob:/);
  });
});

// ---- useSpeak with a name ---------------------------------------------------------------------------------

class FakeAudio extends EventTarget {
  static played: string[] = [];
  constructor(public src: string) { super(); }
  play() {
    FakeAudio.played.push(this.src);
    setTimeout(() => this.dispatchEvent(new Event('ended')), 0);
    return Promise.resolve();
  }
  pause() {}
}

const LATE: SpeechPiece[] = [{ kind: 'phrase', key: 'alert.customer_late', slots: { name: 'Benali', amount: 1_240_000, days: 30 } }];
const CLIPS = buildScript(LATE, 'fr', loadCatalogue()).clips; // without the name
const packUrl = (id: string) => `/voice-pack/v1/ghalia/fr/${encodeURIComponent(`${id}.mp3`)}`;
const FIRST = phraseClipId('alert.customer_late', 'fr', 0); // "Le client " — the name comes right after it

function voiceFetch(name: () => Promise<Response>) {
  return vi.fn(async (url: string) => {
    if (url === '/v1/voice/name') return name();
    expect(url).toBe('/voice-pack/v1/ghalia/fr/manifest.json');
    const clips = Object.fromEntries(CLIPS.map((id) => [id, { file: `${id}.mp3` }]));
    return new Response(JSON.stringify({ clips }), { status: 200 });
  });
}
const nameCalls = (f: ReturnType<typeof voiceFetch>) => f.mock.calls.filter(([u]) => u === '/v1/voice/name').length;

function setup(status: Status = STATUS) {
  const client = createClient(fixtureTransport([fixture(voiceStatus, status)]), {});
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { wrapper };
}

describe('useSpeak with a name', () => {
  beforeEach(() => {
    FakeAudio.played = [];
    vi.stubGlobal('Audio', FakeAudio);
  });

  it('plays phrase part, the name clip, then the rest, in order', async () => {
    expect(CLIPS[0]).toBe(FIRST);
    const fetchFn = voiceFetch(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    const { wrapper } = setup();
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.speak(LATE));
    expect(FakeAudio.played).toEqual([packUrl(FIRST), 'blob:name-1', ...CLIPS.slice(1).map(packUrl)]);
    const call = fetchFn.mock.calls.find(([u]) => u === '/v1/voice/name') as unknown as [string, RequestInit];
    expect(JSON.parse(call[1].body as string)).toEqual({ text: 'Benali', lang: 'fr' });
  });

  it('the second time, the same name is not fetched again', async () => {
    const fetchFn = voiceFetch(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    const { wrapper } = setup();
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.speak(LATE));
    await act(() => result.current.speak(LATE));
    expect(nameCalls(fetchFn)).toBe(1);
    expect(FakeAudio.played.filter((u) => u.startsWith('blob:'))).toHaveLength(2);
  });

  it('a refused name is left out and the rest of the sentence plays', async () => {
    vi.stubGlobal('fetch', voiceFetch(async () => refusal(402, 'voice_budget_reached')));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.speak(LATE));
    expect(FakeAudio.played).toEqual(CLIPS.map(packUrl));
  });

  it('a slow name (over 3 s) is left out and the rest plays', async () => {
    vi.stubGlobal('fetch', voiceFetch(() => new Promise<Response>(() => {})));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const p = result.current.speak(LATE);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    vi.useRealTimers();
    await act(() => p);
    await waitFor(() => expect(FakeAudio.played).toEqual(CLIPS.map(packUrl)));
  });

  it('names off for the company: no request, the sentence plays without the name', async () => {
    const fetchFn = voiceFetch(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    const { wrapper } = setup({ ...STATUS, names: false });
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.speak(LATE));
    expect(nameCalls(fetchFn)).toBe(0);
    expect(FakeAudio.played).toEqual(CLIPS.map(packUrl));
  });
});

describe('<SpeakerButton> when voice is off on the server', () => {
  it('available: false renders nothing (the rest of the screen stays)', async () => {
    const fetchFn = voiceFetch(async () => audio());
    vi.stubGlobal('fetch', fetchFn);
    const { wrapper } = setup({ ...STATUS, available: false });
    render(
      <div>
        <p>12 400,00 DH</p>
        <SpeakerButton pieces={LATE} label="Écouter" />
      </div>,
      { wrapper },
    );
    expect(screen.getByText('12 400,00 DH')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Écouter' })).toBeNull());
    // and stays hidden once voice.status is in (not just while loading)
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'Écouter' })).toBeNull();
  });

  it('available: true shows it', async () => {
    vi.stubGlobal('fetch', voiceFetch(async () => audio()));
    const { wrapper } = setup();
    render(<SpeakerButton pieces={LATE} label="Écouter" />, { wrapper });
    const button = await screen.findByRole('button', { name: 'Écouter' });
    await waitFor(() => expect(button).toHaveAttribute('data-state', 'idle'));
  });
});
