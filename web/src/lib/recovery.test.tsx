// A page that failed to load comes back without a click, and never hammers the server, a refusal or a write.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../api/errors';
import '../i18n';
import { ErrorState } from '../views/states/states';
import { canPass, isMissingFile, MAX_READS, resetRecovery, SCREEN_FILE } from './recovery';

const network = new ApiFailure(0, 'network');
let up = true;
const probe = vi.fn(async () => {
  if (!up) throw new TypeError('Failed to fetch');
  return new Response('{}', { status: 200 });
});
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', probe);
  up = true;
  probe.mockClear();
});
afterEach(() => {
  cleanup();
  resetRecovery();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('what can pass by itself', () => {
  it.each([
    [network, true],
    [new ApiFailure(0, 'network', undefined, 'timeout'), true],
    [new ApiFailure(0, 'network', undefined, 'cancelled'), false],
    [new ApiFailure(502, 'unknown_code'), true],
    [new ApiFailure(429, 'rate_limited'), true],
    [new ApiFailure(403, 'account_blocked'), false],
    [new ApiFailure(404, 'not_found'), false],
    [new ApiFailure(0, 'invalid_input'), false],
    [new TypeError('x is undefined'), false],
    [new TypeError('Failed to fetch dynamically imported module: /assets/a.js'), true],
    [null, false],
  ])('%s: %s', (e, yes) => expect(canPass(e)).toBe(yes));

  it('knows a missing file in the words of each browser', () => {
    for (const m of ['Failed to fetch dynamically imported module: x', 'error loading dynamically imported module: x', 'Importing a module script failed.', 'Unable to preload CSS for /assets/a.css'])
      expect(isMissingFile(new Error(m))).toBe(true);
    expect(isMissingFile(new ApiFailure(0, 'network', undefined, SCREEN_FILE))).toBe(true);
    expect(isMissingFile(network)).toBe(false);
  });
});

describe('ErrorState', () => {
  const loop = () => screen.getByRole('alert').querySelector('.o-loop');

  it('turns, waits for the server, then reads the page again once', async () => {
    up = false;
    const retry = vi.fn();
    render(<ErrorState error={network} onRetry={retry} />);
    expect(loop()).not.toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Nouvel essai automatique');
    await pass(60_000);
    expect(probe.mock.calls.length).toBeGreaterThan(2);
    expect(probe.mock.calls.length).toBeLessThan(7);
    expect(retry).not.toHaveBeenCalled();
    expect(loop()).not.toBeNull();
    up = true;
    await pass(37_000);
    expect(retry).toHaveBeenCalled();
  });

  it('asks the server once for ten failed parts', async () => {
    const retry = vi.fn();
    render(<>{Array.from({ length: 10 }, (_, i) => <ErrorState key={i} error={network} onRetry={retry} />)}</>);
    await pass(3_700);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(10);
  });

  it('gives up on a page that keeps failing while the server answers, also when it is drawn again', async () => {
    const retry = vi.fn();
    const failure = new ApiFailure(500, 'internal');
    const page = () => <ErrorState error={failure} onRetry={retry} />;
    const { unmount } = render(page());
    await pass(3_700);
    unmount(); // the skeleton of the new try
    render(page());
    await pass(10 * 60_000);
    expect(retry).toHaveBeenCalledTimes(MAX_READS);
    expect(loop()).toBeNull();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });

  it('tries at once when the connection is back, and nothing after the page is left', async () => {
    const retry = vi.fn();
    const { unmount } = render(<ErrorState error={network} onRetry={retry} />);
    window.dispatchEvent(new Event('online'));
    await pass(0);
    expect(retry).toHaveBeenCalledTimes(1);
    unmount();
    await pass(120_000);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('never tries a refusal again, nor a failure with nothing to read again', async () => {
    const retry = vi.fn();
    render(<ErrorState error={new ApiFailure(403, 'forbidden_role')} onRetry={retry} />);
    render(<ErrorState error={network} />);
    await pass(120_000);
    expect(probe).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
    expect(document.querySelector('.o-loop')).toBeNull();
  });

  it('opens the page again for a missing file, three times at most', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, pathname: '/', reload });
    const file = new TypeError('Failed to fetch dynamically imported module: /assets/a.js');
    for (let i = 0; i < 5; i++) {
      render(<ErrorState error={file} onRetry={() => undefined} />);
      await pass(3_700);
      cleanup();
      resetRecovery(); // a reload empties the memory of the page
    }
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it('never reloads by itself when the browser cannot keep the count (storage full or off); the button still does', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, pathname: '/', reload });
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    render(<ErrorState error={new TypeError('Failed to fetch dynamically imported module: /assets/a.js')} />);
    expect(loop()).not.toBeNull();
    await pass(120_000);
    expect(reload).not.toHaveBeenCalled();
    expect(loop()).toBeNull();
    act(() => screen.getByRole('button', { name: 'Réessayer' }).click());
    expect(reload).toHaveBeenCalledTimes(1);
    full.mockRestore();
  });
});
