// Voice slice 5 Part C (voice design §8, §8b, §9): the Paramètres "Voix" card. One voice only, Said (key badr):
// one tile with a ▶ sample, no choice, for everyone; the owner also sees this month's voice
// spend against the cap; every user but the
// shop phone picks Darija / French. The sample never breaks the card when the pack is out of reach.
import { companySetVoice, mePermissions, phraseClipId, voiceSetLanguage, voiceStatus, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { appRoutes } from '../../../router';
import { PermissionsProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { adminServer } from '../fixtures';
import { spendLevel, VoiceSection, type VoiceDeps } from '../voice';

type Status = OpOutput<typeof voiceStatus>;
const BASE = { voice: 'badr', language: 'ary', packVersion: 'v1', names: false, listening: false, consented: false, available: true } as const;
const OWNER_STATUS: Status = { ...BASE, spentMicroUsd: 400_000, capMicroUsd: 2_000_000 };
const OWNER_CODES = ['users.manage', 'company.edit', 'sales.view'];
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };

/** voice.status answers from a live state: company.set_voice / voice.set_language change it. */
function voiceServer(start: Status) {
  let state: Status = start;
  return [
    fixture(voiceStatus, () => state),
    fixture(companySetVoice, (i) => {
      state = { ...state, voice: i.voice };
      return { ok: true as const };
    }),
    fixture(voiceSetLanguage, (i) => {
      state = { ...state, language: i.language };
      return { ok: true as const };
    }),
  ];
}

function renderCard(opts: { status?: Status; permissions?: string[]; deps?: VoiceDeps } = {}) {
  const transport = fixtureTransport([fixture(mePermissions, opts.permissions ?? OWNER_CODES), ...voiceServer(opts.status ?? OWNER_STATUS)], SESSION);
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <PermissionsProvider>
        <VoiceSection deps={opts.deps ?? { fetchFn: packFetch(), makeAudio: fakeAudio().make }} />
      </PermissionsProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** A pack server: every voice / language has the sample clip; `down` voices answer 404. */
function packFetch(down: string[] = []) {
  const asked: string[] = [];
  const fn = (async (url: string) => {
    asked.push(url);
    const m = /\/voice-pack\/v1\/(\w+)\/(\w+)\/manifest\.json$/.exec(url);
    if (!m || down.includes(m[1]!)) return new Response('nope', { status: 404 });
    const lang = m[2] as 'ary' | 'fr';
    const id = phraseClipId('voice.sample', lang, 0);
    return new Response(JSON.stringify({ clips: { [id]: { file: `${id}.mp3` } } }), { status: 200 });
  }) as unknown as typeof fetch;
  return Object.assign(fn, { asked });
}

/** Audio stand-in: records the urls played and ends each clip at once. */
function fakeAudio() {
  const played: string[] = [];
  const make = (url: string) => {
    const a = new EventTarget() as EventTarget & { play(): Promise<void>; pause(): void };
    a.play = () => {
      played.push(url);
      setTimeout(() => a.dispatchEvent(new Event('ended')), 0);
      return Promise.resolve();
    };
    a.pause = () => undefined;
    return a as unknown as HTMLAudioElement;
  };
  return { played, make };
}

describe('spend level', () => {
  it('green under 80 %, orange from 80 %, red at 100 %', () => {
    expect(spendLevel(0, 2_000_000)).toBe('ok');
    expect(spendLevel(1_599_999, 2_000_000)).toBe('ok');
    expect(spendLevel(1_600_000, 2_000_000)).toBe('warn');
    expect(spendLevel(1_999_999, 2_000_000)).toBe('warn');
    expect(spendLevel(2_000_000, 2_000_000)).toBe('over');
    expect(spendLevel(3_000_000, 2_000_000)).toBe('over');
  });
});

describe('Voix card', () => {
  it('owner: one voice tile (Mosaid IA, no choice), the spend bar; the name Badr / Ghalia appears nowhere', async () => {
    const { calls } = renderCard();
    expect(await screen.findByRole('img', { name: /^Mosaid IA/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Mosaid IA/ })).toBeNull();
    expect(screen.queryByText(/Badr|Ghalia/)).toBeNull();
    const bar = screen.getByRole('meter', { name: /dépense vocale/i });
    expect(bar).toHaveAttribute('aria-valuenow', '20');
    expect(bar).toHaveAttribute('data-level', 'ok');
    expect(screen.getByText('20 % du plafond du mois utilisé')).toBeInTheDocument();
    expect(screen.queryByText(/USD/)).toBeNull();
    expect(calls('company.set_voice')).toHaveLength(0);
  });

  it('owner: the bar turns orange from 80 % and red at the cap', async () => {
    renderCard({ status: { ...OWNER_STATUS, spentMicroUsd: 2_500_000 } });
    const bar = await screen.findByRole('meter', { name: /dépense vocale/i });
    expect(bar).toHaveAttribute('data-level', 'over');
    expect(bar).toHaveAttribute('aria-valuenow', '100');
  });

  it('a non-owner sees the voice, no spend bar, and cannot change the voice', async () => {
    const { calls } = renderCard({ status: { ...BASE }, permissions: ['users.manage'] });
    expect(await screen.findByRole('img', { name: /^Mosaid IA/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Mosaid IA/ })).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
    expect(calls('company.set_voice')).toHaveLength(0);
  });

  it('a language tile calls voice.set_language; the chosen flag is pressed', async () => {
    const { user, calls } = renderCard({ status: { ...BASE }, permissions: ['sales.view'] });
    const darija = await screen.findByRole('button', { name: /Darija/ });
    const french = screen.getByRole('button', { name: /Français/ });
    expect(darija).toHaveAttribute('aria-pressed', 'true');
    await user.click(french);
    await waitFor(() => expect(calls('voice.set_language').map((c) => c.input)).toEqual([{ language: 'fr' }]));
    await waitFor(() => expect(screen.getByRole('button', { name: /Français/ })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('the shop phone has no language tiles', async () => {
    renderCard({ status: { ...BASE }, permissions: ['stock.view_movements', 'production.draft'] });
    expect(await screen.findByRole('img', { name: /^Mosaid IA/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Darija/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Français/ })).toBeNull();
  });

  it('▶ plays the sample in that voice and the user\'s language; nothing plays before the tap', async () => {
    const audio = fakeAudio();
    const fetchFn = packFetch();
    const { user, calls } = renderCard({ status: { ...OWNER_STATUS, language: 'fr' }, deps: { fetchFn, makeAudio: audio.make } });
    const play = await screen.findByRole('button', { name: /Écouter Mosaid IA/ });
    expect(audio.played).toEqual([]);
    await user.click(play);
    const id = phraseClipId('voice.sample', 'fr', 0);
    await waitFor(() => expect(audio.played).toEqual([`/voice-pack/v1/badr/fr/${encodeURIComponent(`${id}.mp3`)}`]));
    // listening is not choosing
    expect(calls('company.set_voice')).toHaveLength(0);
  });

  it('a pack out of reach: that ▶ is crossed out, the card still works', async () => {
    const { user, calls } = renderCard({ deps: { fetchFn: packFetch(['badr']), makeAudio: fakeAudio().make } });
    const play = await screen.findByRole('button', { name: /Écouter Mosaid IA/ });
    await user.click(play);
    await waitFor(() => expect(play).toHaveAttribute('data-off', 'true'));
    expect(play.getAttribute('title')).toMatch(/pas disponible/i);
    expect(calls('company.set_voice')).toHaveLength(0);
  });

  it('a crossed-out ▶ is never dead: the next tap tries again, and coming back online clears it (review fix)', async () => {
    const down = ['badr'];
    const audio = fakeAudio();
    const { user } = renderCard({ deps: { fetchFn: packFetch(down), makeAudio: audio.make } });
    const play = await screen.findByRole('button', { name: /Écouter Mosaid IA/ });
    await user.click(play);
    await waitFor(() => expect(play).toHaveAttribute('data-off', 'true'));
    expect(play).not.toBeDisabled();
    down.length = 0; // the connection is back
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(play).not.toHaveAttribute('data-off', 'true'));
    await user.click(play);
    await waitFor(() => expect(audio.played).toHaveLength(1));
  });

  it('voice.status fails: a plain error with Réessayer, nothing thrown', async () => {
    const transport = fixtureTransport([fixture(mePermissions, OWNER_CODES)], SESSION);
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <PermissionsProvider>
          <VoiceSection />
        </PermissionsProvider>
      </SessionGate>,
    );
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});

describe('Paramètres généraux', () => {
  it('holds the Voix section', async () => {
    const admin = adminServer();
    const transport = fixtureTransport([fixture(mePermissions, OWNER_CODES), ...companyServer({ isOwner: true }), ...voiceServer(OWNER_STATUS), ...admin.entries], { ...SESSION, ...admin.routes });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/parametres/general?section=voix'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <RouterProvider router={router} />
      </SessionGate>,
    );
    const section = await screen.findByRole('region', { name: 'Voix' });
    expect(await within(section).findByRole('img', { name: /^Mosaid IA/ })).toBeInTheDocument();
  });
});
