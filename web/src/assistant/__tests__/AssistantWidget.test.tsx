// Floating Mosaid assistant tests:
//   - logo rendered on signed-in app pages, hidden on login/PIN, shared/shop device, /a/poste, and for users with no right
//   - RTL position (bottom-right in FR, bottom-left in AR) and side swap
//   - open / close / Escape / focus trap
//   - file sent -> POST /v1/files?kind=inbox + inbox.upload -> status polled from inbox.get ("Reçu", "Lu : ...", "Brouillon prêt — Ouvrir")
//   - reader-off message ("Reçu dans la Boîte de réception. Un membre de l'équipe le traitera." + link)
//   - one true reason when writing is off (AI text, switch, role, month used up, unavailable) while Fichier still works
//   - Parler uses the EXISTING shared voice session (mock) with Accueil's TalkToSaid (never two at once)
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { AiGateProvider } from '../../terms/ai-gate';
import { AssistantWidget } from '../AssistantWidget';

const ITEM_ID = '00000000-0000-4000-8000-000000000555';
const BILL_ID = '00000000-0000-4000-8000-000000000777';
const FILE_ID = '00000000-0000-4000-8000-000000000999';

function baseOps(over: {
  permissions?: string[];
  voice?: Partial<{ available: boolean; on: boolean; isOwner: boolean }>;
  text?: Partial<{ available: boolean; on: boolean; allowed: boolean; budgetBlocked: boolean; inboxReaderAvailable: boolean }>;
  usage?: { usedPercent: number; level: 'ok' | 'near' | 'exhausted'; resetsOn: string };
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
      ...(over.usage ? { usage: over.usage } : {}),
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
  /** terms.pending as the AI gate holds it (aiDataOn false = the « Données et IA » text not accepted yet). */
  aiAnswer?: { isOwner: boolean; aiDataOn: boolean };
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
        {opts.aiAnswer ? (
          <AiGateProvider answer={{ company: 'Atlas Négoce', docs: [], ...opts.aiAnswer }} onAnswer={() => undefined}>
            <RouterProvider router={router} />
          </AiGateProvider>
        ) : (
          <RouterProvider router={router} />
        )}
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
  vi.unstubAllEnvs();
  await setLanguage('fr', document, '');
  vi.restoreAllMocks();
});

describe('AssistantWidget visibility and positioning', () => {
  it('shows the floating logo on app pages, and hides it on login/PIN, shared/shop device, /a/poste, and for users with no right', async () => {
    // 1. Signed-in app page -> shown
    const appView = renderInShell({ path: '/a/ventes/devis' });
    expect(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' })).toBeInTheDocument();
    appView.unmount();

    // 2. Login / PIN screen -> hidden
    const loginView = renderInShell({ session: { state: 'signed_out', displayName: 'Samir' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ouvrir Mosaid IA' })).not.toBeInTheDocument());
    loginView.unmount();

    // 3. Shared / shop device -> hidden
    const shopView = renderInShell({ session: { state: 'signed_in', displayName: 'Atelier', shared: true } });
    await waitFor(() => expect(screen.getByText('App Page')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Ouvrir Mosaid IA' })).not.toBeInTheDocument();
    shopView.unmount();

    // 4. Shop floor route /a/poste/travail -> hidden
    const posteView = renderInShell({ path: '/a/poste/travail' });
    await waitFor(() => expect(screen.getByText('App Page')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Ouvrir Mosaid IA' })).not.toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: 'Ouvrir Mosaid IA' })).not.toBeInTheDocument();
    noRightView.unmount();
  });

  it('positions on inline-end (bottom-right in FR, bottom-left in AR) and supports swapping side, opening, closing and Escape', async () => {
    const user = userEvent.setup();
    renderInShell();
    const fab = await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' });
    expect(fab.closest('.mo-asst-root')).toHaveAttribute('data-side', 'end');

    // Switch to Arabic (RTL): root stays data-side="end" (logical inset-inline-end = left in RTL!)
    await setLanguage('ar', document, '');
    expect(document.documentElement.dir).toBe('rtl');
    const arFab = await screen.findByRole('button', { name: 'فتح Mosaid IA' });
    expect(arFab.closest('.mo-asst-root')).toHaveAttribute('data-side', 'end');

    // Open panel (first lazy import of AssistantPanel may take >1s under load); header is "Mosaid IA" in AR too!
    await user.click(arFab);
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    expect(dialog).toBeInTheDocument();

    // Swap side button moves it to start
    await user.click(within(dialog).getByRole('button', { name: 'نقل إلى الجهة الأخرى' }));
    expect(dialog).toHaveAttribute('data-side', 'start');

    // Escape closes the panel and returns focus
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: 'فتح Mosaid IA' })).toBeInTheDocument();
  });
});

describe('AssistantPanel text, file upload and off-switch flows', () => {
  it('says Mosaid IA is not available when the server has text chat off, while Fichier still works', async () => {
    const user = userEvent.setup();
    renderInShell({
      ops: baseOps({
        permissions: ['inbox.submit'],
        voice: { available: false, on: false, isOwner: false },
        text: { available: false, on: false, allowed: false, inboxReaderAvailable: true },
      }),
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' });
    expect(within(dialog).getByText("Mosaid IA n'est pas disponible pour le moment. Réessayez plus tard.")).toBeInTheDocument();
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
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const input = await screen.findByLabelText('Message à Mosaid IA');
    await user.type(input, 'Solde ?{Enter}');

    expect(await screen.findByText(/Facture en attente/)).toBeInTheDocument();
    const bdi = document.querySelector('.mo-asst-thread bdi[dir="ltr"]');
    expect(bdi).not.toBeNull();
    expect(bdi?.textContent).toContain('1 200,00 DH');
    expect(screen.getByRole('link', { name: 'Ouvrir la facture FA-2026-0012' })).toHaveAttribute('href', '/a/comptabilite/factures/123');
    const inputBody = transport.calls.find((c) => c.name === 'POST /v1/text-chat/message')?.input;
    expect(inputBody).toMatchObject({ message: 'Solde ?' });
    expect(inputBody).not.toHaveProperty('agentVersion');
    expect(inputBody).not.toHaveProperty('requestId');
  });

  it('executes only on opt-in, links every record and hands invoice posting back to its normal screen', async () => {
    const user = userEvent.setup();
    const { transport, router } = renderInShell({
      path: `/a/ventes/devis/${ITEM_ID}?secret=ignore`,
      routes: {
        'POST /v1/text-chat/message': {
          status: 200,
          body: {
            state: 'handoff', code: 'invoice_post',
            steps: [
              { kind: 'acceptQuote', refs: { quoteId: ITEM_ID, orderId: FILE_ID } },
              { kind: 'draftInvoice', refs: { orderId: FILE_ID, invoiceId: BILL_ID } },
            ],
          },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const mode = await screen.findByRole('checkbox', { name: 'Exécuter des actions de vente' });
    expect(mode).not.toBeChecked();
    await user.click(mode);
    await user.type(screen.getByLabelText('Message à Mosaid IA'), 'Confirme ce devis, crée et valide la facture{Enter}');
    const open = await screen.findByRole('link', { name: 'Ouvrir la facture pour la valider' });
    expect(open).toHaveAttribute('href', `/a/comptabilite/factures/${BILL_ID}`);
    const log = within(screen.getByRole('log'));
    expect(log.getByText('1/2')).toHaveAttribute('dir', 'ltr');
    expect(log.getByText('2/2')).toBeInTheDocument();
    expect(log.getByRole('link', { name: 'Devis' })).toHaveAttribute('href', `/a/ventes/devis/${ITEM_ID}`);
    expect(log.getByRole('link', { name: 'Commande' })).toHaveAttribute('href', `/a/ventes/commandes/${FILE_ID}`);
    expect(transport.calls.find(c => c.name === 'POST /v1/text-chat/message')?.input).toEqual({
      agentVersion: 1, requestId: expect.stringMatching(/^[a-f0-9-]{36}$/), conversationId: expect.any(String),
      language: 'fr', history: [], message: 'Confirme ce devis, crée et valide la facture',
      page: { app: 'ventes', action: 'devis', recordId: ITEM_ID },
    });
    await user.click(open);
    expect(router.state.location.pathname).toBe(`/a/comptabilite/factures/${BILL_ID}`);
    expect(transport.calls.some(c => c.name === 'invoices.post')).toBe(false);
  });

  it('retries the original action after a lost response and keeps agent turns out of read history', async () => {
    const user = userEvent.setup();
    const { transport } = renderInShell({
      ops: baseOps({ permissions: ['sales.view', 'partners.view'] }),
      path: '/',
      routes: {
        'POST /v1/text-chat/message': [
          { status: 502, body: {} },
          { status: 200, body: { state: 'done', code: 'ok', steps: [{ kind: 'createCustomer', refs: { customerId: ITEM_ID } }] } },
          { status: 200, body: { reply: 'Solde nul', links: [], toolCount: 1 } },
        ],
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const mode = await screen.findByRole('checkbox', { name: 'Exécuter des actions de vente' });
    await user.click(mode);
    const input = screen.getByLabelText('Message à Mosaid IA');
    await user.type(input, 'Crée le client Atlas{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Réessayer la même demande' }));
    expect(await screen.findByText('Demande terminée.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Client' })).toHaveAttribute('href', `/a/ventes/clients/${ITEM_ID}`);
    await user.click(mode);
    await user.type(input, 'Solde ?{Enter}');
    expect(await screen.findByText('Solde nul')).toBeInTheDocument();
    const calls = transport.calls.filter(c => c.name === 'POST /v1/text-chat/message');
    expect(calls).toHaveLength(3);
    expect(calls[1]?.input).toEqual(calls[0]?.input);
    expect(calls[2]?.input).toMatchObject({ history: [] });
    expect(calls[2]?.input).not.toHaveProperty('agentVersion');
  });

  it('discards PIN-like action messages before display, history and transport', async () => {
    const user = userEvent.setup();
    const { transport } = renderInShell();
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Exécuter des actions de vente' }));
    const input = screen.getByLabelText('Message à Mosaid IA');
    for (const raw of ['012345', 'Mon PIN est 1234', 'الرمز السري 1234']) {
      await user.type(input, raw + '{Enter}');
      expect(input).toHaveValue('');
      expect(screen.queryByText(raw)).toBeNull();
    }
    expect(screen.getByText(/Ne partagez pas de code PIN/)).toBeInTheDocument();
    expect(transport.calls.some(c => c.name === 'POST /v1/text-chat/message')).toBe(false);
  });

  it.each([
    ['createQuote', 'quoteId', 'ventes', 'devis', 'Annuler le devis brouillon', 'Annule ce devis brouillon', 'cancelQuote', 'Devis brouillon annulé'],
    ['draftInvoice', 'invoiceId', 'comptabilite', 'factures', 'Annuler la facture brouillon', 'Annule cette facture brouillon', 'cancelDraft', 'Facture brouillon annulée'],
  ] as const)('undo for %s targets the receipt record with a new key', async (kind, ref, app, action, label, message, cancel, done) => {
    const user = userEvent.setup();
    const refs = { [ref]: BILL_ID };
    const { transport } = renderInShell({
      path: '/', ops: baseOps({ permissions: ['sales.view', 'sales.manage'] }),
      routes: {
        'POST /v1/text-chat/message': [
          { status: 200, body: { state: 'done', code: 'ok', steps: [{ kind, refs }] } },
          { status: 200, body: { state: 'done', code: 'ok', steps: [{ kind: cancel, refs }] } },
        ],
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Exécuter des actions de vente' }));
    await user.type(screen.getByLabelText('Message à Mosaid IA'), 'Crée le brouillon{Enter}');
    await user.click(await screen.findByRole('button', { name: label }));
    expect(await screen.findByText(done, { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    const calls = transport.calls.filter(c => c.name === 'POST /v1/text-chat/message');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.input).toMatchObject({ agentVersion: 1, message, page: { app, action, recordId: BILL_ID } });
    const ids = calls.map(c => (c.input as { requestId: string }).requestId);
    expect(ids[0]).not.toEqual(ids[1]);
  });

  it('shows the Arabic clarification without presenting any uncommitted records', async () => {
    await setLanguage('ar', document, '');
    const user = userEvent.setup();
    renderInShell({
      routes: { 'POST /v1/text-chat/message': { status: 200, body: { state: 'clarify', code: 'customer', steps: [] } } },
    });
    await user.click(await screen.findByRole('button', { name: 'فتح Mosaid IA' }));
    await user.click(await screen.findByRole('checkbox', { name: 'تنفيذ إجراءات المبيعات' }));
    await user.type(screen.getByLabelText('رسالة إلى Mosaid IA'), 'دير ديفي لأحمد{Enter}');
    expect(await screen.findByText('أدرج اسم الزبون الكامل في طلبك.')).toBeInTheDocument();
    expect(within(screen.getByRole('log')).queryByRole('link')).toBeNull();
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

    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    const pdf = new File(['%PDF-1.4\n'], 'facture-atlas.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [pdf] } });

    // Verified inbox.upload called + "Lu : facture fournisseur Atlas Négoce, 1 200,00 DH" rendered with <bdi dir="ltr">
    await waitFor(() => expect(transport.calls.some((c) => c.name === 'inbox.upload')).toBe(true));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' });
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

    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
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
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' });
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

describe('Claude-style window: small non-modal window, suggestions, composer, page context', () => {
  const ANSWER = {
    'POST /v1/text-chat/message': {
      status: 200,
      body: { reply: 'Clients qui doivent : 3 200,00 DH.', links: [{ label: 'Ouvrir les factures', to: '/a/comptabilite/factures' }], toolCount: 1 },
    },
  };

  function textCalls(transport: { calls: { name: string; input: unknown }[] }) {
    return transport.calls.filter((c) => c.name === 'POST /v1/text-chat/message');
  }

  it('is non-modal (aria-modal false), the button stays visible and toggles it, and the old Parler / Écrire / Fichier tabs are gone', async () => {
    const user = userEvent.setup();
    renderInShell();
    const fab = await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' });
    expect(fab).toHaveAttribute('aria-expanded', 'false');
    await user.click(fab);
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    expect(dialog).toHaveAttribute('aria-modal', 'false');
    expect(fab).toHaveAttribute('aria-expanded', 'true');
    // The page behind is still there and usable.
    expect(screen.getByText('App Page')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Écrire' })).not.toBeInTheDocument();
    expect(dialog.querySelector('.mo-asst-modes')).toBeNull();
    // Focus goes into the composer on open.
    await waitFor(() => expect(within(dialog).getByLabelText('Message à Mosaid IA')).toHaveFocus());
    // Tapping the button again closes the window and keeps the focus on the button.
    await user.click(fab);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(fab).toHaveFocus());
  });

  it('empty state shows the greeting and 4 suggestions; tapping one sends it', async () => {
    const user = userEvent.setup();
    const { transport } = renderInShell({ routes: ANSWER });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    expect(within(dialog).getByText('Comment puis-je vous aider ?')).toBeInTheDocument();
    const group = within(dialog).getByRole('group', { name: 'Idées de questions' });
    const chips = within(group).getAllByRole('button');
    expect(chips.map((c) => c.textContent)).toEqual([
      "Qui me doit de l'argent ?",
      'Quelles factures sont en retard ?',
      'Stock bas',
      'Ventes de ce mois',
    ]);
    await user.click(within(group).getByRole('button', { name: "Qui me doit de l'argent ?" }));
    expect(await within(dialog).findByText(/Clients qui doivent/)).toBeInTheDocument();
    expect((textCalls(transport)[0]!.input as { message: string }).message).toBe("Qui me doit de l'argent ?");
    // The suggestions leave once the conversation started; the link comes back as a chip.
    expect(within(dialog).queryByRole('group', { name: 'Idées de questions' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Ouvrir les factures' })).toHaveAttribute('href', '/a/comptabilite/factures');
  });

  it('composer: send disabled when empty, Shift+Enter makes a new line, Enter sends', async () => {
    const user = userEvent.setup();
    const { transport } = renderInShell({ routes: ANSWER });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    const input = within(dialog).getByLabelText('Message à Mosaid IA');
    expect(input.tagName).toBe('TEXTAREA');
    const send = within(dialog).getByRole('button', { name: 'Envoyer' });
    expect(send).toBeDisabled();

    await user.type(input, 'Bonjour{Shift>}{Enter}{/Shift}ligne deux');
    expect(input).toHaveValue('Bonjour\nligne deux');
    expect(textCalls(transport)).toHaveLength(0);
    expect(send).toBeEnabled();

    await user.type(input, '{Enter}');
    await waitFor(() => expect(textCalls(transport)).toHaveLength(1));
    expect((textCalls(transport)[0]!.input as { message: string }).message).toBe('Bonjour\nligne deux');
    expect(await within(dialog).findByText(/Clients qui doivent/)).toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  it('paperclip (Fichier) and microphone (Parler) live inside the composer; the paperclip opens the file picker', async () => {
    const user = userEvent.setup();
    renderInShell();
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    const composer = dialog.querySelector('.mo-asst-composer') as HTMLElement;
    expect(composer).not.toBeNull();
    const clip = within(composer).getByRole('button', { name: 'Fichier' });
    const mic = within(composer).getByRole('button', { name: 'Parler' });
    expect(mic).toHaveAttribute('aria-pressed', 'false');
    const picker = composer.querySelector('input[type="file"]') as HTMLInputElement;
    const pick = vi.spyOn(picker, 'click').mockImplementation(() => {});
    await user.click(clip);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('a mic without voice rights explains why instead of starting; a paperclip without inbox.submit is disabled', async () => {
    const user = userEvent.setup();
    renderInShell({
      ops: baseOps({ permissions: ['sales.view'], voice: { available: true, on: false, isOwner: true } }),
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    const composer = dialog.querySelector('.mo-asst-composer') as HTMLElement;
    expect(within(composer).getByRole('button', { name: 'Fichier' })).toBeDisabled();
    const mic = within(composer).getByRole('button', { name: 'Parler' });
    expect(mic).toHaveAttribute('aria-disabled', 'true');
    await user.click(mic);
    expect(within(dialog).getByText('Bientôt disponible pour votre société')).toBeInTheDocument();
  });

  it('Nouvelle conversation clears the thread and brings the suggestions back', async () => {
    const user = userEvent.setup();
    const { transport } = renderInShell({ routes: ANSWER });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    const newChat = within(dialog).getByRole('button', { name: 'Nouvelle conversation' });
    expect(newChat).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Message à Mosaid IA'), 'Solde ?{Enter}');
    expect(await within(dialog).findByText(/Clients qui doivent/)).toBeInTheDocument();
    const firstConversation = (textCalls(transport)[0]!.input as { conversationId: string }).conversationId;

    await user.click(newChat);
    expect(within(dialog).queryByText(/Clients qui doivent/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: 'Idées de questions' })).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Message à Mosaid IA'), 'Encore ?{Enter}');
    await waitFor(() => expect(textCalls(transport)).toHaveLength(2));
    const second = textCalls(transport)[1]!.input as { conversationId: string; history: unknown[] };
    expect(second.conversationId).not.toBe(firstConversation);
    expect(second.history).toEqual([]);
  });

  it('sends the current page (route ids + record id, no title) with each question, never page text', async () => {
    const user = userEvent.setup();
    const recordId = '00000000-0000-4000-8000-0000000000ab';
    const { transport } = renderInShell({ routes: ANSWER, path: `/a/ventes/devis/${recordId}` });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    await user.type(within(dialog).getByLabelText('Message à Mosaid IA'), "C'est quoi ce devis ?{Enter}");
    await waitFor(() => expect(textCalls(transport)).toHaveLength(1));
    const body = textCalls(transport)[0]!.input as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['conversationId', 'history', 'language', 'message', 'page']);
    expect(body.page).toEqual({ app: 'ventes', action: 'devis', recordId });
    // Nothing from the screen itself goes out.
    expect(JSON.stringify(body)).not.toContain('Record Page');
  });
});

describe('UX-03: Mosaid IA budget-reached state & naming (FR & AR)', () => {
  it('FR: shows one clear line (no duplicate placeholder) + Choisir une formule (/abonnement) + WhatsApp button', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '212600000000');
    const user = userEvent.setup();
    renderInShell({
      ops: baseOps({ text: { available: true, on: true, allowed: true, budgetBlocked: true } }),
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });

    // Single budget line — never repeated twice (and NOT duplicated in the disabled textarea placeholder).
    expect(within(dialog).getAllByText('Budget Mosaid IA du mois atteint.')).toHaveLength(1);
    const input = within(dialog).getByLabelText('Message à Mosaid IA') as HTMLTextAreaElement;
    expect(input).toBeDisabled();
    expect(input.placeholder).toBe('');

    // Two clear action buttons: Choisir une formule (/abonnement) + WhatsApp (wa.me)
    const planLink = within(dialog).getByRole('link', { name: 'Choisir une formule' });
    expect(planLink).toHaveAttribute('href', '/abonnement');
    const waLink = within(dialog).getByRole('link', { name: 'WhatsApp' });
    expect(waLink).toHaveAttribute('href', 'https://wa.me/212600000000');
    expect(waLink).toHaveAttribute('target', '_blank');
  });

  it('AR: keeps "Mosaid IA" header, shows one clear Arabic budget line + اختيار صيغة + واتساب', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '212600000000');
    const user = userEvent.setup();
    await setLanguage('ar', document, '');
    renderInShell({
      ops: baseOps({ text: { available: true, on: true, allowed: true, budgetBlocked: true } }),
    });
    await user.click(await screen.findByRole('button', { name: 'فتح Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });

    expect(within(dialog).getByRole('heading', { name: 'Mosaid IA' })).toBeInTheDocument();
    expect(within(dialog).getAllByText('بلغت ميزانية Mosaid IA لهذا الشهر حدها.')).toHaveLength(1);
    const input = within(dialog).getByLabelText('رسالة إلى Mosaid IA') as HTMLTextAreaElement;
    expect(input).toBeDisabled();
    expect(input.placeholder).toBe('');

    expect(within(dialog).getByRole('link', { name: 'اختيار صيغة' })).toHaveAttribute('href', '/abonnement');
    expect(within(dialog).getByRole('link', { name: 'واتساب' })).toHaveAttribute('href', 'https://wa.me/212600000000');
  });

  it('switches cleanly to the single budget-reached card when POST /v1/text-chat/message returns ai_budget_exceeded', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '212600000000');
    const user = userEvent.setup();
    renderInShell({
      routes: {
        'POST /v1/text-chat/message': { status: 403, body: { code: 'ai_budget_exceeded' } },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir Mosaid IA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    await user.type(within(dialog).getByLabelText('Message à Mosaid IA'), 'Test{Enter}');

    await waitFor(() => expect(within(dialog).getAllByText('Budget Mosaid IA du mois atteint.')).toHaveLength(1));
    expect(within(dialog).getByRole('link', { name: 'Choisir une formule' })).toHaveAttribute('href', '/abonnement');
    expect(within(dialog).getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/212600000000');
  });
});

describe('1521: Mosaid IA usage bar in the panel', () => {
  async function openPanel(ops: FixtureEntry[], routes?: RouteFixtures, name = 'Ouvrir Mosaid IA') {
    const user = userEvent.setup();
    renderInShell({ ops, routes });
    await user.click(await screen.findByRole('button', { name }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    return { user, dialog };
  }

  it('shows the share used and the reset day (ok level)', async () => {
    const { dialog } = await openPanel(baseOps({ usage: { usedPercent: 42, level: 'ok', resetsOn: '2027-01-01' } }));
    const bar = within(dialog).getByRole('progressbar', { name: 'Mosaid IA ce mois-ci' });
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(within(dialog).getByText('Mosaid IA ce mois-ci : 42 % utilisé. Remise à zéro le 01/01/2027.')).toBeInTheDocument();
    expect(within(dialog).queryByText(/s'arrête jusqu'au/)).toBeNull();
    expect(dialog.querySelector('.mo-usage')).toHaveAttribute('data-level', 'ok');
  });

  it('near: warns that Mosaid IA stops at 100 %', async () => {
    const { dialog } = await openPanel(baseOps({ usage: { usedPercent: 86, level: 'near', resetsOn: '2027-01-01' } }));
    expect(dialog.querySelector('.mo-usage')).toHaveAttribute('data-level', 'near');
    expect(within(dialog).getByText("À 100 %, Mosaid IA s'arrête jusqu'au 01/01/2027.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Message à Mosaid IA')).not.toBeDisabled();
  });

  it('budget blocked: the bar reads 100 % with the reset day, next to the single budget card', async () => {
    const { dialog } = await openPanel(
      baseOps({ text: { budgetBlocked: true }, usage: { usedPercent: 100, level: 'exhausted', resetsOn: '2027-01-01' } }),
    );
    expect(within(dialog).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(dialog.querySelector('.mo-usage')).toHaveAttribute('data-level', 'exhausted');
    expect(within(dialog).getByText('Remise à zéro le 01/01/2027.')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Budget Mosaid IA du mois atteint.')).toHaveLength(1);
  });

  it('a refused turn flips the bar to 100 % at once, even if the last status said 97 %', async () => {
    const { user, dialog } = await openPanel(baseOps({ usage: { usedPercent: 97, level: 'near', resetsOn: '2027-01-01' } }), {
      'POST /v1/text-chat/message': { status: 403, body: { code: 'ai_budget_exceeded' } },
    });
    expect(within(dialog).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '97');
    await user.type(within(dialog).getByLabelText('Message à Mosaid IA'), 'Test{Enter}');
    await waitFor(() => expect(within(dialog).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100'));
    expect(dialog.querySelector('.mo-usage')).toHaveAttribute('data-level', 'exhausted');
  });

  it('asks text_chat.status for the share (withUsage: true)', async () => {
    const inputs: unknown[] = [];
    const ops = baseOps({
      extra: [
        fixture(textChatStatus, (input) => {
          inputs.push(input);
          return { available: true, on: true, allowed: true, budgetBlocked: false, inboxReaderAvailable: true, usage: { usedPercent: 5, level: 'ok' as const, resetsOn: '2027-01-01' } };
        }),
      ],
    });
    const { dialog } = await openPanel(ops);
    expect(within(dialog).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '5');
    expect(inputs.length).toBeGreaterThan(0);
    for (const i of inputs) expect(i).toEqual({ withUsage: true });
  });

  it('no bar when the server sends no share (older server)', async () => {
    const { dialog } = await openPanel(baseOps());
    expect(within(dialog).queryByRole('progressbar')).toBeNull();
  });

  it('no bar when Mosaid IA is off for the company', async () => {
    const { dialog } = await openPanel(baseOps({ text: { on: false }, usage: { usedPercent: 10, level: 'ok', resetsOn: '2027-01-01' } }));
    expect(within(dialog).queryByRole('progressbar')).toBeNull();
  });

  it('AR: Arabic line, Western digits, figures isolated', async () => {
    await setLanguage('ar', document, '');
    const { dialog } = await openPanel(
      baseOps({ usage: { usedPercent: 42, level: 'ok', resetsOn: '2027-01-01' } }),
      undefined,
      'فتح Mosaid IA',
    );
    expect(within(dialog).getByRole('progressbar', { name: 'Mosaid IA هذا الشهر' })).toHaveAttribute('aria-valuenow', '42');
    const line = within(dialog).getByText(/مستعمل/);
    expect(line.textContent).toContain('\u206642 %\u2069');
    expect(line.textContent).toContain('\u206601/01/2027\u2069');
    expect(line.textContent).not.toMatch(/[\u0660-\u0669]/);
  });
});

describe('UX-04: Phone FAB collision guard & bottom clearance CSS', () => {
  it('hides .mo-asst-root on phone screens with sticky bottom bars/dialogs and reserves 84px+safe-area bottom clearance', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const fabCss = readFileSync(resolve(dir, '../fab.css'), 'utf8');
    // Phone media query (< 48em) hides FAB when Pointage bar, sticky form action, wizard bar, bulk bar, or dialog is present
    expect(fabCss).toMatch(/@media\s*\(width\s*<\s*48em\)/);
    expect(fabCss).toContain('.o-pt-bar');
    expect(fabCss).toContain('.o-sticky-action');
    expect(fabCss).toContain('.o-form-view[data-sticky-action] .o-statusbar__buttons > .o-btn--primary');
    expect(fabCss).toContain('body:has(.o-dialog) .mo-asst-root:not(:has(.o-dialog))');
    expect(fabCss).toMatch(/display:\s*none;/);
    // Scrollable phone containers keep 84px + safe-area bottom clearance
    expect(fabCss).toContain('padding-block-end: calc(84px + env(safe-area-inset-bottom, 0px))');
  });
});

// Live 2026-12-14: switch off, yet the panel said « Budget Mosaid IA du mois atteint » (the status also read
// budgetBlocked / 100 % there). One true reason, in this order: AI text, switch, role, month used up, unavailable.
describe('one true reason when writing to Mosaid IA is not possible', () => {
  const FULL = { usedPercent: 100, level: 'exhausted' as const, resetsOn: '2027-01-01' };
  const REASONS = {
    consent: "Pour écrire à Mosaid IA, le texte « Données et IA » doit d'abord être accepté.",
    off: "Écrire à Mosaid IA n'est pas activé. Le propriétaire peut l'activer dans Paramètres.",
    role: 'Écrire à Mosaid IA est réservé au propriétaire et aux administrateurs de la société.',
    budget: 'Budget Mosaid IA du mois atteint.',
    unavailable: "Mosaid IA n'est pas disponible pour le moment. Réessayez plus tard.",
  };

  async function openPanel(opts: Parameters<typeof renderInShell>[0], name = 'Ouvrir Mosaid IA') {
    const user = userEvent.setup();
    renderInShell(opts);
    await user.click(await screen.findByRole('button', { name }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid IA' }, { timeout: 10_000 });
    return { user, dialog };
  }

  /** Exactly the one reason given, none of the others, and never the bar unless the month is really used up. */
  function onlyReason(dialog: HTMLElement, reason: keyof typeof REASONS) {
    for (const [key, text] of Object.entries(REASONS)) {
      if (key === reason) expect(within(dialog).getAllByText(text)).toHaveLength(1);
      else expect(within(dialog).queryByText(text)).toBeNull();
    }
    expect(dialog.querySelectorAll('.mo-asst-budget')).toHaveLength(1);
    expect(dialog.querySelector('.mo-asst-budget')).toHaveAttribute('data-reason', reason);
    if (reason !== 'budget') {
      expect(within(dialog).queryByRole('progressbar')).toBeNull();
      expect(within(dialog).queryByRole('link', { name: 'Choisir une formule' })).toBeNull();
    }
  }

  it('1. AI text not accepted: the accept prompt first, even when the switch is off and the budget reads full', async () => {
    const { user, dialog } = await openPanel({
      ops: baseOps({ text: { on: false, budgetBlocked: true }, usage: FULL }),
      aiAnswer: { isOwner: true, aiDataOn: false },
    });
    onlyReason(dialog, 'consent');
    await user.click(within(dialog).getByRole('button', { name: 'Voir le texte' }));
    expect(await screen.findByRole('dialog', { name: "Activer l'assistant IA ?" })).toBeInTheDocument();
  });

  it('2. switch off (live case: budgetBlocked + 100 % in the status): the switch message, a way to it, no bar', async () => {
    const { dialog } = await openPanel({
      ops: baseOps({ text: { on: false, budgetBlocked: true }, usage: FULL }),
      aiAnswer: { isOwner: true, aiDataOn: true },
    });
    onlyReason(dialog, 'off');
    expect(within(dialog).getByRole('link', { name: 'Activer dans Paramètres' })).toHaveAttribute('href', '/a/parametres/general?section=voix');
    expect(within(dialog).getByLabelText('Message à Mosaid IA')).toBeDisabled();
  });

  it('2. switch off for a member who may not turn it on: the same message, no link to the switch', async () => {
    const { dialog } = await openPanel({ ops: baseOps({ text: { on: false, allowed: false, budgetBlocked: true }, usage: FULL }) });
    onlyReason(dialog, 'off');
    expect(within(dialog).queryByRole('link', { name: 'Activer dans Paramètres' })).toBeNull();
  });

  it('3. role not allowed (switch on, budget full): the role message, no bar', async () => {
    const { dialog } = await openPanel({ ops: baseOps({ text: { allowed: false, budgetBlocked: true }, usage: FULL }) });
    onlyReason(dialog, 'role');
  });

  it('4. month really used up: the budget message, the 100 % bar and the reset day', async () => {
    const { dialog } = await openPanel({ ops: baseOps({ text: { budgetBlocked: true }, usage: FULL }) });
    onlyReason(dialog, 'budget');
    expect(within(dialog).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(within(dialog).getByText('Remise à zéro le 01/01/2027.')).toBeInTheDocument();
  });

  it('4. used up with no share from the server: the reset day is still told, once', async () => {
    const { dialog } = await openPanel({ ops: baseOps({ text: { budgetBlocked: true } }) });
    onlyReason(dialog, 'budget');
    expect(within(dialog).getAllByText(/^Remise à zéro le \d{2}\/\d{2}\/\d{4}\.$/)).toHaveLength(1);
  });

  it('5. blocked while the share is not used up, or the status cannot be read: temporarily unavailable, no bar', async () => {
    const { dialog } = await openPanel({ ops: baseOps({ text: { budgetBlocked: true }, usage: { usedPercent: 0, level: 'ok', resetsOn: '2027-01-01' } }) });
    onlyReason(dialog, 'unavailable');
  });

  it('5. text_chat.status fails: temporarily unavailable', async () => {
    const ops = baseOps().filter((e) => e.op !== textChatStatus);
    const { dialog } = await openPanel({
      ops: [...ops, { op: textChatStatus, answer: () => ({ status: 500, body: { code: 'internal' } }) } as FixtureEntry],
    });
    await waitFor(() => onlyReason(dialog, 'unavailable'));
  });

  it('AR: the switch message in Arabic, no bar', async () => {
    await setLanguage('ar', document, '');
    const { dialog } = await openPanel({ ops: baseOps({ text: { on: false, budgetBlocked: true }, usage: FULL }) }, 'فتح Mosaid IA');
    expect(within(dialog).getByText('الكتابة إلى Mosaid IA غير مفعّلة. يمكن للمالك تفعيلها في الإعدادات.')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'التفعيل في الإعدادات' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('progressbar')).toBeNull();
    expect(within(dialog).queryByText('بلغت ميزانية Mosaid IA لهذا الشهر حدها.')).toBeNull();
  });
});
