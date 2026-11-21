import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n';
import SaidChatBox from '../SaidChatBox';

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  void i18n.changeLanguage('fr');
});

describe('SaidChatBox', () => {
  it('streams SSE deltas and renders Moroccan Western digits', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        sseStream([
          'event: thinking\ndata: {"round":1}\n\n',
          'event: tool\ndata: {"name":"caisses"}\n\n',
          'event: delta\ndata: {"text":"Caisse principale : "}\n\n',
          'event: delta\ndata: {"text":"12 450,00 DH."}\n\n',
          'event: done\ndata: {"reason":"ok"}\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );

    render(<SaidChatBox onClose={vi.fn()} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Combien en caisse ?' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getByText('Caisse principale : 12 450,00 DH.')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/said-chat/ask',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      }),
    );
  });

  it('shows thinking state and aborts cleanly when Stop is clicked', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    render(<SaidChatBox onClose={vi.fn()} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Factures impayées ?' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText('Said réfléchit…')).toBeTruthy();
    const stopBtn = screen.getByRole('button', { name: 'Arrêter' });
    fireEvent.click(stopBtn);

    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
      expect(screen.queryByText('Said réfléchit…')).toBeNull();
    });
  });

  it('shows clear FR and AR messages when AI budget is exceeded or rate limited', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'ai_budget_exceeded' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    );

    render(<SaidChatBox onClose={vi.fn()} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Caisse ?' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText(/budget IA de l'entreprise est atteint/i)).toBeTruthy();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'rate_limited' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
    );
    fireEvent.change(input, { target: { value: 'Encore ?' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText(/limite de questions autorisées/i)).toBeTruthy();
  });
});
