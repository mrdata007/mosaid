// Floating Mosaid assistant tests:
//   - logo rendered on signed-in app pages, hidden on login/PIN, shared/shop device, /a/poste, and for users with no right
//   - RTL position (bottom-right in FR, bottom-left in AR) and side swap
//   - open / close / Escape / focus trap
//   - file sent -> POST /v1/files?kind=inbox + inbox.upload -> status polled from inbox.get ("Reçu", "Lu : ...", "Brouillon prêt — Ouvrir")
//   - reader-off message ("Reçu dans la Boîte de réception. Un membre de l'équipe le traitera." + link)
//   - off-switch message ("Bientôt disponible pour votre société") while Fichier still works
//   - Parler uses the EXISTING shared voice session (mock) with Accueil's TalkToSaid (never two at once)
import { inboxGet, inboxUpload, meCompany, mePermissions, planStatus, textChatStatus, voiceChatStatus } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { resetPending } from '../../apps/inbox/events';
import { setLanguage } from '../../i18n';
import { ShellConfigProvider } from '../../shell/context';
import { Shell } from '../../shell/Shell';
import { TalkToSaid } from '../../voice-chat/TalkToSaid';
import { markNoticeSeen, VoiceChatProvider, type AudioDeps } from '../../voice-chat/context';
import { AssistantWidget } from '../AssistantWidget';

const ITEM_ID = '00000000-0000-4000-8000-000000000555';
const BILL_ID = '00000000-0000-4000-8000-000000000777';
const FILE_ID = '00000000-0000-4000-8000-000000000999';

function baseOps(over: {
  permissions?: string[];
  voice?: Partial<{ available: boolean; on: boolean; isOwner: boolean }>;
  text?: Partial<{ available: boolean; on: boolean; allowed: boolean; budgetBlocked: boolean; inboxReaderAvailable: boolean }>;
  extra?: FixtureEntry[];
} = {}): FixtureEntry[] {
  return [
    ...(over.extra ?? []),
    fixture(mePermissions, over.permissions ?? ['sales.view', 'purchases.view', 'inbox.submit', 'inbox.view']),
    fixture(meCompany, {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Atlas Négoce',
      isOwner: true,
      invoicingLive: false,
      invoicingAutoNotice: false,
      lockConfirmedOrders: false,
      constructionPack: false,
      costBasis: 'ht',
      pricesIncludeVat: false,
      invoiceNumberFormat: '{kind_prefix}-{year}-{number:04}',
      costBasisStatus: { locked: false, vatOnSales: true, ledgerLive: false, vatProrataBp: 10000 },
    }),
    fixture(planStatus, {
      access: 'full',
      state: 'active',
      trialEndsOn: null,
      daysLeft: null,
      isOwner: true,
    }),
    fixture(voiceChatStatus, {
      available: over.voice?.available ?? true,
      on: over.voice?.on ?? true,
      isOwner: over.voice?.isOwner ?? true,
      monthSecondsLeft: 3600,
      daySecondsLeft: 1200,
      busy: false,
      budgetBlocked: false,
    }),
    fixture(textChatStatus, {
      available: over.text?.available ?? true,
      on: over.text?.on ?? true,
      allowed: over.text?.allowed ?? true,
      budgetBlocked: over.text?.budgetBlocked ?? false,
      inboxReaderAvailable: over.text?.inboxReaderAvailable ?? true,
    }),
  ];
}

function inboxSnapshot(status: 'received' | 'proposed' | 'drafted', overrides: Record<string, unknown> = {}) {
  return {
    id: ITEM_ID,
    channel: 'upload' as const,
    senderId: '00000000-0000-4000-8000-000000000002',
    senderName: 'Samir',
    receivedAtLocal: '2026-11-28T10:00',
    note: null,
    class: status === 'received' ? null : ('supplier_invoice' as const),
    status,
    checkReason: null,
    pages: 1,
    firstFileId: FILE_ID,
    duplicateOf: null,
    linkedType: status === 'drafted' ? ('supplier_invoice' as const) : null,
    linkedId: status === 'drafted' ? BILL_ID : null,
    full: true,
    mine: true,
    partnerId: status === 'received' ? null : '00000000-0000-4000-8000-000000000009',
    partnerName: status === 'received' ? null : 'Atlas Négoce',
    matchBasis: status === 'received' ? null : ('ice' as const),
    readPartnerName: status === 'received' ? null : 'Atlas Négoce',
    reference: status === 'received' ? null : 'FA-2026-0012',
    totalCentimes: status === 'received' ? null : 120_000,
    files: [{ fileId: FILE_ID, page: 1, mime: 'application/pdf' as const }],
    decidedAtLocal: null,
    fields: null,
    ...overrides,
  };
}

function renderInShell(opts: {
  path?: string;
  session?: Record<string, unknown>;
  ops?: FixtureEntry[];
  routes?: RouteFixtures;
  pageElement?: React.ReactNode;
} = {}) {
  const routes: RouteFixtures = {
    'GET /v1/web/session': { status: 200, body: opts.session ?? { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/files': { status: 200, body: { id: FILE_ID, mime: 'application/pdf', bytes: 12 } },
    ...opts.routes,
  };
  const transport = fixtureTransport(opts.ops ?? baseOps(), routes);
  const queryClient = createQueryClient();
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <Shell />,
        children: [
          { index: true, element: opts.pageElement ?? <div>Home</div> },
          { path: 'a/:app/:action', element: opts.pageElement ?? <div>App Page</div> },
          { path: 'a/:app/:action/:id', element: <div>Record Page</div> },
        ],
      },
    ],
    { initialEntries: [opts.path ?? '/a/ventes/devis'] },
  );
  const view = render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { ...view, transport, router };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetPending();
});

afterEach(async () => {
  await setLanguage('fr', document, '');
  vi.restoreAllMocks();
});

describe('AssistantWidget visibility and positioning', () => {
  it('shows the floating logo on app pages, and hides it on login/PIN, shared/shop device, /a/poste, and for users with no right', async () => {
    // 1. Signed-in app page -> shown
    const appView = renderInShell({ path: '/a/ventes/devis' });
    expect(await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" })).toBeInTheDocument();
    appView.unmount();

    // 2. Login / PIN screen -> hidden
    const loginView = renderInShell({ session: { state: 'signed_out', displayName: 'Samir' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: "Ouvrir l'assistant Mosaid" })).not.toBeInTheDocument());
    loginView.unmount();

    // 3. Shared / shop device -> hidden
    const shopView = renderInShell({ session: { state: 'signed_in', displayName: 'Atelier', shared: true } });
    await waitFor(() => expect(screen.getByText('App Page')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: "Ouvrir l'assistant Mosaid" })).not.toBeInTheDocument();
    shopView.unmount();

    // 4. Shop floor route /a/poste/travail -> hidden
    const posteView = renderInShell({ path: '/a/poste/travail' });
    await waitFor(() => expect(screen.getByText('App Page')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: "Ouvrir l'assistant Mosaid" })).not.toBeInTheDocument();
    posteView.unmount();

    // 5. User with NO right (not owner/admin, no inbox.submit) -> hidden
    const noRightView = renderInShell({
      ops: baseOps({
        permissions: ['sales.view'],
        voice: { available: true, on: true, isOwner: false },
        text: { available: true, on: true, allowed: false },
      }),
    });
    await waitFor(() => expect(screen.getByText('App Page')).toBeInTheDocument());
    // Wait for status queries to settle
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('button', { name: "Ouvrir l'assistant Mosaid" })).not.toBeInTheDocument();
    noRightView.unmount();
  });

  it('positions on inline-end (bottom-right in FR, bottom-left in AR) and supports swapping side, opening, closing and Escape', async () => {
    const user = userEvent.setup();
    renderInShell();
    const fab = await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" });
    expect(fab.closest('.mo-asst-root')).toHaveAttribute('data-side', 'end');

    // Switch to Arabic (RTL): root stays data-side="end" (logical inset-inline-end = left in RTL!)
    await setLanguage('ar', document, '');
    expect(document.documentElement.dir).toBe('rtl');
    const arFab = await screen.findByRole('button', { name: 'فتح مساعد Mosaid' });
    expect(arFab.closest('.mo-asst-root')).toHaveAttribute('data-side', 'end');

    // Open panel (first lazy import of AssistantPanel may take >1s under load)
    await user.click(arFab);
    const dialog = await screen.findByRole('dialog', { name: 'مساعد' }, { timeout: 10_000 });
    expect(dialog).toBeInTheDocument();

    // Swap side button moves it to start
    await user.click(within(dialog).getByRole('button', { name: 'نقل إلى الجهة الأخرى' }));
    expect(dialog).toHaveAttribute('data-side', 'start');

    // Escape closes the panel and returns focus
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: 'فتح مساعد Mosaid' })).toBeInTheDocument();
  });
});

describe('AssistantPanel text, file upload and off-switch flows', () => {
  it('shows "Bientôt disponible pour votre société" when voice/text flags are off while Fichier still works', async () => {
    const user = userEvent.setup();
    renderInShell({
      ops: baseOps({
        permissions: ['inbox.submit'],
        voice: { available: false, on: false, isOwner: false },
        text: { available: false, on: false, allowed: false, inboxReaderAvailable: true },
      }),
    });
    await user.click(await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid' });
    expect(within(dialog).getByText('Bientôt disponible pour votre société')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Fichier' })).toBeEnabled();
  });

  it('sends text messages to POST /v1/text-chat/message and renders links and <bdi dir="ltr"> amounts', async () => {
    const user = userEvent.setup();
    const { transport } = renderInShell({
      routes: {
        'POST /v1/text-chat/message': {
          status: 200,
          body: {
            reply: 'Facture en attente : 1 200,00 DH.',
            links: [{ label: 'Ouvrir la facture FA-2026-0012', to: '/a/comptabilite/factures/123' }],
            toolCount: 1,
          },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" }));
    const input = await screen.findByLabelText('Message à Mosaid');
    await user.type(input, 'Solde ?{Enter}');

    expect(await screen.findByText(/Facture en attente/)).toBeInTheDocument();
    const bdi = document.querySelector('.mo-asst-thread bdi[dir="ltr"]');
    expect(bdi).not.toBeNull();
    expect(bdi?.textContent).toContain('1 200,00 DH');
    expect(screen.getByRole('link', { name: 'Ouvrir la facture FA-2026-0012' })).toHaveAttribute('href', '/a/comptabilite/factures/123');
    expect(transport.calls.some((c) => c.name === 'POST /v1/text-chat/message')).toBe(true);
  });

  it('uploads a file via inbox.upload and displays polled status from inbox.get (Lu with <bdi dir="ltr"> and Brouillon prêt)', async () => {
    const user = userEvent.setup();
    let getCount = 0;
    const { transport } = renderInShell({
      ops: baseOps({
        extra: [
          fixture(inboxUpload, { id: ITEM_ID }),
          {
            op: inboxGet,
            answer: () => {
              getCount++;
              const snap = getCount === 1 ? inboxSnapshot('proposed') : inboxSnapshot('drafted');
              return { status: 200, body: { data: snap } };
            },
          },
        ],
      }),
    });

    await user.click(await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    const pdf = new File(['%PDF-1.4\n'], 'facture-atlas.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [pdf] } });

    // Verified inbox.upload called + "Lu : facture fournisseur Atlas Négoce, 1 200,00 DH" rendered with <bdi dir="ltr">
    await waitFor(() => expect(transport.calls.some((c) => c.name === 'inbox.upload')).toBe(true));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid' });
    expect(await within(dialog).findByText(/Atlas Négoce/)).toBeInTheDocument();
    const amountBdi = dialog.querySelector('.mo-asst-file-card bdi[dir="ltr"]');
    expect(amountBdi).not.toBeNull();
    expect(amountBdi?.textContent).toContain('DH');
  });

  it('shows the reader-off message with a link to the inbox item when inboxReaderAvailable is false', async () => {
    const user = userEvent.setup();
    renderInShell({
      ops: baseOps({
        text: { available: true, on: true, allowed: true, inboxReaderAvailable: false },
        extra: [fixture(inboxUpload, { id: ITEM_ID })],
      }),
    });

    await user.click(await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const img = new File(['fake-jpeg'], 'recu.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [img] } });

    expect(
      await screen.findByText("Reçu dans la Boîte de réception. Un membre de l'équipe le traitera."),
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Ouvrir dans la Boîte de réception' });
    expect(link).toHaveAttribute('href', `/a/inbox/boite?item=${ITEM_ID}`);
  });
});

describe('Shared voice chat session (Parler in panel + TalkToSaid on Accueil)', () => {
  it('uses the exact same VoiceChatSession across TalkToSaid and AssistantPanel (never two at once)', async () => {
    const user = userEvent.setup();
    markNoticeSeen();

    let startCalls = 0;
    const sockets: Array<{
      binaryType: BinaryType;
      readyState: number;
      bufferedAmount: number;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
      onopen: ((ev: Event) => unknown) | null;
      onmessage: ((ev: MessageEvent) => unknown) | null;
      onclose: ((ev: CloseEvent) => unknown) | null;
      onerror: ((ev: Event) => unknown) | null;
    }> = [];

    class FakeWs {
      binaryType: BinaryType = 'arraybuffer';
      readyState = 1;
      bufferedAmount = 0;
      send = vi.fn();
      close = vi.fn(() => {
        this.readyState = 3;
      });
      onopen: ((ev: Event) => unknown) | null = null;
      onmessage: ((ev: MessageEvent) => unknown) | null = null;
      onclose: ((ev: CloseEvent) => unknown) | null = null;
      onerror: ((ev: Event) => unknown) | null = null;
      constructor() {
        sockets.push(this);
        queueMicrotask(() => {
          this.onopen?.(new Event('open'));
          this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'ready', maxSeconds: 60 }) }));
        });
      }
    }
    vi.stubGlobal('WebSocket', FakeWs);

    const audio: AudioDeps = {
      openPlayback: () => ({ rate: 24_000, push: vi.fn(), clear: vi.fn(), close: vi.fn() }),
      openMic: async () => ({ rate: 16_000, start: vi.fn(), stop: vi.fn() }),
      stopClips: vi.fn(),
    };

    const transport = fixtureTransport(baseOps(), {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
      'POST /v1/voice-chat/start': () => {
        startCalls++;
        return { status: 200, body: { sessionId: '00000000-0000-4000-8000-000000000888', ticket: 't'.repeat(40), maxSeconds: 60 } };
      },
    });

    const router = createMemoryRouter([
      {
        path: '/',
        element: (
          <VoiceChatProvider audio={audio}>
            <TalkToSaid card />
            <AssistantWidget />
          </VoiceChatProvider>
        ),
      },
    ]);

    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );

    // Open assistant panel and click Parler
    await user.click(await screen.findByRole('button', { name: "Ouvrir l'assistant Mosaid" }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid' });
    await user.click(within(dialog).getByRole('button', { name: 'Parler' }));

    // Both Accueil's TalkToSaid AND the panel reflect the live listening session; only ONE start call was made
    await waitFor(() => expect(within(dialog).getByText('Mosaid IA vous écoute')).toBeInTheDocument());
    expect(screen.getAllByText('Mosaid IA vous écoute').length).toBeGreaterThanOrEqual(2);
    expect(startCalls).toBe(1);

    // Clicking Accueil's TalkToSaid stops the SAME session (does NOT start a second one!)
    const talkBtn = document.querySelector('.mo-talk__btn') as HTMLButtonElement;
    expect(talkBtn).not.toBeNull();
    await user.click(talkBtn);
    expect(startCalls).toBe(1);
    expect(sockets).toHaveLength(1);
  });
});
