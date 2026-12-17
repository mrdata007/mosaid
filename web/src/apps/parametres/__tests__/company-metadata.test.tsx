import { companyIndustryGet, companyOnboardingGet, companySetOnboarding, meCompany, mePermissions } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient, useOp } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { companyServer } from '../../fixtures';
import { CompanyMetadata } from '../company-metadata';

function Probe() {
  const company = useOp(meCompany, {});
  return (
    <>
      <span data-testid="company-probe">{company.data?.name ?? 'loading'}</span>
      <CompanyMetadata />
    </>
  );
}

describe('CompanyMetadata cache invalidation (BUG-019)', () => {
  it('invalidates me.company after saving company.set_onboarding', async () => {
    let vatLabel: string | null = 'TVA 20 %';
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['company.edit']),
        ...companyServer({ isOwner: true }),
        fixture(companyIndustryGet, () => ({ industries: [], primary: null, detail: null, suggested: null })),
        fixture(companyOnboardingGet, () => ({ logoFileId: null, vatLabel })),
        fixture(companySetOnboarding, (input) => {
          const next = input as { vatLabel?: string | null };
          if ('vatLabel' in next) vatLabel = next.vatLabel ?? null;
          return { ok: true as const };
        }),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Owner' } } },
    );
    const user = userEvent.setup();
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <Probe />
      </SessionGate>,
    );

    await waitFor(() => expect(screen.getByTestId('company-probe')).not.toHaveTextContent('loading'));
    const callsBeforeSave = transport.calls.filter((c) => c.name === meCompany.name).length;

    const input = await screen.findByLabelText('Régime de TVA');
    await user.clear(input);
    await user.type(input, 'Exonérée');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le logo et le régime de TVA' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Informations enregistrées.');
    await waitFor(() => {
      const callsAfterSave = transport.calls.filter((c) => c.name === meCompany.name).length;
      expect(callsAfterSave).toBeGreaterThan(callsBeforeSave);
    });
  });
});
