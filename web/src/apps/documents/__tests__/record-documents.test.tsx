// Audit S1: the paperclip of the chatter opens the documents of the record and attaches a new file to it.
// The paperclip needs drive.view; the attach button needs drive.upload; the file goes to the Drive (raw bytes) and
// drive_documents.create carries the record as `linked`; nothing is asked before the paperclip is opened.
import { driveDocumentsCreate, driveRecordDocuments, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { PermissionsProvider } from '../../../shell/context';
import { Chatter } from '../../../views/chatter/Chatter';
import { chatterServer } from '../../chatter-fixtures';
import { fileUploadRoute } from '../../comptabilite/fixtures';
import { companyServer, planFixtures } from '../../fixtures';
import { resetPending } from '../events';
import { driveServer, ROLES } from '../fixtures';

const RECORD = { recordType: 'quote' as const, recordId: '00000000-0000-4000-8000-000000000952' };
const pdf = (name: string) => new File([new Uint8Array(1200)], name, { type: 'application/pdf', lastModified: 1_700_000_000_000 });

function renderChatter(permissions: string[]) {
  const drive = driveServer({ permissions, isOwner: false, roleId: ROLES.ventes });
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...planFixtures(), ...chatterServer().entries, ...drive.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/files': drive.uploadRoute(fileUploadRoute),
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <PermissionsProvider>
        <Chatter record={RECORD} now={new Date('2026-11-17T16:00:00Z')} />
      </PermissionsProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>) };
}

beforeEach(() => resetPending());

describe('record documents (chatter paperclip)', () => {
  it('no drive.view: no paperclip button, no request', async () => {
    const { calls } = renderChatter(['sales.view', 'chatter.post']);
    await screen.findByRole('region', { name: 'Discussion' });
    await waitFor(() => expect(calls('chatter.summary')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Pièces jointes' })).toBeNull();
    expect(calls(driveRecordDocuments.name)).toHaveLength(0);
  });

  it('drive.view only: lists the documents, nothing is asked before the click, no attach button', async () => {
    const { user, calls } = renderChatter(['sales.view', 'drive.view']);
    const clip = await screen.findByRole('button', { name: 'Pièces jointes' });
    expect(calls(driveRecordDocuments.name)).toHaveLength(0);
    await user.click(clip);
    const panel = await screen.findByRole('region', { name: 'Pièces jointes' });
    await within(panel).findByText("Aucun document n'est joint à cette fiche.");
    expect(calls(driveRecordDocuments.name)).toEqual([RECORD]);
    expect(within(panel).queryByLabelText('Joindre un fichier')).toBeNull();
  });

  it('drive.upload: the file goes to the Drive and is linked to this record, then listed', async () => {
    const { user, calls } = renderChatter(['sales.view', 'drive.view', 'drive.upload']);
    await user.click(await screen.findByRole('button', { name: 'Pièces jointes' }));
    const panel = await screen.findByRole('region', { name: 'Pièces jointes' });
    await within(panel).findByText("Aucun document n'est joint à cette fiche.");
    const input = await within(panel).findByLabelText('Joindre un fichier');
    await user.upload(input, pdf('Bon pour accord.pdf'));
    await waitFor(() => expect(calls(driveDocumentsCreate.name)).toHaveLength(1));
    expect(calls(driveDocumentsCreate.name)[0]).toMatchObject({ name: 'Bon pour accord.pdf', linked: RECORD });
    await within(panel).findByRole('button', { name: 'Bon pour accord.pdf' });
  });
});
