// "Télécharger XML (UBL 2.1)" on an issued invoice: the button only on a posted invoice, the file named after the
// invoice number, the route's refusals said in plain French (never a code), the VAT rounding notice.
import { invoicesMissingMentions, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type Answer, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { ordersServer, ordersState } from '../commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../factures.fixtures';
import { ublFileName } from '../factures.ubl';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const BUTTON = { name: 'Télécharger XML (UBL 2.1)' };
const XML = '<?xml version="1.0"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>';
const ublRoute = (id: string) => `GET /v1/invoices/${id}/ubl`;
const xmlAnswer = (headers: Record<string, string> = {}): Answer => ({ status: 200, body: XML, headers: new Headers({ 'content-type': 'application/xml', ...headers }) });

function renderAt(id: string, route: Answer, opts: { permissions?: string[]; first?: FixtureEntry[]; ublEnabled?: boolean } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders, { live: true });
  const transport = fixtureTransport(
    [
      fixture(mePermissions, opts.permissions ?? ['sales.view', 'sales.manage', 'sales.post', 'payments.view']),
      ...(opts.first ?? []),
      ...companyServer({ invoicingLive: true, ...(opts.ublEnabled !== undefined ? { ublEnabled: opts.ublEnabled } : {}) }),
      ...ordersServer(undefined, orders),
      ...inv.entries,
      ...salesServer().entries,
      ...chatterServer().entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } }, [ublRoute(id)]: route },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/ventes/factures/${id}`] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: transport.calls, transport, router };
}

let saved: { name: string; blob: Blob }[];
beforeEach(() => {
  saved = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn((b: Blob) => (saved.push({ name: '', blob: b }), 'blob:x')), revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved[saved.length - 1]!.name = this.download;
  });
});
afterEach(() => vi.restoreAllMocks());

describe('Télécharger XML (UBL 2.1)', () => {
  it('posted credit note: the button downloads the XML under the credit note number (AV-2026-0001.xml); a draft credit note has none', async () => {
    const { user, transport, router } = renderAt(FORM_INVOICES.posted, xmlAnswer());
    const asked: string[] = [];
    const get = transport.get.bind(transport);
    transport.get = async (path) => (path.endsWith('/ubl') ? (asked.push(path), xmlAnswer()) : get(path));
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    await user.dblClick(within(screen.getByRole('dialog', { name: 'Avoir' })).getByRole('button', { name: "Créer l'avoir" }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    expect(screen.queryByRole('button', BUTTON)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    // FW1 (MOS-UX-004): Confirmer asks once first (number, totals, consequence); the posting is unchanged
    const sheet = await screen.findByRole('dialog', { name: 'Confirmer cet avoir ?' });
    await user.click(within(sheet).getByRole('button', { name: "Confirmer l'avoir" }));
    expect(await screen.findByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', BUTTON));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.name).toBe('AV-2026-0001.xml');
    expect(asked).toEqual([`/v1/invoices/${router.state.location.pathname.split('/').pop()}/ubl`]);
  }, 25_000);

  it('file name = the invoice number; unsafe characters become "-"', () => {
    expect(ublFileName({ displayNumber: 'FA-2026-0001', id: 'x' })).toBe('FA-2026-0001.xml');
    expect(ublFileName({ displayNumber: 'FA/2026 0001', id: 'x' })).toBe('FA-2026-0001.xml');
  });

  it('posted invoice: the button downloads the XML as FA-2026-0012.xml, no PIN, a done notice', async () => {
    const { user, calls } = renderAt(FORM_INVOICES.posted, xmlAnswer());
    await user.click(await screen.findByRole('button', BUTTON));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.name).toBe('FA-2026-0012.xml');
    expect(await saved[0]!.blob.text()).toBe(XML);
    expect(calls.filter((c) => c.name.includes('step_up') || c.name.includes('pin'))).toEqual([]);
    expect(await screen.findByText('Fichier XML UBL 2.1 téléchargé.')).toBeInTheDocument();
  });

  it('a draft invoice has no such button', async () => {
    renderAt(FORM_INVOICES.draft, xmlAnswer());
    expect(await screen.findByRole('button', { name: 'Confirmer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', BUTTON)).toBeNull();
  });

  it('without sales.view the button is not drawn', async () => {
    renderAt(FORM_INVOICES.posted, xmlAnswer(), { permissions: ['payments.view'] });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('button', BUTTON)).toBeNull();
  });

  it('when ublEnabled is false, the button is hidden on posted invoices and credit notes; when true (or unset) it is shown', async () => {
    const { user } = renderAt(FORM_INVOICES.posted, xmlAnswer(), { ublEnabled: false });
    expect(await screen.findByRole('button', { name: 'Avoir' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', BUTTON)).toBeNull());
    // Also hidden on a posted credit note
    await user.click(screen.getByRole('button', { name: 'Avoir' }));
    await user.dblClick(within(screen.getByRole('dialog', { name: 'Avoir' })).getByRole('button', { name: "Créer l'avoir" }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const sheet = await screen.findByRole('dialog', { name: 'Confirmer cet avoir ?' });
    await user.click(within(sheet).getByRole('button', { name: "Confirmer l'avoir" }));
    expect(await screen.findByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeInTheDocument();
    expect(screen.queryByRole('button', BUTTON)).toBeNull();
  }, 25_000);

  it('when ublEnabled is explicitly true, the button is shown', async () => {
    renderAt(FORM_INVOICES.posted, xmlAnswer(), { ublEnabled: true });
    expect(await screen.findByRole('button', BUTTON)).toBeInTheDocument();
  });

  it('VAT rounding warning header: the file is still saved and a notice says so', async () => {
    const { user } = renderAt(FORM_INVOICES.posted, xmlAnswer({ 'X-Vat-Rounding-Warning': '2000:+1' }));
    await user.click(await screen.findByRole('button', BUTTON));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(await screen.findByText(/écart d'arrondi de TVA/)).toBeInTheDocument();
  });

  it('422 einvoice_invalid_input: a dialog names the missing fields and whose they are, never the code', async () => {
    const first = [fixture(invoicesMissingMentions, { missing: ['seller.ice', 'buyer.address'] })];
    const { user } = renderAt(FORM_INVOICES.posted, { status: 422, body: { code: 'einvoice_invalid_input' } }, { first });
    await user.click(await screen.findByRole('button', BUTTON));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Le fichier XML ne peut pas être créé')).toBeInTheDocument();
    expect(await within(dialog).findByText(/Votre société : ICE \(Paramètres › Société\)/)).toBeInTheDocument();
    expect(within(dialog).getByText(/fiche du client\)/)).toBeInTheDocument();
    expect(saved).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/einvoice_/);
  });

  it('422 for another reason: a plain sentence, no code', async () => {
    const { user } = renderAt(FORM_INVOICES.posted, { status: 422, body: { code: 'einvoice_holdback_unsupported' } });
    await user.click(await screen.findByRole('button', BUTTON));
    expect(await screen.findByText('Cette facture contient une retenue qui ne peut pas être écrite en XML UBL 2.1. Utilisez le PDF.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/einvoice_/);
  });

  it('422 einvoice_deposit_unsupported (deposit, or an invoice that deducts one): said in words, not the generic error', async () => {
    const { user } = renderAt(FORM_INVOICES.posted, { status: 422, body: { code: 'einvoice_deposit_unsupported' } });
    await user.click(await screen.findByRole('button', BUTTON));
    expect(
      await screen.findByText(
        "Le format électronique (XML UBL 2.1) n'est pas disponible pour les factures d'acompte, les factures qui déduisent un acompte et leurs avoirs. Utilisez le PDF.",
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/einvoice_|Contactez le support/);
  });

  it('Arabic: the deposit refusal is in Arabic', async () => {
    for (const ns of ['ventes', 'views', 'shell', 'compta']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      const { user } = renderAt(FORM_INVOICES.posted, { status: 422, body: { code: 'einvoice_deposit_unsupported' } });
      await user.click(await screen.findByRole('button', { name: 'تنزيل XML (UBL 2.1)' }));
      expect(
        await screen.findByText('الصيغة الإلكترونية (XML UBL 2.1) غير متاحة لفواتير التسبيق وللفواتير التي تخصم تسبيق ولإشعاراتها الدائنة. استعمل PDF.'),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('fr');
    }
  });

  it('404: invoice not found, said in words', async () => {
    const { user } = renderAt(FORM_INVOICES.posted, { status: 404, body: { code: 'not_found' } });
    await user.click(await screen.findByRole('button', BUTTON));
    expect(await screen.findByText(/Facture introuvable/)).toBeInTheDocument();
  });

  it('Arabic: the button and the notice are in Arabic', async () => {
    for (const ns of ['ventes', 'views', 'shell', 'compta']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      const { user } = renderAt(FORM_INVOICES.posted, xmlAnswer());
      await user.click(await screen.findByRole('button', { name: 'تنزيل XML (UBL 2.1)' }));
      expect(await screen.findByText('تم تنزيل ملف XML بصيغة UBL 2.1.')).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});
