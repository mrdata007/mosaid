// Writes that must never run twice (admin app): AI pack, suspend, RIB, staff disable.
// Each dialog stays open while the write is sent (confirm off, « Enregistrement… »), one click = one request, one
// clientEventId per opened dialog (a retry after a 503 reuses it and waits for a reload first), a clear refusal
// keeps the dialog with what was typed and says the error inside it, a success closes it.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../AdminApp';
import { adminI18n } from '../i18n';
import { AdminSessionProvider } from '../session';
import { COMPANY_ID, companyPage, fail, fakeServer, ME, newId, ok, sessionAs, type Handler } from './kit';

const REASON = 'demande du gérant au téléphone';
const VALID_RIB = '011519000001205000534921';
const OTHER_STAFF = '00000000-0000-4000-8000-000000000002';
const CHECK_FIRST = /Vérifiez d’abord/;

/** Like renderAdmin, but writes (POST) can be held until `release()`, to see the dialog while the write is in flight. */
function renderGated(routes: Record<string, Handler[]>, path: string) {
  const server = fakeServer(routes);
  let gate: Promise<void> | null = null;
  let release: () => void = () => {};
  let posts = 0;
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' && String(input).includes('/admin/v1') && !String(input).includes('/session')) {
      posts += 1;
      if (gate) await gate;
    }
    return server.fetch(input, init);
  }) as typeof globalThis.fetch;
  vi.stubGlobal('fetch', server.fetch);
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={adminI18n}>
      <MemoryRouter initialEntries={[path]}>
        <AdminSessionProvider apiOptions={{ fetch, newId }}>
          <AdminApp />
        </AdminSessionProvider>
      </MemoryRouter>
    </I18nextProvider>,
  );
  return {
    user,
    calls: server.calls,
    hold: () => {
      gate = new Promise<void>((r) => (release = r));
    },
    release: () => {
      gate = null;
      release();
    },
    posts: () => posts,
  };
}

const writesTo = (calls: { method: string; path: string; body: unknown }[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
const bodyOf = (c: { body: unknown } | undefined) => (c ? (c.body as { clientEventId: string; reason: string }) : { clientEventId: '', reason: '' });
const idOf = (c: { body: unknown } | undefined) => bodyOf(c).clientEventId;

async function typeReason(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), REASON);
  return dialog;
}

interface Scene {
  name: string;
  routes: (post: Handler[]) => Record<string, Handler[]>;
  path: string;
  post: string;
  open: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  /** The extra field typed before the reason (none for the actions that only need a reason). */
  inside?: (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  /** The wording of the confirmed button. */
  success: RegExp | string;
}

const company = (extra: Record<string, unknown> = {}) => companyPage(extra);
const companyRoutes = (post: Handler[], route: string): Record<string, Handler[]> => ({
  'GET /session': [sessionAs('admin')],
  [`GET /companies/${COMPANY_ID}`]: [() => ok(company())],
  [`POST /companies/${COMPANY_ID}/${route}`]: post,
});

const SCENES: Scene[] = [
  {
    name: 'AI pack +100 (company actions)',
    routes: (post) => companyRoutes(post, 'ai-doc-pack'),
    path: `/entreprises/${COMPANY_ID}`,
    post: `/companies/${COMPANY_ID}/ai-doc-pack`,
    open: async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Ajouter 100 documents IA' }));
    },
    success: 'Modification enregistrée et notée au journal.',
  },
  {
    name: 'suspend (company actions, behind the PIN wrapper)',
    routes: (post) => companyRoutes(post, 'plan'),
    path: `/entreprises/${COMPANY_ID}`,
    post: `/companies/${COMPANY_ID}/plan`,
    open: async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Suspendre' }));
    },
    success: 'Modification enregistrée et notée au journal.',
  },
  {
    name: 'payment account RIB',
    routes: (post) => ({
      'GET /session': [sessionAs('admin')],
      'GET /payment-account': [() => ok({ last4: '4921', holder: 'RISMA Technologies SASU', bank: 'Banque test' })],
      'POST /payment-account': post,
    }),
    path: '/paiement',
    post: '/payment-account',
    open: async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    },
    inside: async (dialog, user) => {
      await user.type(within(dialog).getByLabelText('RIB (24 chiffres, clé comprise)'), VALID_RIB);
    },
    success: 'Compte bancaire enregistré.',
  },
  {
    name: 'staff disable',
    routes: (post) => ({
      'GET /session': [sessionAs('admin')],
      'GET /staff': [
        () =>
          ok({
            rows: [
              { id: ME, email: 'ali@mosaid.ma', displayName: 'Ali', role: 'admin', active: true, locked: false, mustChangePassword: false, createdAt: '2026-11-01T10:00:00.000Z', lastLoginAt: null },
              { id: OTHER_STAFF, email: 'samir@mosaid.ma', displayName: 'Samir', role: 'exploitation', active: true, locked: false, mustChangePassword: false, createdAt: '2026-11-01T10:00:00.000Z', lastLoginAt: null },
            ],
          }),
      ],
      [`POST /staff/${OTHER_STAFF}/disable`]: post,
    }),
    path: '/equipe',
    post: `/staff/${OTHER_STAFF}/disable`,
    open: async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    },
    success: 'Samir est désactivé.',
  },
];

describe.each(SCENES)('$name', (scene) => {
  it('stays open and off while sending, a second click sends nothing, success closes it', async () => {
    const { user, calls, hold, release, posts } = renderGated(scene.routes([ok({ data: {} })]), scene.path);
    await scene.open(user);
    const dialog = await screen.findByRole('dialog');
    await scene.inside?.(dialog, user);
    await typeReason(user);
    hold();
    const confirm = within(dialog).getByRole('button', { name: 'Continuer' });
    await user.click(confirm);
    const busy = await within(dialog).findByRole('button', { name: 'Enregistrement…' });
    expect(busy).toBeDisabled();
    await user.dblClick(busy);
    expect(screen.getByRole('dialog')).toBe(dialog); // still open while the write is on its way
    expect(posts()).toBe(1);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(scene.success)).toBeInTheDocument();
    expect(writesTo(calls, scene.post)).toHaveLength(1);
    expect(posts()).toBe(1);
  });

  it('a double-click on confirm sends ONE request', async () => {
    const { user, calls } = renderGated(scene.routes([ok({ data: {} })]), scene.path);
    await scene.open(user);
    const dialog = await screen.findByRole('dialog');
    await scene.inside?.(dialog, user);
    await typeReason(user);
    await user.dblClick(within(dialog).getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writesTo(calls, scene.post)).toHaveLength(1);
  });

  it('a retry after a 503 reuses the SAME clientEventId, after the data was read again', async () => {
    const { user, calls } = renderGated(scene.routes([{ status: 503 }, ok({ data: {} })]), scene.path);
    await scene.open(user);
    const dialog = await screen.findByRole('dialog');
    await scene.inside?.(dialog, user);
    await typeReason(user);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    // the check-first line is inside the dialog, which stays open with its fields
    expect(await within(dialog).findByText(CHECK_FIRST)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByLabelText('Motif (noté au journal)')).toHaveValue(REASON);
    // the confirm button comes back once the reload is done
    const confirm = within(dialog).getByRole('button', { name: 'Continuer' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const posts = writesTo(calls, scene.post);
    expect(posts).toHaveLength(2);
    expect(idOf(posts[1])).toBe(idOf(posts[0]));
    expect(bodyOf(posts[1]).reason).toBe(bodyOf(posts[0]).reason);
  });

  it('a 400 keeps the dialog with the typed reason and says the error inside it', async () => {
    const { user, calls } = renderGated(scene.routes([fail(400, 'invalid_input'), ok({ data: {} })]), scene.path);
    await scene.open(user);
    const dialog = await screen.findByRole('dialog');
    await scene.inside?.(dialog, user);
    await typeReason(user);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Une valeur n'est pas valide.");
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByLabelText('Motif (noté au journal)')).toHaveValue(REASON);
    // the refusal is clear: the next try is a new action (new id) and goes through
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const posts = writesTo(calls, scene.post);
    expect(posts).toHaveLength(2);
    expect(idOf(posts[1])).not.toBe(idOf(posts[0]));
  });
});
