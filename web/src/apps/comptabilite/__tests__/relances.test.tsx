// W5-3 Web UI tests: Relances screen (Comptabilité & Ventes), Partager (share + clipboard fallback),
// Email preview + send, Pause/Resume, Late-payer banner on all 4 sales forms (devis new/existing,
// commandes, factures new, factures form), Paramètres > Notifications settings tiles, and FR/AR RTL.
import {
  collectionLogShare,
  collectionPause,
  collectionPrepare,
  collectionQueue,
  collectionResume,
  collectionSettingsGet,
  collectionSettingsSet,
  customersCreditHold,
  customersLateStatus,
  invoicesGet,
  mailOutboxList,
  mailPrefsGet,
  mailSettingsGet,
  mePermissions,
  ordersGet,
  type OpOutput,
} from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { MailSection } from '../../parametres/notifications';
import { demoOrder, ordersServer, ordersState } from '../../ventes/commandes.fixtures';
import { demoInvoice, invoicingServer } from '../../ventes/factures.fixtures';
import { DEMO_CUSTOMERS, salesServer } from '../../ventes/fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const PERMS = [
  'sales.view',
  'sales.manage',
  'sales.post',
  'sale_prices.view',
  'partners.view',
  'payments.view',
  'payments.record',
  'collection.view',
  'collection.send',
];

const CUST_1 = '00000000-0000-4000-8000-000000009001';
const CUST_2 = '00000000-0000-4000-8000-000000009002';
const INV_1 = '00000000-0000-4000-8000-000000009101';
const INV_2 = '00000000-0000-4000-8000-000000009102';
const ORDER_1 = '00000000-0000-4000-8000-000000009201';
const PAUSE_1 = '00000000-0000-4000-8000-000000009301';
const REM_1 = '00000000-0000-4000-8000-000000009401';
const OUTBOX_1 = '00000000-0000-4000-8000-000000009501';

const SETTINGS_ON: OpOutput<typeof collectionSettingsGet> = {
  enabled: true,
  mode: 'prepare',
  steps: [7, 30, 60],
  attachPdf: true,
  warnAfterDays: 7,
  isOwner: true,
};

const QUEUE_ROWS: OpOutput<typeof collectionQueue> = [
  {
    customerId: CUST_1,
    customerName: 'Atlas Grossiste',
    customerEmail: 'atlas@example.ma',
    customerPhone: '06 61 12 34 56',
    emailOptedOut: false,
    preferredLanguage: 'fr',
    totalOpenCentimes: 450_000,
    unpausedOpenCentimes: 450_000,
    onAccountCentimes: 0,
    oldestDaysLate: 35,
    invoiceCount: 1,
    nextStepDays: 30,
    lastReminderAt: '2026-11-20T09:15:00Z',
    lastReminderLocal: '2026-11-20T09:15',
    lastReminderChannel: 'share',
    paused: false,
    pauseId: null,
    pauseReason: null,
    pauseUntil: null,
    invoices: [
      {
        invoiceId: INV_1,
        number: 'FA-2026-0011',
        invoiceDate: '2026-09-25',
        dueDate: '2026-10-25',
        openCentimes: 450_000,
        daysLate: 35,
        stepDays: 30,
        kind: 'invoice',
        paused: false,
        pauseId: null,
        pauseReason: null,
        pauseUntil: null,
        lastStepSent: 7,
      },
    ],
  },
  {
    customerId: CUST_2,
    customerName: 'BTP Souss',
    customerEmail: null,
    customerPhone: null,
    emailOptedOut: false,
    preferredLanguage: 'ar',
    totalOpenCentimes: 120_000,
    unpausedOpenCentimes: 0,
    onAccountCentimes: 0,
    oldestDaysLate: 12,
    invoiceCount: 1,
    nextStepDays: 7,
    lastReminderAt: null,
    lastReminderLocal: null,
    lastReminderChannel: null,
    paused: true,
    pauseId: PAUSE_1,
    pauseReason: 'Chèque promis vendredi',
    pauseUntil: '2026-12-10',
    invoices: [
      {
        invoiceId: INV_2,
        number: 'FA-2026-0012',
        invoiceDate: '2026-10-18',
        dueDate: '2026-11-18',
        openCentimes: 120_000,
        daysLate: 12,
        stepDays: 7,
        kind: 'invoice',
        paused: false,
        pauseId: null,
        pauseReason: null,
        pauseUntil: null,
        lastStepSent: null,
      },
    ],
  },
];

const PREPARED_1: OpOutput<typeof collectionPrepare> = {
  companyName: 'Atelier Fictif SARL',
  replyTo: 'contact@atelier.ma',
  customerId: CUST_1,
  customerName: 'Atlas Grossiste',
  customerEmail: 'atlas@example.ma',
  emailOptedOut: false,
  language: 'fr',
  asOf: '2026-11-30',
  attachPdf: true,
  paused: false,
  onAccountCentimes: 0,
  totalOpenCentimes: 450_000,
  oldestDaysLate: 35,
  invoices: [
    {
      invoiceId: INV_1,
      number: 'FA-2026-0011',
      invoiceDate: '2026-09-25',
      dueDate: '2026-10-25',
      openCentimes: 450_000,
      daysLate: 35,
      stepDays: 30,
      kind: 'invoice',
    },
  ],
};

function renderRoute(
  path: string | { pathname: string; state?: unknown },
  entries: FixtureEntry[],
  routes: Record<string, { status: number; body: unknown }> = {},
  permissions = PERMS,
) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } },
    ...routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const view = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return {
    calls: (name: string) => transport.calls.filter((c) => c.name === name),
    transport,
    unmount: view.unmount,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await setLanguage('fr');
});

describe('W5-3c Relances screen (Comptabilité & Ventes)', () => {
  it('shows off state with settings link when disabled', async () => {
    renderRoute('/a/comptabilite/relances', [
      fixture(collectionSettingsGet, { ...SETTINGS_ON, enabled: false }),
    ]);
    await waitFor(() => expect(screen.getByText(/ne sont pas activées/i)).toBeTruthy(), { timeout: 15_000 });
    expect(screen.getByRole('link', { name: /Réglages des relances/i })).toBeTruthy();
  }, 20_000);

  it('renders cards biggest debt first, supports navigator.share and clipboard fallback, email preview, and pause/resume', async () => {
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: shareSpy, configurable: true });
    const sendEmailSpy = vi.fn();

    const { calls } = renderRoute(
      '/a/ventes/relances',
      [
        fixture(collectionSettingsGet, SETTINGS_ON),
        fixture(collectionQueue, QUEUE_ROWS),
        fixture(collectionPrepare, PREPARED_1),
        fixture(collectionLogShare, { id: REM_1 }),
        fixture(collectionPause, { id: PAUSE_1 }),
        fixture(collectionResume, { ok: true }),
      ],
      {
        'POST /v1/collection/send-email': {
          status: 200,
          body: (() => {
            sendEmailSpy();
            return { reminderId: REM_1, outboxId: OUTBOX_1, attachedCount: 1, attachmentsOmittedReason: null };
          })(),
        },
      },
    );

    await waitFor(() => expect(screen.getByTestId(`relance-card-${CUST_1}`)).toBeTruthy(), { timeout: 15_000 });
    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain('Atlas Grossiste');
    expect(cards[1]!.textContent).toContain('BTP Souss');

    // Partager with navigator.share -> zero links / zero penalties in text, logs channel: 'share'
    const shareButtons = screen.getAllByRole('button', { name: 'Partager' });
    fireEvent.click(shareButtons[0]!);
    await waitFor(() => expect(shareSpy).toHaveBeenCalledTimes(1));
    const sharedText = (shareSpy.mock.calls[0]![0] as { text: string }).text;
    expect(sharedText).toContain('FA-2026-0011');
    expect(sharedText).not.toMatch(/(https?:\/\/|www\.|\bhttp\b)/i);
    expect(sharedText).not.toMatch(/(p[ée]nalit[ée]|majoration|int[ée]r[êe]t|69-21)/i);
    await waitFor(() => expect(calls('collection.log_share')).toHaveLength(1));
    expect(calls('collection.log_share')[0]!.input).toMatchObject({ customerId: CUST_1, channel: 'share', invoiceIds: [INV_1] });

    // Clipboard fallback when navigator.share is absent
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    const clipSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: clipSpy }, configurable: true });
    fireEvent.click(shareButtons[0]!);
    await waitFor(() => expect(clipSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(calls('collection.log_share')).toHaveLength(2));
    expect(calls('collection.log_share')[1]!.input).toMatchObject({ channel: 'copy' });

    // Email preview dialog -> confirms -> sends email
    const emailButtons = screen.getAllByRole('button', { name: 'E-mail' });
    fireEvent.click(emailButtons[0]!);
    await waitFor(() => expect(screen.getByText(/Aperçu de l’e-mail de relance/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Envoyer l’e-mail/i }));
    await waitFor(() => expect(screen.getByText(/E-mail de relance envoyé/i)).toBeTruthy());

    // Resume paused customer
    fireEvent.click(screen.getByRole('button', { name: 'Reprendre' }));
    await waitFor(() => expect(calls('collection.resume')).toHaveLength(1));
  }, 20_000);

  it('quick actions: Appeler and WhatsApp links, Marquer comme relancé logs, Fait — suivant moves on; nothing is sent by itself', async () => {
    const OTHER = '00000000-0000-4000-8000-000000009003';
    const second = { ...QUEUE_ROWS[0]!, customerId: OTHER, customerName: 'Zenith Bois', customerPhone: null, invoices: [{ ...QUEUE_ROWS[0]!.invoices[0]!, invoiceId: '00000000-0000-4000-8000-000000009103', number: 'FA-2026-0012' }] };
    const { calls, transport } = renderRoute(
      '/a/comptabilite/relances',
      [
        fixture(collectionSettingsGet, SETTINGS_ON),
        fixture(collectionQueue, [QUEUE_ROWS[0]!, second]),
        fixture(collectionLogShare, { id: REM_1 }),
      ],
    );
    await waitFor(() => expect(screen.getByTestId(`relance-card-${CUST_1}`)).toBeTruthy(), { timeout: 15_000 });
    const card1 = screen.getByTestId(`relance-card-${CUST_1}`);
    const call = within(card1).getByRole('link', { name: 'Appeler' });
    expect(call.getAttribute('href')).toBe('tel:0661123456');
    const wa = within(card1).getByRole('link', { name: 'WhatsApp' });
    const href = wa.getAttribute('href')!;
    expect(href.startsWith('https://wa.me/212661123456?text=')).toBe(true);
    const text = decodeURIComponent(href.split('?text=')[1]!);
    expect(text).toContain('FA-2026-0011');
    expect(text).toContain('TTC');
    expect(text).toMatch(/4\s?500,00/);

    // No phone: no Appeler, no WhatsApp on that card (Marquer stays)
    const card2 = screen.getByTestId(`relance-card-${OTHER}`);
    expect(within(card2).queryByRole('link', { name: 'Appeler' })).toBeNull();
    expect(within(card2).queryByRole('link', { name: 'WhatsApp' })).toBeNull();
    expect(within(card2).getByRole('button', { name: 'Marquer comme relancé' })).toBeTruthy();

    // Marquer comme relancé logs one manual reminder, then « Fait — suivant »
    expect(within(card1).queryByRole('button', { name: 'Fait — suivant' })).toBeNull();
    wa.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(wa);
    expect(within(card1).getByRole('button', { name: 'Fait — suivant' })).toBeEnabled();
    fireEvent.click(within(card1).getByRole('button', { name: 'Marquer comme relancé' }));
    // it asks first: nothing is written until the window is confirmed
    const ask = await screen.findByRole('dialog', { name: /Relance faite/ });
    expect(calls('collection.log_share')).toHaveLength(0);
    fireEvent.click(within(ask).getByRole('button', { name: 'Marquer comme relancé' }));
    expect(within(card1).queryByRole('button', { name: 'Fait — suivant' })).toBeNull();
    await waitFor(() => expect(calls('collection.log_share')).toHaveLength(1));
    expect(calls('collection.log_share')[0]!.input).toMatchObject({ customerId: CUST_1, invoiceIds: [INV_1] });
    const next = await within(card1).findByRole('button', { name: 'Fait — suivant' });
    fireEvent.click(next);
    expect(within(card1).queryByRole('button', { name: 'Fait — suivant' })).toBeNull();
    expect(document.activeElement).toBe(card2);

    // Nothing was ever sent automatically
    expect(transport.calls.filter((c) => /send-email|mail/i.test(String(c.name)))).toHaveLength(0);
    expect(calls('collection.queue').length).toBeGreaterThan(0);
    expect(calls('collection.prepare')).toHaveLength(0);
  }, 20_000);

  it('renders cleanly in Arabic RTL with <bdi dir="ltr"> around numbers and dates', async () => {
    await setLanguage('ar');
    renderRoute('/a/comptabilite/relances', [
      fixture(collectionSettingsGet, SETTINGS_ON),
      fixture(collectionQueue, QUEUE_ROWS),
    ]);
    await waitFor(() => expect(screen.getByTestId(`relance-card-${CUST_1}`)).toBeTruthy(), { timeout: 15_000 });
    const bdis = document.querySelectorAll('bdi[dir="ltr"]');
    expect(bdis.length).toBeGreaterThanOrEqual(3);
  });

  it.each([true, false])('names the opening item and links it only for invoice readers (sales.view: %s)', async (canRead) => {
    const number = 'TEST/2026/00041';
    const row = QUEUE_ROWS[0]!;
    renderRoute('/a/comptabilite/relances', [
      fixture(collectionSettingsGet, SETTINGS_ON),
      fixture(collectionQueue, [{ ...row, invoices: [{ ...row.invoices[0]!, kind: 'opening', number }] }]),
    ], {}, canRead ? PERMS : PERMS.filter((p) => p !== 'sales.view'));
    const ref = await screen.findByText(number);
    if (canRead) expect(ref.closest('a')).toHaveAttribute('href', `/a/comptabilite/factures/${INV_1}`);
    else expect(ref.closest('a')).toBeNull();
  });

  it('UX-07(b): translates Solde antérieur to رصيد افتتاحي and renders Arabic delay badge cleanly without dir="ltr" reversal', async () => {
    await setLanguage('ar');
    const openingQueue: OpOutput<typeof collectionQueue> = [
      {
        ...QUEUE_ROWS[0]!,
        preferredLanguage: 'ar',
        oldestDaysLate: 214,
        invoices: [
          {
            ...QUEUE_ROWS[0]!.invoices[0]!,
            kind: 'opening',
            number: 'Solde antérieur',
            daysLate: 214,
          },
        ],
      },
    ];
    renderRoute('/a/comptabilite/relances', [
      fixture(collectionSettingsGet, SETTINGS_ON),
      fixture(collectionQueue, openingQueue),
    ]);
    const card = await screen.findByTestId(`relance-card-${CUST_1}`, {}, { timeout: 15_000 });
    // Opening fallback localized to Arabic (no French leakage)
    expect(within(card).getByText('رصيد افتتاحي')).toBeInTheDocument();
    expect(card.textContent).not.toContain('Solde antérieur');
    expect(within(card).getByText('رصيد افتتاحي').closest('bdi[dir="ltr"]')).toBeNull();

    // Delay badge & per-invoice delay render "214 يوماً" (Western digits, NOT wrapped in dir="ltr" which reversed it to يوم 214)
    const delayTexts = within(card).getAllByText('214 يوماً');
    expect(delayTexts).toHaveLength(2);
    for (const el of delayTexts) {
      expect(el.closest('[dir="ltr"]')).toBeNull();
      expect(el.textContent).not.toMatch(/[٠-٩]/);
    }

    // WhatsApp link also localizes opening fallback to رصيد افتتاحي in Arabic
    const waHref = within(card).getByRole('link', { name: 'واتساب' }).getAttribute('href')!;
    const waDecoded = decodeURIComponent(waHref.split('?text=')[1]!);
    expect(waDecoded).toContain('رصيد افتتاحي');
    expect(waDecoded).not.toContain('Solde antérieur');
  });

  it('warns on card, email preview, and share dialog when customer has unallocated credit (onAccountCentimes > 0)', async () => {
    const queueWithCredit = [{ ...QUEUE_ROWS[0]!, onAccountCentimes: 50_000 }];
    const prepWithCredit = { ...PREPARED_1, onAccountCentimes: 50_000 };
    renderRoute('/a/comptabilite/relances', [
      fixture(collectionSettingsGet, SETTINGS_ON),
      fixture(collectionQueue, queueWithCredit),
      fixture(collectionPrepare, prepWithCredit),
    ]);
    await waitFor(() => expect(screen.getByTestId(`relance-on-account-${CUST_1}`)).toBeTruthy());
    expect(screen.getByTestId(`relance-on-account-${CUST_1}`).textContent).toContain('500,00');

    // Email preview also warns before sending
    fireEvent.click(screen.getByRole('button', { name: 'E-mail' }));
    await waitFor(() => expect(screen.getByTestId('relance-preview-on-account')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));

    // Partager opens confirmation warning dialog when onAccountCentimes > 0
    fireEvent.click(screen.getByRole('button', { name: 'Partager' }));
    await waitFor(() => expect(screen.getByTestId('relance-share-on-account')).toBeTruthy());
  });
});

describe('W5-3d Late-payer warning banner on all 4 sales forms (warns, never blocks)', () => {
  const LATE_STATUS: OpOutput<typeof customersLateStatus> = {
    colour: 'orange',
    oldestDaysLate: 12,
    totalLateCentimes: 450_000,
    bouncedUnsettled: false,
    warn: true,
    warnAfterDays: 7,
  };

  it('shows warning banner on NEW quote (devis.form.ts) and keeps form usable', async () => {
    const sales = salesServer([]);
    const user = userEvent.setup();
    renderRoute('/a/ventes/devis/new', [
      ...sales.entries,
      ...chatterServer().entries,
      fixture(customersLateStatus, LATE_STATUS),
    ]);
    const client = await screen.findByRole('combobox', { name: 'Client' });
    await user.type(client, 'Ourika');
    await user.click(await screen.findByRole('option', { name: 'Tapis Ourika' }));
    await waitFor(() => expect(screen.getByTestId('late-payer-banner')).toBeTruthy());
    expect(screen.getByTestId('late-payer-banner').getAttribute('data-colour')).toBe('orange');
    // Save button stays usable (banner warns, never blocks)
    const saveBtn = screen.getByRole('button', { name: 'Enregistrer' });
    expect((saveBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows warning banner on open order (commandes.form.ts)', async () => {
    const sales = salesServer([]);
    const order = { ...demoOrder('open'), id: ORDER_1, customerId: CUST_1, customerName: 'Atlas Grossiste' };
    renderRoute(`/a/ventes/commandes/${ORDER_1}`, [
      fixture(ordersGet, order),
      fixture(customersCreditHold, { customerId: CUST_1, onHold: false, reason: null, since: null, byName: null }),
      fixture(customersLateStatus, { ...LATE_STATUS, colour: 'red', bouncedUnsettled: true }),
      ...sales.entries,
      ...chatterServer().entries,
    ]);
    await waitFor(() => expect(screen.getByTestId('late-payer-banner')).toBeTruthy());
    expect(screen.getByTestId('late-payer-banner').getAttribute('data-colour')).toBe('red');
  });

  it('shows warning banner on draft invoice (factures.form.ts)', async () => {
    const sales = salesServer([]);
    const inv = { ...demoInvoice('draft', demoOrder('open')), id: INV_1, customerId: CUST_1, customerName: 'Atlas Grossiste' };
    renderRoute(`/a/ventes/factures/${INV_1}`, [
      fixture(invoicesGet, inv),
      fixture(customersLateStatus, LATE_STATUS),
      ...sales.entries,
      ...chatterServer().entries,
    ]);
    await waitFor(() => expect(screen.getByTestId('late-payer-banner')).toBeTruthy());
  });

  it('shows warning banner inside NewInvoiceDialog (factures.new.tsx) without blocking Create', async () => {
    const orders = ordersState();
    const inv = invoicingServer(orders);
    const sales = salesServer([]);
    const user = userEvent.setup();
    const targetName = DEMO_CUSTOMERS[0]!.name;
    renderRoute('/a/ventes/factures', [
      fixture(customersLateStatus, LATE_STATUS),
      ...ordersServer(undefined, orders),
      ...inv.entries,
      ...sales.entries,
      ...chatterServer().entries,
    ]);
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const input = await screen.findByRole('searchbox', { name: /Client/i });
    await user.type(input, targetName.slice(0, 5));
    await user.click(await screen.findByRole('button', { name: new RegExp(targetName, 'i') }));
    await waitFor(() => expect(screen.getByTestId('late-payer-banner')).toBeTruthy());
    // Create button MUST stay enabled (never blocks!)
    const createBtn = screen.getByRole('button', { name: /Créer la facture en brouillon/i });
    expect((createBtn as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('W5-3c Paramètres > Notifications CollectionBox', () => {
  it('renders 3 step tiles, attachPdf switch, mode switch, and enable switch', async () => {
    const transport = fixtureTransport(
      [
        fixture(mePermissions, PERMS),
        ...companyServer(),
        fixture(collectionSettingsGet, SETTINGS_ON),
        fixture(collectionSettingsSet, { ok: true }),
        fixture(mailSettingsGet, { masterOn: false, c1On: false, c2On: false, c3On: false, i1On: false, m1On: false, m2On: false, instrumentsOn: true, dailyCap: 200 }),
        fixture(mailOutboxList, []),
        fixture(mailPrefsGet, { marchesDigest: false, ownerSummary: false, canMarches: false, isOwner: true }),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } } },
    );
    const router = createMemoryRouter([{ path: '/', element: <MailSection isOwner={true} /> }]);
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    await waitFor(() => expect(screen.getByLabelText(/Activer les relances clients/i)).toBeTruthy());
    expect((screen.getByLabelText(/Palier 1/i) as HTMLInputElement).value).toBe('7');
    expect((screen.getByLabelText(/Palier 2/i) as HTMLInputElement).value).toBe('30');
    expect((screen.getByLabelText(/Palier 3/i) as HTMLInputElement).value).toBe('60');
    expect(screen.getByLabelText(/Joindre la facture/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Envoi automatique par e-mail/i }));
    await waitFor(() => expect(transport.calls.some((c) => c.name === 'collection.settings_set')).toBe(true));
  });
});
