// Speaker (voice slice 5, part B): useVoice / useSpeak / <SpeakerButton>. The pack manifest comes from a
// stubbed fetch and the clips "play" in a fake Audio, so nothing real is fetched or heard.
import { voiceStatus, type OpOutput } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { buildScript, loadCatalogue, type SpeechPiece } from '../script';
import { SpeakerButton } from '../SpeakerButton';
import { resetVoicePacks, useSpeak, useVoice } from '../useVoice';

const STATUS: OpOutput<typeof voiceStatus> = {
  voice: 'ghalia', language: 'fr', packVersion: 'v1', names: false, listening: false, consented: false, available: true,
};
const PIECES: SpeechPiece[] = [{ kind: 'amount', centimes: 45_000 }, { kind: 'days', n: 12 }];
const CLIPS = buildScript(PIECES, 'fr', loadCatalogue()).clips;
const URLS = CLIPS.map((id) => `/voice-pack/v1/ghalia/fr/${encodeURIComponent(`${id}.mp3`)}`);

/** Fake <audio>: records what plays; ends by itself unless `hold` is set (then it plays until paused). */
class FakeAudio extends EventTarget {
  static played: string[] = [];
  static paused = 0;
  static hold = false;
  constructor(public src: string) { super(); }
  play() {
    FakeAudio.played.push(this.src);
    if (!FakeAudio.hold) setTimeout(() => this.dispatchEvent(new Event('ended')), 0);
    return Promise.resolve();
  }
  pause() { FakeAudio.paused++; }
}

function manifestFetch(ok = true) {
  return vi.fn(async (url: string) => {
    if (!ok) throw new TypeError('Failed to fetch');
    expect(url).toBe('/voice-pack/v1/ghalia/fr/manifest.json');
    const clips = Object.fromEntries(CLIPS.map((id) => [id, { file: `${id}.mp3` }]));
    return new Response(JSON.stringify({ clips }), { status: 200 });
  });
}

function setup(entries: FixtureEntry[] = [fixture(voiceStatus, STATUS)]) {
  const client = createClient(fixtureTransport(entries), {});
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { wrapper };
}

beforeEach(() => {
  resetVoicePacks();
  FakeAudio.played = [];
  FakeAudio.paused = 0;
  FakeAudio.hold = false;
  vi.stubGlobal('Audio', FakeAudio);
});
afterEach(() => vi.unstubAllGlobals());

describe('useVoice', () => {
  it('defaults to badr / ary while loading, then follows voice.status', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useVoice(), { wrapper });
    expect(result.current).toMatchObject({ voice: 'badr', language: 'ary', ready: false });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current).toMatchObject({ voice: 'ghalia', language: 'fr', status: STATUS });
  });

  it('keeps the defaults when voice.status fails', async () => {
    const { wrapper } = setup([failure(voiceStatus, 403, 'forbidden_role')]);
    const { result } = renderHook(() => useVoice(), { wrapper });
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current).toMatchObject({ voice: 'badr', language: 'ary', ready: false });
  });
});

describe('useSpeak', () => {
  it('loads the pack once per voice + language', async () => {
    const fetchFn = manifestFetch();
    vi.stubGlobal('fetch', fetchFn);
    const { wrapper } = setup();
    const a = renderHook(() => useSpeak(), { wrapper });
    const b = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(a.result.current.available).toBe(true));
    await waitFor(() => expect(b.result.current.available).toBe(true));
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('speak() plays the clips in order and moves the index', async () => {
    vi.stubGlobal('fetch', manifestFetch());
    const { wrapper } = setup();
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.speak(PIECES));
    expect(FakeAudio.played).toEqual(URLS);
    expect(result.current.speaking).toBe(false);
    expect(result.current.index).toBe(-1);
  });

  it('a pack missing one piece plays nothing (never half a sentence) (review fix)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      const clips = Object.fromEntries(CLIPS.slice(1).map((id) => [id, { file: `${id}.mp3` }]));
      return new Response(JSON.stringify({ clips }), { status: 200 });
    }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSpeak(), { wrapper });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.speak(PIECES));
    expect(FakeAudio.played).toEqual([]);
  });
});

describe('<SpeakerButton>', () => {
  it('a tap plays the right urls in order', async () => {
    vi.stubGlobal('fetch', manifestFetch());
    const { wrapper } = setup();
    render(<SpeakerButton pieces={PIECES} label="Écouter le montant" />, { wrapper });
    const button = screen.getByRole('button', { name: 'Écouter le montant' });
    await waitFor(() => expect(button).toHaveAttribute('data-state', 'idle'));
    fireEvent.click(button);
    await waitFor(() => expect(FakeAudio.played).toEqual(URLS));
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'));
  });

  it('a second tap while speaking stops', async () => {
    vi.stubGlobal('fetch', manifestFetch());
    FakeAudio.hold = true;
    const { wrapper } = setup();
    render(<SpeakerButton pieces={PIECES} label="Écouter" />, { wrapper });
    const button = screen.getByRole('button', { name: 'Écouter' });
    await waitFor(() => expect(button).toHaveAttribute('data-state', 'idle'));
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    expect(FakeAudio.played).toEqual([URLS[0]]);
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'));
    expect(FakeAudio.paused).toBe(1);
    expect(FakeAudio.played).toEqual([URLS[0]]);
  });

  it('pack not reachable: crossed-out, disabled, explained; the screen still renders', async () => {
    vi.stubGlobal('fetch', manifestFetch(false));
    const { wrapper } = setup();
    render(
      <div>
        <p>12 400,00 DH</p>
        <SpeakerButton pieces={PIECES} label="Écouter" />
      </div>,
      { wrapper },
    );
    const button = screen.getByRole('button', { name: 'Écouter' });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('data-state', 'off');
    expect(button.getAttribute('title')).toMatch(/voix/i);
    expect(button.querySelector('.mo-speaker__cross')).not.toBeNull();
    expect(screen.getByText('12 400,00 DH')).toBeInTheDocument();
    fireEvent.click(button);
    expect(FakeAudio.played).toEqual([]);
  });

  it('crossed-out speaker comes back when the device is online again', async () => {
    vi.stubGlobal('fetch', manifestFetch(false));
    const { wrapper } = setup();
    render(<SpeakerButton pieces={PIECES} label="Écouter" />, { wrapper });
    const button = screen.getByRole('button', { name: 'Écouter' });
    await waitFor(() => expect(button).toHaveAttribute('data-state', 'off'));
    vi.stubGlobal('fetch', manifestFetch());
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(button).toHaveAttribute('data-state', 'idle'));
    expect(button).toBeEnabled();
  });

  it('can speak in another voice than the company one (Paramètres preview)', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      expect(url).toBe('/voice-pack/v1/badr/fr/manifest.json');
      return new Response(JSON.stringify({ clips: { 'fr.p.voice.sample.0': { file: 'fr.p.voice.sample.0.mp3' } } }));
    });
    vi.stubGlobal('fetch', fetchFn);
    const { wrapper } = setup();
    render(<SpeakerButton pieces={[{ kind: 'phrase', key: 'voice.sample' }]} label="Badr" voice="badr" />, { wrapper });
    const button = screen.getByRole('button', { name: 'Badr' });
    await waitFor(() => expect(button).toHaveAttribute('data-state', 'idle'));
    fireEvent.click(button);
    await waitFor(() => expect(FakeAudio.played).toEqual(['/voice-pack/v1/badr/fr/fr.p.voice.sample.0.mp3']));
  });
});
