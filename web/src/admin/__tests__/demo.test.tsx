// Demandes de démo (slice A6): the list with its states and the status filter (counts), a status change through the
// reason dialog (clientEventId + reason, reload, refusal said), hidden for lecture; the CSV export for admin only
// (reason + optional since day, the file saved, a refusal said and nothing saved).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { csvFileName } from '../demo/DemoPage';
import { BOM, saveCsv } from '../demo/download';
import { fail, ok, renderAdmin, sessionAs, type Handler } from './kit';

const REASON = 'rappel fait, rendez-vous lundi';
const ID1 = '44444444-4444-4444-8444-444444444444';
const ID2 = '55555555-5555-4555-8555-555555555555';

const row = (over: Record<string, unknown> = {}) => ({
  id: ID1,
  createdAt: '2026-11-19T09:00:00.000Z',
  firstName: 'Salma',
  lastName: 'Essai',
  email: 'salma@exemple.test',
  companySize: '11-50',
  companyName: 'Essai Travaux SARL',
  ice: '000000000000101',
  jobRole: 'Gérante',
  heardFrom: null,
  status: 'new',
  statusAt: null,
  statusByName: null,
  statusNote: null,
  companyId: null,
  ...over,
});
const LIST = {
  total: 2,
  counts: { new: 1, contacted: 1, converted: 0, rejected: 0 },
  rows: [row(), row({ id: ID2, firstName: 'Karim', lastName: 'Retour', email: 'karim@exemple.test', status: 'contacted', statusAt: '2026-11-19T10:00:00.000Z', statusByName: 'Ali', statusNote: 'premier appel fait' })],
};

function setup(role: 'lecture' | 'exploitation' | 'admin', extra: Record<string, Handler[]> = {}, list: Handler[] = [ok(LIST)]) {
  return renderAdmin({ 'GET /session': [sessionAs(role)], 'GET /demo-requests': list, ...extra }, '/demandes');
}

const rowOf = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

describe('list', () => {
  it('rows newest first with status badges, follow-up line, counts in the filter', async () => {
    setup('lecture');
    expect(await screen.findByText('Salma Essai')).toBeInTheDocument();
    expect(rowOf('Salma Essai')).toHaveTextContent('salma@exemple.test');
    expect(rowOf('Salma Essai')).toHaveTextContent('Nouvelle');
    expect(rowOf('Karim Retour')).toHaveTextContent('Contactée');
    expect(rowOf('Karim Retour')).toHaveTextContent(/Ali, le .* — premier appel fait/);
    const filter = screen.getByRole('combobox', { name: 'Filtrer par suivi' });
    expect(within(filter).getByRole('option', { name: 'Nouvelle (1)' })).toBeInTheDocument();
    expect(within(filter).getByRole('option', { name: 'Contactée (1)' })).toBeInTheDocument();
  });

  it('the filter asks the server with status and page 1', async () => {
    const { user, calls } = setup('lecture');
    await screen.findByText('Salma Essai');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrer par suivi' }), 'rejected');
    await waitFor(() => expect(calls.filter((c) => c.path === '/demo-requests').at(-1)?.query.get('status')).toBe('rejected'));
    expect(calls.filter((c) => c.path === '/demo-requests').at(-1)?.query.get('page')).toBe('1');
  });

  it('empty and error states', async () => {
    setup('lecture', {}, [ok({ total: 0, counts: { new: 0, contacted: 0, converted: 0, rejected: 0 }, rows: [] })]);
    expect(await screen.findByText('Aucune demande de démo.')).toBeInTheDocument();
  });

  it('error: message and retry', async () => {
    const { user } = setup('lecture', {}, [fail(500, 'internal'), ok(LIST)]);
    expect(await screen.findByText('Une erreur est survenue. Réessayez.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /réessayer/i }));
    expect(await screen.findByText('Salma Essai')).toBeInTheDocument();
  });

  it('lecture: no status button, no export', async () => {
    setup('lecture');
    await screen.findByText('Salma Essai');
    expect(screen.queryByRole('button', { name: /Changer le suivi/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Exporter (CSV)' })).toBeNull();
  });
});

describe('status change', () => {
  it('exploitation: status + reason -> POST { status, clientEventId, reason }, toast, list reloaded; no export button', async () => {
    const { user, calls } = setup('exploitation', { [`POST /demo-requests/${ID1}/status`]: [ok({ data: { id: ID1, status: 'rejected' } })] });
    await screen.findByText('Salma Essai');
    expect(screen.queryByRole('button', { name: 'Exporter (CSV)' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Changer le suivi de Salma Essai' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Nouveau suivi'), 'rejected');
    const go = within(dialog).getByRole('button', { name: 'Continuer' });
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), 'court');
    expect(go).toBeDisabled();
    await user.clear(within(dialog).getByLabelText('Motif (noté au journal)'));
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(go);
    expect(await screen.findByText('Suivi enregistré et noté au journal.')).toBeInTheDocument();
    const w = calls.find((c) => c.method === 'POST');
    expect(w?.path).toBe(`/demo-requests/${ID1}/status`);
    expect(w?.body).toEqual({ status: 'rejected', clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), reason: REASON });
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/demo-requests')).toHaveLength(2));
  });

  it('a clear refusal is said inside the dialog (kept open), nothing reloaded', async () => {
    const { user, calls } = setup('exploitation', { [`POST /demo-requests/${ID2}/status`]: [fail(400, 'invalid_input')] });
    await screen.findByText('Karim Retour');
    await user.click(screen.getByRole('button', { name: 'Changer le suivi de Karim Retour' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Nouveau suivi')).toHaveValue('contacted');
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Une valeur n'est pas valide.");
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/demo-requests')).toHaveLength(1);
  });

  it('an unclear failure (invalid_event) keeps the dialog, says to check first and reads the list again', async () => {
    const { user, calls } = setup('exploitation', { [`POST /demo-requests/${ID2}/status`]: [fail(400, 'invalid_event')] });
    await screen.findByText('Karim Retour');
    await user.click(screen.getByRole('button', { name: 'Changer le suivi de Karim Retour' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), REASON);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Vérifiez d’abord/);
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/demo-requests')).toHaveLength(2));
  });
});

describe('CSV export (admin)', () => {
  const created: string[] = [];
  beforeEach(() => {
    created.length = 0;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      created.push(this.download);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reason + since -> POST export { since, clientEventId, reason }; the file is saved under its name', async () => {
    const csv = '﻿"Reçue le";"Prénom"\r\n';
    const { user, calls } = setup('admin', { 'POST /demo-requests/export': [{ status: 200, body: csv }] });
    await screen.findByText('Salma Essai');
    await user.click(screen.getByRole('button', { name: 'Exporter (CSV)' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('loi 09-08');
    await user.type(within(dialog).getByLabelText('Depuis le (facultatif)'), '01/11/2026{Enter}');
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), 'campagne d’appels de novembre');
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Fichier CSV téléchargé. Export noté au journal.')).toBeInTheDocument();
    const w = calls.find((c) => c.method === 'POST');
    expect(w?.path).toBe('/demo-requests/export');
    expect(w?.body).toEqual({ since: '2026-11-01', clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), reason: 'campagne d’appels de novembre' });
    expect(created).toEqual([csvFileName()]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });

  it('a refusal is said and no file is saved', async () => {
    const { user } = setup('admin', { 'POST /demo-requests/export': [fail(403, 'forbidden_role')] });
    await screen.findByText('Salma Essai');
    await user.click(screen.getByRole('button', { name: 'Exporter (CSV)' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), 'campagne d’appels de novembre');
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Votre rôle ne permet pas cette action.');
    expect(created).toEqual([]);
  });

  it('saveCsv: a hidden link with the file name, clicked once, removed, URL released', () => {
    saveCsv('a;b\r\n', 'x.csv');
    expect(created).toEqual(['x.csv']);
    expect(document.querySelector('a[download]')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it('saveCsv: the saved file starts with the UTF-8 BOM bytes, once (S3-1)', async () => {
    for (const text of ['Reçue;é\r\n', BOM + 'Reçue;é\r\n']) {
      const bytes = new Uint8Array(await saveCsv(text, 'x.csv').arrayBuffer());
      expect(Array.from(bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      expect(Array.from(bytes.subarray(3, 6))).not.toEqual([0xef, 0xbb, 0xbf]);
    }
  });

  it('the file name is the Casablanca day', () => {
    expect(csvFileName(new Date('2024-06-20T23:30:00Z'))).toBe('demandes-demo-2024-06-21.csv');
  });

  it('uses DateInput (jj/mm/aaaa + calendar) instead of a browser <input type="date">', async () => {
    const { user } = setup('admin');
    await screen.findByText('Salma Essai');
    await user.click(screen.getByRole('button', { name: 'Exporter (CSV)' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('input[type="date"]')).toBeNull();
    expect(within(dialog).getByLabelText('Depuis le (facultatif)')).toHaveAttribute('placeholder', 'jj/mm/aaaa');
  });
});
