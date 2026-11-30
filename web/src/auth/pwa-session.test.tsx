import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../api/query';
import { cookieTransport, fixtureTransport, type RouteFixtures } from '../api/transport';
import { SessionProvider, useSession, type SessionValue } from './session';
import { authApi, normaliseShortCode } from './web-api';

const QR_CODE = 'A'.repeat(20) + 'b'.repeat(20) + '_-9';

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as Navigator & { standalone?: boolean }).standalone;
});

describe('normaliseShortCode', () => {
  it('converts Arabic-Indic and Extended Arabic-Indic digits and strips whitespace/hyphens/bidi marks', () => {
    expect(normaliseShortCode('1234 5678 9012')).toBe('123456789012');
    expect(normaliseShortCode('1234-5678-9012')).toBe('123456789012');
    expect(normaliseShortCode('٠١٢٣ ٤٥٦٧ ٨٩٠١')).toBe('012345678901');
    expect(normaliseShortCode('۰۱۲۳ ۴۵۶۷ ۸۹۰۱')).toBe('012345678901');
    expect(normaliseShortCode('\u200E١٢٣٤\u00A05678\u200F۹۰۱۲')).toBe('123456789012');
    // Invalid characters are not silently dropped so schema validation rejects them
    expect(normaliseShortCode('1234abc56789')).toBe('1234abc56789');
  });
});

describe('cookieTransport standalone header', () => {
  it('sends X-Mosaid-Display: standalone dynamically only when isStandalone() is true', async () => {
    let standalone = false;
    vi.stubGlobal('matchMedia', vi.fn((q: string) => ({ matches: standalone && q === '(display-mode: standalone)' })));

    const seen: Record<string, string>[] = [];
    const fakeFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      seen.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const t = cookieTransport({ base: '', fetch: fakeFetch as unknown as typeof fetch });
    await t.get('/v1/web/session?welcome=1&app=1');
    await t.post('/v1/web/enrol/short', { code: '123456789012' });
    expect(seen[0]).not.toHaveProperty('X-Mosaid-Display');
    expect(seen[1]).not.toHaveProperty('X-Mosaid-Display');

    standalone = true;
    await t.get('/v1/web/session?welcome=1&app=1');
    await t.post('/v1/web/enrol/short', { code: '123456789012' });
    await t.upload!('/v1/files', new Blob(['x']));
    expect(seen[2]).toMatchObject({ 'X-Mosaid-Web': '1', 'X-Mosaid-Display': 'standalone' });
    expect(seen[3]).toMatchObject({ 'X-Mosaid-Web': '1', 'X-Mosaid-Display': 'standalone' });
    expect(seen[4]).toMatchObject({ 'X-Mosaid-Web': '1', 'X-Mosaid-Display': 'standalone' });
  });
});

describe('authApi & SessionProvider PWA plumbing', () => {
  function mountSession(routes: RouteFixtures) {
    const transport = fixtureTransport([], routes);
    let current: SessionValue | null = null;
    function Probe() {
      current = useSession();
      return null;
    }
    render(
      <SessionProvider transport={transport} queryClient={createQueryClient()}>
        <Probe />
      </SessionProvider>,
    );
    return { transport, get: () => current! };
  }

  it('requests /v1/web/session?welcome=1&app=1 and exposes pwa mode (default off, on, kill)', async () => {
    const offCase = mountSession({ 'GET /v1/web/session?welcome=1&app=1': { status: 200, body: { state: 'no_device' } } });
    await waitFor(() => expect(offCase.get().view).toBe('no_device'));
    expect(offCase.get().pwa).toBe('off');
    expect(offCase.transport.calls[0]?.name).toBe('GET /v1/web/session?welcome=1&app=1');

    const onCase = mountSession({
      'GET /v1/web/session?welcome=1&app=1': { status: 200, body: { state: 'signed_in', displayName: 'Nadia', pwa: 'on' } },
    });
    await waitFor(() => expect(onCase.get().view).toBe('signed_in'));
    expect(onCase.get().pwa).toBe('on');

    const killCase = mountSession({
      'GET /v1/web/session?welcome=1&app=1': { status: 200, body: { state: 'no_device', pwa: 'kill' } },
    });
    await waitFor(() => expect(killCase.get().view).toBe('no_device'));
    expect(killCase.get().pwa).toBe('kill');
  });

  it('exposes enrolShort on both authApi and SessionProvider and normalises Arabic-Indic digits', async () => {
    const { transport, get } = mountSession({
      'GET /v1/web/session?welcome=1&app=1': { status: 200, body: { state: 'no_device', pwa: 'on' } },
      'POST /v1/web/enrol/short': { status: 200, body: { needsPin: true } },
    });
    await waitFor(() => expect(get().view).toBe('no_device'));

    const res = await get().enrolShort('١٢٣٤ ٥٦٧٨ ٩٠١٢');
    expect(res).toEqual({ needsPin: true });
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/enrol/short')).toEqual({
      name: 'POST /v1/web/enrol/short',
      input: { code: '123456789012' },
    });

    // Rejects malformed code client-side without calling transport
    const api = authApi(transport);
    await expect(api.enrolShort('1234')).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('captures enrolApp on mount and cleans ?app=1 and #c= from URL while keeping other query params', async () => {
    window.history.replaceState(null, '', `/enrol?app=1&keep=yes#c=${QR_CODE}`);
    const { get } = mountSession({
      'GET /v1/web/session?welcome=1&app=1': { status: 200, body: { state: 'no_device' } },
    });
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(get().view).toBe('enrol');
    expect(get().enrolCode).toBe(QR_CODE);
    expect(get().enrolApp).toBe(true);
    expect(window.location.search).toBe('?keep=yes');
    expect(window.location.hash).toBe('');
  });

  it('sets enrolApp to false when ?app=1 is absent', async () => {
    window.history.replaceState(null, '', `/enrol#c=${QR_CODE}`);
    const { get } = mountSession({
      'GET /v1/web/session?welcome=1&app=1': { status: 200, body: { state: 'no_device' } },
    });
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(get().enrolApp).toBe(false);
    expect(window.location.search).toBe('');
  });
});
