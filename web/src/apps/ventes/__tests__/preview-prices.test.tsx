import { companyLetterheadGet, companyPreviewLegal, LEGAL_AR, meCompany, mePermissions, partyOf } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { DocumentPreview } from '../../../views/preview/DocumentPreview';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoQuote, salesServer } from '../fixtures';
import { DEVIS_FORM, formatUnitOptionLabel, formatVatOptionLabel, usePriceBasisLabel } from '../devis.form';
import { fullForm } from './full-form';

const VIEWS: ViewRenderers = {
  preview: (p) => <DocumentPreview {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const QUOTE_ID = '00000000-0000-4000-8000-000000000980';

const SELLER = {
  legalName: 'Atelier Acier Atlas SARL',
  legalForm: 'SARL',
  capital: '100 000 DH',
  ice: '001234567000089',
  if: '12345678',
  rc: '98765',
  tradeRegisterCity: 'Casablanca',
  patente: '34567890',
  cnss: '7654321',
  address: '12 Zone Industrielle',
  city: 'Casablanca',
  phone: '+212522001122',
  email: 'contact@atlas.ma',
};

const PARTNER = {
  name: 'BTP Nord',
  legalName: 'BTP Nord SA',
  ice: '009876543000012',
  if: '87654321',
  rc: '54321 Tanger',
  patente: null,
  address: '5 Avenue Hassan II',
  city: 'Tanger',
  phone: '+212539001122',
};

const SELLER_RAW = {
  legal_name: SELLER.legalName,
  legal_form: SELLER.legalForm,
  capital: SELLER.capital,
  ice: SELLER.ice,
  if: SELLER.if,
  rc: SELLER.rc,
  trade_register_city: SELLER.tradeRegisterCity,
  patente: SELLER.patente,
  cnss: SELLER.cnss,
  address: SELLER.address,
  city: SELLER.city,
  phone: SELLER.phone,
  email: SELLER.email,
};

const PARTNER_RAW = {
  legal_name: PARTNER.legalName,
  ice: PARTNER.ice,
  if: PARTNER.if,
  rc: PARTNER.rc,
  patente: PARTNER.patente,
  address: PARTNER.address,
  city: PARTNER.city,
  phone: PARTNER.phone,
};

function companyEntry(pricesIncludeVat: boolean) {
  return fixture(meCompany, {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Compte Test E2E',
    invoicingLive: true,
    pricesIncludeVat,
    lockConfirmedOrders: false,
    invoiceNumberFormat: '{kind_prefix}-{year}-{number:0000}',
    isOwner: true,
    constructionPack: false,
    costBasis: 'ht',
    costBasisStatus: { locked: false, vatOnSales: true, ledgerLive: false, vatProrataBp: 10000 },
  });
}

function renderPreview(path: string, { quote, companyTtc, letterhead = null }: { quote: ReturnType<typeof demoQuote>; companyTtc: boolean; letterhead?: string | null }) {
  const sales = salesServer([quote]);
  const transport = fixtureTransport(
    [
      fixture(mePermissions, ['sales.view', 'sales.manage']),
      ...companyServer({ pricesIncludeVat: companyTtc }),
      companyEntry(companyTtc),
      fixture(companyLetterheadGet, { fileId: letterhead }),
      fixture(companyPreviewLegal, {
        companyName: 'Compte Test E2E',
        seller: SELLER,
        partner: quote.customerId ? PARTNER : null,
      }),
      ...sales.entries,
      ...chatterServer().entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  return render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
}

describe('S4, S5, P5: HT/TTC clarity, Aperçu legal details, AR labels', () => {
  it('1605: with a letterhead the Aperçu shows its header, and the legal mentions once, in its footer', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    renderPreview(`/a/ventes/devis/${QUOTE_ID}/apercu`, { quote: demoQuote('sent', QUOTE_ID), companyTtc: false, letterhead: id });
    expect((await screen.findByTestId('preview-letterhead')).style.backgroundImage).toContain(`/v1/files/${id}`);
    const legal = await screen.findAllByTestId('preview-seller-legal');
    expect(legal).toHaveLength(1);
    expect(legal[0]!.closest('.o-portal__paper-foot')).not.toBeNull();
  });

  it('S5 + S4: FR Aperçu matches PDF partyOf() lines (no duplicate legalForm) and shows Prix unitaire TTC', async () => {
    const quote = { ...demoQuote('sent', QUOTE_ID), pricesIncludeVat: true };
    renderPreview(`/a/ventes/devis/${QUOTE_ID}/apercu`, { quote, companyTtc: true });

    const doc = await screen.findByRole('article', { name: 'Document' });
    const expectedSeller = partyOf(SELLER_RAW, 'Compte Test E2E', 'fr');
    const expectedPartner = partyOf(PARTNER_RAW, PARTNER.name, 'fr');

    expect(await within(doc).findByText(expectedSeller.name)).toBeInTheDocument();
    expect(within(doc).queryByText('Compte Test E2E')).toBeNull();
    // Exact line-by-line parity with PDF partyOf()
    const sellerBox = within(doc).getByTestId('preview-seller-legal');
    expect(Array.from(sellerBox.querySelectorAll('p')).map((p) => p.textContent)).toEqual(expectedSeller.lines);
    // legalForm "SARL" is already inside "Atelier Acier Atlas SARL", so it is NOT repeated
    expect(sellerBox.textContent).not.toContain('SARL —');
    const partnerBox = within(doc).getByTestId('preview-partner-legal');
    expect(Array.from(partnerBox.querySelectorAll('div')).map((d) => d.textContent)).toEqual(expectedPartner.lines);
    expect(within(doc).getByRole('columnheader', { name: 'Prix unitaire TTC' })).toBeInTheDocument();
  });

  it('S5: AR Aperçu reuses official LEGAL_AR labels and matches PDF partyOf(..., "ar")', async () => {
    await setLanguage('ar');
    try {
      const quote = { ...demoQuote('sent', QUOTE_ID), pricesIncludeVat: false };
      renderPreview(`/a/ventes/devis/${QUOTE_ID}/apercu`, { quote, companyTtc: false });

      const doc = await screen.findByRole('article');
      const expectedSeller = partyOf(SELLER_RAW, 'Compte Test E2E', 'ar');
      const expectedPartner = partyOf(PARTNER_RAW, PARTNER.name, 'ar');

      expect(await within(doc).findByText(expectedSeller.name)).toBeInTheDocument();
      const sellerBox = await within(doc).findByTestId('preview-seller-legal');
      expect(Array.from(sellerBox.querySelectorAll('p')).map((p) => p.textContent)).toEqual(expectedSeller.lines);
      expect(sellerBox.textContent).toContain(LEGAL_AR.ice);
      expect(sellerBox.textContent).toContain(LEGAL_AR.if);
      expect(sellerBox.textContent).toContain(LEGAL_AR.rc);
      expect(sellerBox.textContent).toContain(LEGAL_AR.patente);
      expect(sellerBox.textContent).toContain(LEGAL_AR.cnss);
      expect(sellerBox.textContent).toContain(LEGAL_AR.capital);
      expect(sellerBox.textContent).not.toContain('Patente');

      const partnerBox = within(doc).getByTestId('preview-partner-legal');
      expect(Array.from(partnerBox.querySelectorAll('div')).map((d) => d.textContent)).toEqual(expectedPartner.lines);
    } finally {
      await setLanguage('fr');
    }
  });

  it('S5: draft quote with no customer still loads seller legal letterhead (not account name)', async () => {
    const quote = { ...demoQuote('draft', QUOTE_ID), pricesIncludeVat: false };
    const origPartnerId = DEVIS_FORM.preview!.partnerId;
    const origInvoiceId = DEVIS_FORM.preview!.invoiceId;
    DEVIS_FORM.preview!.partnerId = () => null;
    DEVIS_FORM.preview!.invoiceId = () => null;
    try {
      const sales = salesServer([quote]);
      const transport = fixtureTransport(
        [
          fixture(mePermissions, ['sales.view', 'sales.manage']),
          ...companyServer({ pricesIncludeVat: false }),
          companyEntry(false),
          fixture(companyPreviewLegal, { companyName: 'Compte Test E2E', seller: SELLER, partner: null }),
          ...sales.entries,
          ...chatterServer().entries,
        ],
        { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
      );
      const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/ventes/devis/${QUOTE_ID}/apercu`] });
      render(
        <SessionGate transport={transport} queryClient={createQueryClient()}>
          <ShellConfigProvider views={VIEWS}>
            <RouterProvider router={router} />
          </ShellConfigProvider>
        </SessionGate>,
      );

      const doc = await screen.findByRole('article', { name: 'Document' });
      expect(await within(doc).findByText('Atelier Acier Atlas SARL')).toBeInTheDocument();
      expect(within(doc).queryByText('Compte Test E2E')).toBeNull();
      expect(within(doc).getByTestId('preview-seller-legal')).toHaveTextContent('ICE : 001234567000089');
      expect(transport.calls.some((c) => c.name === 'company.preview_legal')).toBe(true);
    } finally {
      DEVIS_FORM.preview!.partnerId = origPartnerId;
      DEVIS_FORM.preview!.invoiceId = origInvoiceId;
    }
  });

  it('S4: after company flips HT -> TTC, an old HT quote still shows HT on the form and Aperçu', async () => {
    const quote = { ...demoQuote('sent', QUOTE_ID), pricesIncludeVat: false };
    renderPreview(`/a/ventes/devis/${QUOTE_ID}`, { quote, companyTtc: true });
    await fullForm();
    expect(await screen.findByRole('columnheader', { name: 'Prix unitaire HT' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Prix unitaire TTC' })).toBeNull();
  });

  it('S4: usePriceBasisLabel reads record flag and falls back to company only when undefined', async () => {
    function Probe() {
      const ht = usePriceBasisLabel({ pricesIncludeVat: false });
      const ttc = usePriceBasisLabel({ pricesIncludeVat: true });
      const fallback = usePriceBasisLabel({});
      return <div data-testid="probe">{`${ht}|${ttc}|${fallback}`}</div>;
    }
    const transport = fixtureTransport([companyEntry(true)], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } },
    });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <Probe />
      </SessionGate>,
    );
    expect(await screen.findByText('HT|TTC|TTC')).toBeInTheDocument();
  });

  it('P5: localizes default French VAT and unit labels in Arabic while keeping FR unchanged', async () => {
    expect(formatUnitOptionLabel('pièce')).toBe('pièce');
    expect(formatVatOptionLabel({ rateBp: 2000, label: 'TVA 20 %' })).toBe('TVA 20 %');
    await setLanguage('ar');
    try {
      expect(formatUnitOptionLabel('pièce')).toBe('قطعة');
      expect(formatUnitOptionLabel('jour')).toBe('يوم');
      expect(formatUnitOptionLabel('h')).toBe('ساعة');
      expect(formatUnitOptionLabel('lot')).toBe('دفعة');
      expect(formatVatOptionLabel({ rateBp: 2000, label: 'TVA 20 %' })).toBe('\u2066TVA 20 %\u2069');
    } finally {
      await setLanguage('fr');
    }
  });
});
