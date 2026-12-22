import { companyIndustryGet, companyLetterheadGet, companyOnboardingGet, companySetOnboarding, meCompany, mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, useOp } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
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

describe('CompanyMetadata: replacing the company logo', () => {
  const OLD = '11111111-1111-4111-8111-111111111111';
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  let live: Set<string>;

  beforeEach(() => {
    live = new Set();
    URL.createObjectURL = vi.fn((file: Blob) => {
      const url = `blob:${(file as File).name}`;
      live.add(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => void live.delete(url));
  });
  afterEach(async () => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
    await setLanguage('fr');
  });

  const png = (name: string) => new File([name], name, { type: 'image/png' });

  function setup() {
    let logoFileId: string | null = OLD;
    const sent: unknown[] = [];
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['company.edit']),
        ...companyServer({ isOwner: true }),
        fixture(companyIndustryGet, () => ({ industries: [], primary: null, detail: null, suggested: null })),
        fixture(companyLetterheadGet, { fileId: null }),
        fixture(companyOnboardingGet, () => ({ logoFileId, vatLabel: null })),
        fixture(companySetOnboarding, (input) => {
          sent.push(input);
          const next = input as { logoFileId?: string | null };
          if (next.logoFileId !== undefined) logoFileId = next.logoFileId;
          return { ok: true as const };
        }),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Owner' } } },
    );
    const upload = vi.fn(async (path: string, file: Blob) => ({
      status: 200,
      body: { id: new URLSearchParams(path.split('?')[1]).get('id'), mime: 'image/png', bytes: file.size },
    }));
    const view = render(
      <SessionGate transport={{ ...transport, upload }} queryClient={createQueryClient()}>
        <CompanyMetadata />
      </SessionGate>,
    );
    return { user: userEvent.setup(), sent, upload, view };
  }
  const shown = () => screen.queryByRole('img', { name: 'Logo de la société' })?.getAttribute('src') ?? null;

  it('remove, then a new file: the new picture shows, never the old one, and is the one saved', async () => {
    const { user, sent, upload } = setup();
    const input = await screen.findByLabelText('Logo de la société');
    const save = screen.getByRole('button', { name: 'Enregistrer le logo et le régime de TVA' });
    expect(shown()).toContain(OLD);

    await user.click(screen.getByRole('button', { name: 'Retirer le logo' }));
    expect(shown()).toBeNull();
    expect(save).toBeEnabled();

    await user.upload(input, png('new.png'));
    expect(shown()).toBe('blob:new.png');

    await user.click(save);
    expect(await screen.findByText('Informations enregistrées.')).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(1);
    const id = (sent.at(-1) as { logoFileId: string }).logoFileId;
    expect(id).not.toBe(OLD);
    expect(shown()).toContain(id);
    expect(live.size).toBe(0);

    // and a second replacement, without removing first
    await user.upload(input, png('third.png'));
    expect(shown()).toBe('blob:third.png');
    await user.click(save);
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(shown()).toContain((sent[1] as { logoFileId: string }).logoFileId));
    expect(live.size).toBe(0);
  });

  it('a cancelled file window keeps what is on screen: the removed logo does not come back', async () => {
    const { user } = setup();
    const input = await screen.findByLabelText('Logo de la société');
    await user.click(screen.getByRole('button', { name: 'Retirer le logo' }));
    fireEvent.change(input, { target: { files: [] } });
    expect(shown()).toBeNull();
    await user.upload(input, png('new.png'));
    fireEvent.change(input, { target: { files: [] } });
    expect(shown()).toBe('blob:new.png');
  });

  it('frees the preview of each picture that is replaced, and the last one on leaving', async () => {
    const { user, view } = setup();
    const input = await screen.findByLabelText('Logo de la société');
    await user.upload(input, png('a.png'));
    await user.upload(input, png('b.png'));
    expect([...live]).toEqual(['blob:b.png']);
    view.unmount();
    expect(live.size).toBe(0);
  });

  it('says that the change is not saved yet, for a new logo and for a removal, until it is saved', async () => {
    const { user, sent } = setup();
    const input = await screen.findByLabelText('Logo de la société');
    const save = screen.getByRole('button', { name: 'Enregistrer le logo et le régime de TVA' });
    expect(screen.queryByRole('status')).toBeNull();
    await user.upload(input, png('new.png'));
    expect(screen.getByRole('status')).toHaveTextContent('Ce logo n’est pas encore enregistré');
    await user.click(screen.getByRole('button', { name: 'Retirer le logo' }));
    expect(screen.getByRole('status')).toHaveTextContent('Le logo n’est pas encore retiré');
    await user.click(save);
    await screen.findByText('Informations enregistrées.');
    expect(sent).toEqual([{ logoFileId: null }]);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(shown()).toBeNull();
  });

  it('says in Arabic that the change is not saved yet', async () => {
    await setLanguage('ar');
    const { user } = setup();
    const input = await screen.findByLabelText('شعار الشركة');
    await user.click(screen.getByRole('button', { name: 'إزالة الشعار' }));
    expect(screen.getByRole('status')).toHaveTextContent('لم تُحفظ إزالة الشعار بعد');
    await user.upload(input, png('new.png'));
    expect(screen.getByRole('img', { name: 'شعار الشركة' })).toHaveAttribute('src', 'blob:new.png');
    expect(screen.getByRole('status')).toHaveTextContent('لم يُحفظ هذا الشعار بعد');
  });
});
