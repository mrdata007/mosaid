import { customersCreditHold, customersExposure, mePermissions, type OpOutput } from '@erp/contract';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { PermissionsProvider, ShellConfigProvider } from '../../../shell/context';
import { FieldRow } from '../../../views/form/widgets';
import { SettlementEvidence } from '../../comptabilite/settlement-evidence';
import { supplierFormDef } from '../../comptabilite/fournisseurs';
import { CLIENT_FORM, type CustomerDraft } from '../clients.form';
import { CustomerHoldNotice } from '../wholesale/CreditHold';

type Exposure = OpOutput<typeof customersExposure>;

const baseDraft: CustomerDraft = {
  isNew: true,
  kind: 'company',
  name: 'Acier Casa',
  legalName: 'Acier Casa',
  ice: '00123456700008',
  taxId: '',
  tradeRegister: '',
  tradeRegisterCity: '',
  professionalTax: '',
  address: '',
  city: '',
  phone: '',
  paymentTermsDays: '-5',
};

const baseExposure: Exposure = {
  customerId: '00000000-0000-4000-8000-000000000001',
  creditLimitCentimes: 10_000_000,
  maxOverdueDays: null,
  warnPct: 80,
  invoicesOpenCentimes: 0,
  pendingInstrumentsCentimes: 0,
  onAccountCentimes: 0,
  receivableCentimes: 0,
  deliveredNotInvoicedCentimes: 0,
  openOrdersCentimes: 2_000_000,
  exposureCentimes: 2_000_000,
  oldestOverdueDays: null,
  bouncedCount: 0,
  bouncedCentimes: 0,
  bouncedUnsettled: false,
  colour: 'green',
};

function renderBalance(exposure: Exposure) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, ['sales.view', 'payments.view']),
      fixture(customersCreditHold, { customerId: exposure.customerId, onHold: false, reason: null, since: null, byName: null }),
      fixture(customersExposure, exposure),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const queryClient = createQueryClient();
  return render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider views={{ list: () => null, kanban: () => null, form: () => null }}>
        <PermissionsProvider fallback={null}>
          <CustomerHoldNotice rec={{ id: exposure.customerId }} />
        </PermissionsProvider>
      </ShellConfigProvider>
    </SessionGate>,
  );
}

afterEach(async () => {
  await act(() => setLanguage('fr'));
});

describe('A1, A9 & P4: customer balance, clear validation errors, and labelled evidence inputs', () => {
  it('A1: open orders do NOT inflate "Reste à payer" (uses receivableCentimes, not exposureCentimes)', async () => {
    renderBalance(baseExposure);
    const banner = await screen.findByTestId('customer-balance-banner');
    expect(banner).toHaveAttribute('data-tone', 'success');
    expect(banner.textContent).toBe('Reste à payer : 0,00\u00a0DH');
    expect(banner.textContent).not.toContain('20');
  });

  it('A1: shows receivableCentimes for non-zero balance and consistent FR (DH) / AR (د.م.) formatting', async () => {
    renderBalance({
      ...baseExposure,
      invoicesOpenCentimes: 120_000,
      receivableCentimes: 120_000,
      openOrdersCentimes: 380_000,
      exposureCentimes: 500_000,
    });
    const banner = await screen.findByTestId('customer-balance-banner');
    expect(banner).toHaveAttribute('data-tone', 'warning');
    expect(banner.textContent).toBe('Reste à payer : 1\u202f200,00\u00a0DH');

    await act(() => setLanguage('ar'));
    expect(banner.textContent).toBe('المبلغ المتبقي للأداء: \u20661\u202f200,00\u00a0د.م.\u2069');
  });

  it('A1: AR zero balance uses the same د.م. currency label and app formatter', async () => {
    await act(() => setLanguage('ar'));
    renderBalance(baseExposure);
    const banner = await screen.findByTestId('customer-balance-banner');
    expect(banner).toHaveAttribute('data-tone', 'success');
    expect(banner.textContent).toBe('المبلغ المتبقي للأداء: \u20660,00\u00a0د.م.\u2069');
  });

  it('A9: validate keeps real field names and FieldRow shows the clear hint once without duplicate invalidNumber', () => {
    const errors = CLIENT_FORM.validate(baseDraft, null);
    expect(errors.ice).toBe('invalidNumber');
    expect(errors['ice!']).toBeUndefined();
    expect(errors.paymentTermsDays).toBe('invalidNumber');
    expect(errors['paymentTermsDays!']).toBeUndefined();

    const iceField = CLIENT_FORM.left.find((f) => f.id === 'ice')!;
    const termsField = CLIENT_FORM.right.find((f) => f.id === 'paymentTermsDays')!;

    const { rerender } = render(
      <FieldRow def={iceField} draft={baseDraft} rec={null} editable error={errors.ice} onChange={() => {}} />,
    );
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent("L'ICE doit avoir 15 chiffres.");
    expect(screen.queryByText('Nombre invalide')).toBeNull();

    rerender(
      <FieldRow def={termsField} draft={baseDraft} rec={null} editable error={errors.paymentTermsDays} onChange={() => {}} />,
    );
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Le délai ne peut pas être négatif.');
    expect(screen.queryByText('Nombre invalide')).toBeNull();

    // Non-negative invalid delay keeps generic "Nombre invalide" rather than letting the long-terms note hide it
    rerender(
      <FieldRow def={termsField} draft={{ ...baseDraft, paymentTermsDays: '99999' }} rec={null} editable error="invalidNumber" onChange={() => {}} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Nombre invalide');

    // Supplier form inherits ownErrorText on ICE and shows the 15-digit error once
    const supplierForm = supplierFormDef(CLIENT_FORM as never);
    const supplierIce = supplierForm.left.find((f) => f.id === 'ice')!;
    rerender(
      <FieldRow def={supplierIce} draft={{ ...baseDraft, taxCertificateDate: null, originalCertificateDate: null, taxCertificateChange: null }} rec={null} editable error="invalidNumber" onChange={() => {}} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent("L'ICE doit avoir 15 chiffres.");
    expect(screen.queryByText('Nombre invalide')).toBeNull();
  });

  it('P4: every input and select inside SettlementEvidence has an accessible label', () => {
    const labels: Record<string, string> = {
      title: 'Retenue de TVA ou justificatif espèces',
      gross: 'Montant brut TTC',
      certificate: 'Référence attestation',
      exception: 'Exception espèces',
      none: 'Aucune',
      RAW_AGRI: 'Produits agricoles bruts',
      RETURNED_CHECK: 'Chèque impayé',
      DEPOT_BANCAIRE_JUSTIFIE: 'Dépôt bancaire justifié',
      reference: 'Référence justificatif',
      betweenTraders: 'Entre commerçants',
    };
    render(
      <SettlementEvidence
        value={{ exception: 'RAW_AGRI' }}
        change={() => {}}
        disabled={false}
        text={(k) => labels[k] ?? k}
      />,
    );
    expect(screen.getByLabelText('Montant brut TTC')).toBeInTheDocument();
    expect(screen.getByLabelText('Référence attestation')).toBeInTheDocument();
    expect(screen.getByLabelText('Exception espèces')).toBeInTheDocument();
    expect(screen.getByLabelText('Référence justificatif')).toBeInTheDocument();
  });
});
