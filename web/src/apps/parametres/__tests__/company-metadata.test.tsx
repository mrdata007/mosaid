import { companyIndustryGet, companyLetterheadGet, companyLetterheadRemove, companyOnboardingGet, companySetOnboarding, meCompany, mePermissions } from '@erp/contract';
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
        fixture(companyLetterheadGet, { fileId: null }),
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

describe('company letterhead (1605)', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  function open(answer: { status: number; body: unknown }) {
    let fileId: string | null = null;
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['company.edit']),
        ...companyServer({ isOwner: true }),
        fixture(companyIndustryGet, () => ({ industries: [], primary: null, detail: null, suggested: null })),
        fixture(companyOnboardingGet, { logoFileId: null, vatLabel: null }),
        fixture(companyLetterheadGet, () => ({ fileId })),
        fixture(companyLetterheadRemove, () => {
          fileId = null;
          return { ok: true as const };
        }),
      ],
      {
        'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Owner' } },
        'POST /v1/company/letterhead': () => {
          if (answer.status === 200) fileId = ID;
          return answer;
        },
      },
    );
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <CompanyMetadata />
      </SessionGate>,
    );
    return userEvent.setup();
  }
  const picture = () => new File(['page'], 'entete.png', { type: 'image/png' });

  it('adds a picture, shows it, removes it', async () => {
    const user = open({ status: 200, body: { fileId: ID } });
    const save = await screen.findByRole('button', { name: 'Enregistrer le papier à en-tête' });
    expect(save).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Retirer le papier à en-tête' })).toBeNull();
    await user.upload(screen.getByLabelText('Image de la page'), picture());
    await user.click(save);
    expect(await screen.findByRole('img', { name: 'Papier à en-tête actuel' })).toHaveAttribute('src', `/v1/files/${ID}`);
    expect(screen.getByRole('status')).toHaveTextContent('Papier à en-tête enregistré');
    await user.click(screen.getByRole('button', { name: 'Retirer le papier à en-tête' }));
    expect(await screen.findByText('Papier à en-tête retiré.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Papier à en-tête actuel' })).toBeNull();
  });

  it('a picture the server refuses: one sentence says what is accepted', async () => {
    const user = open({ status: 400, body: { code: 'invalid_file' } });
    await user.upload(await screen.findByLabelText('Image de la page'), picture());
    await user.click(screen.getByRole('button', { name: 'Enregistrer le papier à en-tête' }));
    expect(await screen.findByText(/PNG ou JPEG au format A4 vertical/)).toBeInTheDocument();
  });
});
