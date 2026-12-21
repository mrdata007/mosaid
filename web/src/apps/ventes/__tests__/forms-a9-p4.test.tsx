import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CLIENT_FORM } from '../clients.form';
import { SettlementEvidence } from '../../comptabilite/settlement-evidence';

describe('A9 & P4: clear validation errors and labelled payment evidence inputs', () => {
  it('A9: blocks invalid 14-digit ICE and negative payment delay via "<field>!" without generic invalidNumber text', () => {
    const draft = {
      isNew: true,
      kind: 'company' as const,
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
    const errors = CLIENT_FORM.validate(draft, null);
    expect(errors['ice!']).toBe('invalidNumber');
    expect(errors.ice).toBeUndefined();
    expect(errors['paymentTermsDays!']).toBe('invalidNumber');
    expect(errors.paymentTermsDays).toBeUndefined();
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
