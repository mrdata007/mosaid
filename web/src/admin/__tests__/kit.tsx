// Test kit for the admin screens: a fake /admin/v1 server (per "METHOD /path" a queue of answers, the last one
// repeats; unknown route -> 404 not_found) and the app rendered at a path with a signed-in staff member.
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, vi } from 'vitest';
import { AdminApp } from '../AdminApp';
import { adminI18n } from '../i18n';
import { AdminSessionProvider } from '../session';

export type Answer = { status: number; body?: unknown };
export type Handler = Answer | ((body: unknown, query: URLSearchParams) => Answer);

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

export const ME = '00000000-0000-4000-8000-000000000001';

/** onboarding: the program holds PIN_PEPPER (slice A8; off by default here). */
export const sessionAs = (role: 'lecture' | 'exploitation' | 'admin', onboarding = false): Answer => ({
  status: 200,
  body: { staffId: ME, email: 'ali@mosaid.ma', displayName: 'Ali', role, mustChangePassword: false, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), onboarding },
});
export const fail = (status: number, code: string): Answer => ({ status, body: { code } });
export const ok = (body: unknown): Answer => ({ status: 200, body });

/**
 * What the staff PIN card and the module switches (they use their own client, on the global fetch) get when a test
 * does not script them, so a screen test that is not about them sees no stray error line.
 */
function defaultAnswer(method: string, path: string): Answer {
  if (method === 'GET' && path === '/pin/status') return ok({ hasPin: true, verifiedUntil: null, lockedUntil: null, attemptsLeft: 5 });
  const m = /^\/companies\/[^/]+\/modules$/.exec(path);
  if (method === 'GET' && m) return ok({ companyId: path.split('/')[2], modules: { btp: true, marches: true, ubl: true, paie: true, depots: true } });
  return fail(404, 'not_found');
}

afterEach(() => vi.unstubAllGlobals());

export function fakeServer(routes: Record<string, Handler[]>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/admin\/v1/, '');
    const [path = '', qs = ''] = url.split('?');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const query = new URLSearchParams(qs);
    calls.push({ method, path, query, body });
    const q = routes[`${method} ${path}`];
    const a: Answer = !q || q.length === 0 ? defaultAnswer(method, path) : (() => {
      const h = q.length > 1 ? q.shift()! : q[0]!;
      return typeof h === 'function' ? h(body, query) : h;
    })();
    const file = a.body instanceof Blob ? a.body : null; // a file answer (WhatsApp inbox)
    const text = a.body === undefined || file ? '' : JSON.stringify(a.body);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text, blob: async () => file ?? new Blob([text]) } as unknown as Response;
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

let ids = 0;
export const newId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

export function renderAdmin(routes: Record<string, Handler[]>, path: string) {
  const server = fakeServer(routes);
  vi.stubGlobal('fetch', server.fetch); // the staff PIN / module client reads the global fetch
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={adminI18n}>
      <MemoryRouter initialEntries={[path]}>
        <AdminSessionProvider apiOptions={{ fetch: server.fetch, newId }}>
          <AdminApp />
        </AdminSessionProvider>
      </MemoryRouter>
    </I18nextProvider>,
  );
  return { ...server, user };
}

export const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
export const OWNER_ID = '22222222-2222-4222-8222-222222222222';
export const SETUP_ID = '33333333-3333-4333-8333-333333333333';

export const companyRow = (over: Record<string, unknown> = {}) => ({
  id: COMPANY_ID,
  name: 'Menuiserie Atlas',
  planState: 'trial',
  access: 'full',
  status: 'trial',
  trialEndsOn: '2026-12-20',
  sectors: ['btp', 'negoce'],
  constructionPack: true,
  createdAt: '2026-11-01T10:00:00.000Z',
  activeUsers: 4,
  lastActivityDay: '2026-11-19',
  bytesUsed: 536_870_912,
  quotaBytes: 1_073_741_824,
  planTier: 'pro',
  maxLogins: 12,
  activeLogins: 4,
  monthlyAiDocs: 300,
  extraAiDocs: 0,
  usedAiDocs: 25,
  ...over,
});

export const companyPage = (over: Record<string, unknown> = {}) => ({
  ...companyRow(),
  industries: [{ industry: 'menuiserie', primary: true }, { industry: 'peinture', primary: false }],
  planEvents: [{ at: '2026-11-01T10:00:00.000Z', fromState: 'trial', toState: 'trial', trialEndsOn: '2026-12-20', note: 'essai prolongé de 30 jours' }],
  people: [
    { userId: OWNER_ID, kind: 'owner', name: 'Karim Bennani', phoneMasked: '+2126••••••12' },
    { userId: SETUP_ID, kind: 'setup', name: 'Salma Idrissi', phoneMasked: null },
  ],
  aiSwitches: [{ docType: 'facture', sector: 'commun', enabled: true, model: 'claude-haiku-5-5', packVersion: 'commun@1.0.0', setAt: '2026-11-02T09:00:00.000Z' }],
  aiBudget: { limitMicroUsd: 10_000_000, monthSpentMicroUsd: 2_500_000 },
  ...over,
});
