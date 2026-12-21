import { companyPreviewLegal, meCompany, mePermissions } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { DocumentPreview } from '../../../views/preview/DocumentPreview';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoQuote, salesServer } from '../fixtures';
import { formatUnitOptionLabel, formatVatOptionLabel } from '../devis.form';

const VIEWS: ViewRenderers = {
  preview: (p) => <DocumentPreview {...p} />,
};

const QUOTE_ID = '00000000-0000-4000-8000-000000000980';

describe('S4, S5, P5: HT/TTC clarity, Aperçu legal details, AR labels', () => {
  it('S5 + S4: Aperçu shows legal name, ICE/IF/RC/address, buyer ICE, and Prix unitaire TTC', async () => {
    const quote = { ...demoQuote('sent', QUOTE_ID), pricesIncludeVat: true };
    const sales = salesServer([quote]);
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['sales.view', 'sales.manage']),
        ...companyServer({ pricesIncludeVat: true }),
        fixture(meCompany, {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Compte Test E2E',
          invoicingLive: true,
          pricesIncludeVat: true,
          lockConfirmedOrders: false,
          invoiceNumberFormat: '{kind_prefix}-{year}-{number:0000}',
          isOwner: true,
          constructionPack: false,
          costBasis: 'ht',
          costBasisStatus: { locked: false, vatOnSales: true, ledgerLive: false, vatProrataBp: 10000 },
        }),
        fixture(companyPreviewLegal, {
          companyName: 'Compte Test E2E',
          seller: {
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
          },
          partner: {
            name: 'BTP Nord',
            legalName: 'BTP Nord SA',
            ice: '009876543000012',
            if: '87654321',
            rc: '54321 Tanger',
            patente: null,
            address: '5 Avenue Hassan II',
            city: 'Tanger',
            phone: '+212539001122',
          },
        }),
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
    // Legal name (NOT account name)
    expect(await within(doc).findByText('Atelier Acier Atlas SARL')).toBeInTheDocument();
    expect(within(doc).queryByText('Compte Test E2E')).toBeNull();
    // Seller & partner IDs
    expect(within(doc).getByTestId('preview-seller-legal')).toHaveTextContent('ICE 001234567000089');
    expect(within(doc).getByTestId('preview-seller-legal')).toHaveTextContent('IF 12345678');
    expect(within(doc).getByTestId('preview-seller-legal')).toHaveTextContent('RC 98765 Casablanca');
    expect(within(doc).getByTestId('preview-partner-legal')).toHaveTextContent('ICE 009876543000012');
    // Unit price basis header
    expect(within(doc).getByRole('columnheader', { name: 'Prix unitaire TTC' })).toBeInTheDocument();
  });

  it('P5: localizes default French VAT and unit labels in Arabic while keeping FR unchanged', async () => {
    expect(formatUnitOptionLabel('pièce')).toBe('pièce');
    expect(formatVatOptionLabel({ rateBp: 2000, label: 'TVA 20 %' })).toBe('TVA 20 %');
    await setLanguage('ar');
    try {
      expect(formatUnitOptionLabel('pièce')).toBe('قطعة');
      expect(formatUnitOptionLabel('jour')).toBe('يوم');
      expect(formatUnitOptionLabel('h')).toBe('ساعة');
      expect(formatVatOptionLabel({ rateBp: 2000, label: 'TVA 20 %' })).not.toContain('TVA');
    } finally {
      await setLanguage('fr');
    }
  });
});
