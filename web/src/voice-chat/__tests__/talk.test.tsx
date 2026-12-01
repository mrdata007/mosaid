// "Parler à Mosaid IA" on screen (plan §5 Web S4): the mic button only for the owner once the server and the company
// switch are on; the notice before the first conversation on a device (refusing starts nothing); mic refused;
// start refusals; the countdown; end reasons; tab hidden = stop; the Réglages switch (notice + PIN on, no PIN off).
// Fake fetch (fixture transport), fake WebSocket (global stub), fake mic / playback. No network, no audio.
import { mePermissions } from '@erp/contract';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type Answer, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { accueilServer, OWNER } from '../../apps/accueil/fixtures';
import { companyServer } from '../../apps/fixtures';
import { APPS } from '../../apps/registry';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../../shell/context';
import { companyDisableVoiceChat, companyEnableVoiceChat, voiceChatStatus, VOICE_CHAT_NOTICE_VERSION, type VoiceChatStatus } from '../ops';
import { NOTICE_BODY, NOTICE_TITLE, MIC_REFUSED, endReasonMessage, startErrorMessage } from '../strings';
import { TalkToSaid } from '../TalkToSaid';
import { noticeSeen } from '../useVoiceChat';
import { VoiceChatSetting } from '../VoiceChatSetting';
import { fakeMic, fakePlayback, FakeSocket, micRefused, type FakeMic, type FakePlayback } from './fakes';

const ON: VoiceChatStatus = { available: true, on: true, isOwner: true, monthSecondsLeft: 3600, daySecondsLeft: 1200, busy: false, budgetBlocked: false };
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const STARTED: Answer = { status: 200, body: { sessionId: '00000000-0000-4000-8000-000000000001', ticket: 'T1', maxSeconds: 300 } };

function renderTalk(opts: { status?: VoiceChatStatus | FixtureEntry; start?: Answer; openMic?: () => Promise<FakeMic> } = {}) {
  const mic = fakeMic();
  const playback: FakePlayback = fakePlayback();
  const openMic = vi.fn(opts.openMic ?? (() => Promise.resolve(mic)));
  const status = opts.status && 'op' in opts.status ? opts.status : fixture(voiceChatStatus, (opts.status as VoiceChatStatus | undefined) ?? ON);
  const transport = fixtureTransport([status], { ...SESSION, 'POST /v1/voice-chat/start': opts.start ?? STARTED });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <TalkToSaid audio={{ openMic, openPlayback: () => playback }} />
    </SessionGate>,
  );
  const starts = () => transport.calls.filter((c) => c.name === 'POST /v1/voice-chat/start');
  return { user: userEvent.setup(), mic, playback, openMic, starts, transport };
}

const talkButton = () => screen.findByRole('button', { name: 'Parler à Mosaid IA' });

async function acceptNotice(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await talkButton());
  await user.click(await screen.findByRole('button', { name: "J'ai compris, parler à Mosaid IA" }));
}

beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

describe('Parler à Mosaid IA button', () => {
  it.each([
    ['server flag off', { ...ON, available: false }],
    ['company switch off', { ...ON, on: false }],
    ['not the owner', { ...ON, isOwner: false }],
  ])('absent when %s', async (_name, status) => {
    const { transport } = renderTalk({ status });
    await waitFor(() => expect(transport.calls.some((c) => c.name === voiceChatStatus.name)).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Parler à Mosaid IA' })).not.toBeInTheDocument();
  });

  it('absent when voice_chat.status fails (routes off: 404)', async () => {
    const { transport } = renderTalk({ status: failure(voiceChatStatus, 404, 'not_found') });
    await waitFor(() => expect(transport.calls.some((c) => c.name === voiceChatStatus.name)).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Parler à Mosaid IA' })).not.toBeInTheDocument();
  });

  it('first use shows the notice; refusing starts nothing (no mic, no /start, no socket)', async () => {
    const { user, openMic, starts } = renderTalk();
    await user.click(await talkButton());
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(NOTICE_TITLE);
    expect(dialog).toHaveTextContent(NOTICE_BODY);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(openMic).not.toHaveBeenCalled();
    expect(starts()).toHaveLength(0);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(noticeSeen()).toBe(false);
  });

  it('accepting the notice starts: mic, POST /start, socket on /v1/voice-chat/ws with the ticket first; next time no notice', async () => {
    const { user, mic, openMic, starts } = renderTalk();
    await acceptNotice(user);
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(openMic).toHaveBeenCalledOnce();
    expect(starts()).toHaveLength(1);
    const ws = FakeSocket.last();
    expect(ws.url).toMatch(/^ws:\/\/[^/]+\/v1\/voice-chat\/ws$/);
    expect(ws.url).not.toContain('T1');
    act(() => ws.open());
    expect(ws.texts()).toEqual([{ type: 'start', ticket: 'T1' }]);
    act(() => ws.text({ type: 'ready', maxSeconds: 300 }));
    expect(await screen.findByRole('button', { name: 'Mosaid IA vous écoute' })).toHaveAttribute('aria-pressed', 'true');
    act(() => ws.text({ type: 'thinking' }));
    expect(screen.getByRole('button', { name: 'Mosaid IA cherche…' })).toBeInTheDocument();
    act(() => ws.audio(2400));
    expect(screen.getByRole('button', { name: 'Mosaid IA parle' })).toBeInTheDocument();

    // tap = stop
    await user.click(screen.getByRole('button', { name: 'Mosaid IA parle' }));
    expect(ws.texts()).toContainEqual({ type: 'stop' });
    expect(mic.stopped).toBe(true);
    act(() => ws.text({ type: 'end', reason: 'user_stop' }));
    expect(await talkButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // second conversation on this device: straight in
    expect(noticeSeen()).toBe(true);
    await user.click(await talkButton());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
  });

  it('mic refused: "Autorisez le micro pour parler à Mosaid IA." and /start is not called', async () => {
    const { user, starts } = renderTalk({ openMic: micRefused });
    await acceptNotice(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(MIC_REFUSED);
    expect(starts()).toHaveLength(0);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it.each(['voice_minutes_reached', 'ai_budget_exceeded', 'voice_chat_busy', 'voice_chat_off', 'forbidden_role'])('start refused with %s: its sentence, no socket', async (code) => {
    const { user, mic } = renderTalk({ start: { status: code === 'forbidden_role' ? 403 : 409, body: { code } } });
    await acceptNotice(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(startErrorMessage(code));
    expect(FakeSocket.instances).toHaveLength(0);
    expect(mic.stopped).toBe(true);
  });

  it('ending shows the countdown; end { cap } says why', async () => {
    const { user } = renderTalk();
    await acceptNotice(user);
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const ws = FakeSocket.last();
    act(() => {
      ws.open();
      ws.text({ type: 'ready', maxSeconds: 300 });
    });
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    act(() => ws.text({ type: 'ending', secondsLeft: 20 }));
    expect(screen.getByRole('timer')).toHaveTextContent('Fin dans 20 s');
    act(() => ws.text({ type: 'end', reason: 'cap' }));
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(endReasonMessage('cap')!);
  });

  it('server audio then interrupted: the playback is emptied at once', async () => {
    const { user, playback } = renderTalk();
    await acceptNotice(user);
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const ws = FakeSocket.last();
    act(() => {
      ws.open();
      ws.text({ type: 'ready', maxSeconds: 300 });
      ws.audio(4800);
    });
    expect(playback.queued).toBe(4800);
    act(() => ws.text({ type: 'interrupted' }));
    expect(playback.queued).toBe(0);
    expect(screen.getByRole('button', { name: 'Mosaid IA vous écoute' })).toBeInTheDocument();
  });

  it('tab hidden: stop is sent and the mic released', async () => {
    const { user, mic } = renderTalk();
    await acceptNotice(user);
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const ws = FakeSocket.last();
    act(() => {
      ws.open();
      ws.text({ type: 'ready', maxSeconds: 300 });
    });
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    vis.mockRestore();
    expect(ws.texts()).toContainEqual({ type: 'stop' });
    expect(mic.stopped).toBe(true);
  });

  it('on Accueil: the button sits on the page for the owner once on', async () => {
    const transport = fixtureTransport([fixture(voiceChatStatus, ON), fixture(mePermissions, OWNER), ...companyServer({ isOwner: true }), ...accueilServer(OWNER, {})], SESSION);
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/accueil/accueil'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider apps={APPS} views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    // the Accueil screen is a lazy chunk: its first load can take a while on a busy machine
    expect(await screen.findByRole('button', { name: 'Parler à Mosaid IA' }, { timeout: 15_000 })).toBeInTheDocument();
  });
});

describe('Réglages › Voix › Parler à Mosaid IA', () => {
  function renderSetting(entries: FixtureEntry[]) {
    const transport = fixtureTransport(entries, { ...SESSION, 'POST /v1/web/step-up': { status: 200, body: { ok: true } } });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <VoiceChatSetting />
      </SessionGate>,
    );
    return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name), transport };
  }

  it.each([
    ['server flag off', { ...ON, available: false }],
    ['not the owner', { ...ON, isOwner: false }],
  ])('absent when %s', async (_n, status) => {
    const { transport } = renderSetting([fixture(voiceChatStatus, status)]);
    await waitFor(() => expect(transport.calls.some((c) => c.name === voiceChatStatus.name)).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('off: "Activer Parler à Mosaid IA"; the switch shows the notice, Annuler sends nothing', async () => {
    const { user, calls } = renderSetting([fixture(voiceChatStatus, { ...ON, on: false }), fixture(companyEnableVoiceChat, { ok: true })]);
    const sw = await screen.findByRole('switch', { name: 'Activer Parler à Mosaid IA' });
    expect(sw).not.toBeChecked();
    await user.click(sw);
    expect(await screen.findByRole('dialog')).toHaveTextContent(NOTICE_BODY);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(calls(companyEnableVoiceChat.name)).toHaveLength(0);
  });

  it('turning on: notice, then the PIN step-up (pin_required), then company.enable_voice_chat with the notice version', async () => {
    let on = false;
    const { user, calls } = renderSetting([
      fixture(voiceChatStatus, () => ({ ...ON, on })),
      failure(companyEnableVoiceChat, 401, 'pin_required'),
      fixture(companyEnableVoiceChat, () => {
        on = true;
        return { ok: true as const };
      }),
    ]);
    await user.click(await screen.findByRole('switch', { name: 'Activer Parler à Mosaid IA' }));
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect(await screen.findByText('Confirmez avec votre code PIN')).toBeInTheDocument();
    expect(calls(companyEnableVoiceChat.name)).toEqual([{ name: companyEnableVoiceChat.name, input: { noticeVersion: VOICE_CHAT_NOTICE_VERSION } }]);
  });

  it('turning on with a fresh PIN: enabled, the line says the minutes left', async () => {
    let on = false;
    const { user, calls } = renderSetting([
      fixture(voiceChatStatus, () => ({ ...ON, on })),
      fixture(companyEnableVoiceChat, () => {
        on = true;
        return { ok: true as const };
      }),
    ]);
    await user.click(await screen.findByRole('switch', { name: 'Activer Parler à Mosaid IA' }));
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect(await screen.findByRole('switch', { name: 'Désactiver Parler à Mosaid IA' })).toBeChecked();
    expect(screen.getByText(/60 min ce mois-ci et 20 min aujourd'hui/)).toBeInTheDocument();
    expect(calls(companyEnableVoiceChat.name)).toHaveLength(1);
  });

  it('turning off: no notice, no PIN, company.disable_voice_chat at once', async () => {
    let on = true;
    const { user, calls } = renderSetting([
      fixture(voiceChatStatus, () => ({ ...ON, on })),
      fixture(companyDisableVoiceChat, () => {
        on = false;
        return { ok: true as const };
      }),
    ]);
    await user.click(await screen.findByRole('switch', { name: 'Désactiver Parler à Mosaid IA' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('switch', { name: 'Activer Parler à Mosaid IA' })).not.toBeChecked();
    expect(calls(companyDisableVoiceChat.name)).toEqual([{ name: companyDisableVoiceChat.name, input: {} }]);
  });
});
