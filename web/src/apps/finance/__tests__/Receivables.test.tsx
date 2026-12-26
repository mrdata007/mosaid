import { moneyReceivables, moneyReceivableCheck, moneyRecordContact, type ReceivableRow } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import { Receivables } from '../Receivables';

const today = '2026-12-15';
const row: ReceivableRow = {
  invoiceId: '10000000-0000-4000-8000-000000000001', revision: 'a'.repeat(64),
  customer: 'Atlas', reference: 'FA-1', kind: 'invoice', dueDate: '2026-12-01', daysLate: 14,
  openCentimes: '59996', lastContact: null, promiseOn: null, pause: null, phone: '+212 (0)661 12 34 56', action: 'allowed',
};
const ready = { state: 'ready', today, totalCentimes: '59996', count: 1, rows: [row], next: null } as const;
const blank = { today, totalCentimes: null, count: 0, rows: [], next: null };
const page = (r = row) => fixture(moneyReceivables, { ...ready, totalCentimes: r.openCentimes, rows: [r] });
const valid = fixture(moneyReceivableCheck, { valid: true });

function show(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  const client = createQueryClient();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<QueryClientProvider client={client}>
    <ApiProvider client={createClient(transport)}><Receivables /></ApiProvider>
  </QueryClientProvider>);
  const user = userEvent.setup();
  const click = async (name: string) => user.click(await screen.findByRole('button', { name }));
  const prepare = async () => { await click('Voir le détail'); await click('Préparer une relance'); };
  return { transport, user, open, client, click, prepare };
}

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await setLanguage('fr');
});

describe('Receivables', () => {
  it('hides disabled or forbidden data and distinguishes an empty list from a read error', async () => {
    const { click } = show(failure(moneyReceivables, 500, 'internal'), fixture(moneyReceivables, { ...blank, state: 'empty' }),
      fixture(moneyReceivables, { ...blank, state: 'off' }));
    await click('Réessayer');
    expect(await screen.findByText(/Aucun solde/)).toBeVisible();
    expect(screen.queryByText(/DH/)).toBeNull();
    await click('Actualiser');
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  });

  it('shows exact invoice balances, customer pause and recorded history without exposing blocked actions', async () => {
    const other: ReceivableRow = {
      ...row, invoiceId: crypto.randomUUID(), kind: 'opening', reference: 'AN-2', openCentimes: '19999', phone: null,
      action: 'paused', pause: { scope: 'customer', reason: 'Litige', until: '2026-12-31' },
      lastContact: { date: '2026-12-13', channel: 'call' }, promiseOn: '2026-12-20',
    };
    const { click } = show(fixture(moneyReceivables, { ...ready, rows: [{ ...row, phone: null, action: 'view' }, other], count: 2, totalCentimes: '79995' }));
    expect(await screen.findByText('799,95 DH')).toBeVisible();
    await click('Voir le détail');
    const list = screen.getByRole('list');
    for (const text of ['599,96 DH', '199,99 DH', 'FA-1', "Solde d'ouverture AN-2", 'Jours de retard 14', 'Appel 13/12/2026',
      'Paiement promis le 20/12/2026', 'ce client jusqu’au 31/12/2026 · Litige', 'Consultation uniquement']) expect(list).toHaveTextContent(text);
    expect(screen.queryByRole('button', { name: /Préparer/ })).toBeNull();
  });

  it('does not offer a reminder for a missing date, future due date, promise or disabled collection', async () => {
    const rows: ReceivableRow[] = [
      { ...row, phone: null, action: 'undated', dueDate: null, daysLate: null },
      { ...row, phone: null, action: 'not_due', dueDate: '2026-12-16', daysLate: 0 },
      { ...row, phone: null, action: 'promised', promiseOn: today },
      { ...row, phone: null, action: 'disabled' },
    ];
    const { click } = show(fixture(moneyReceivables, { ...ready, count: 4, rows: rows.map(r => ({ ...r, invoiceId: crypto.randomUUID() })), totalCentimes: '239984' }));
    await click('Voir le détail');
    expect(screen.getByText('Échéance non renseignée')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Préparer/ })).toBeNull();
  });

  it('checks every explicit link opening, uses edited text and never logs an open as a contact', async () => {
    const { user, prepare, click, open, transport } = show(page(), valid);
    await prepare();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('FA-1');
    expect(open).not.toHaveBeenCalled();
    await click('Ouvrir le téléphone');
    expect(open).toHaveBeenCalledWith('tel:+212661123456', '_self', 'noreferrer');
    await user.selectOptions(screen.getByRole('combobox'), 'whatsapp');
    const text = 'Bonjour, reçu & payé ?';
    fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
    await click('Ouvrir WhatsApp');
    expect(open).toHaveBeenLastCalledWith('https://wa.me/212661123456?text=' + encodeURIComponent(text), '_self', 'noreferrer');
    expect(transport.calls.map(c => c.name)).toEqual([moneyReceivables.name, moneyReceivableCheck.name, moneyReceivableCheck.name]);
    expect(transport.calls[2]?.input).toEqual({ invoiceId: row.invoiceId, revision: row.revision });
  });

  it.each([null, '0612 salon 345678', '0123456789', '+212 61234567', '0612 / 0612'])('keeps the text copyable without guessing a number from %s', async phone => {
    const { prepare, click, open, transport } = show(page({ ...row, phone }), valid);
    await prepare();
    expect(screen.queryByRole('button', { name: /Ouvrir/ })).toBeNull();
    await click('Copier le texte');
    expect(await navigator.clipboard.readText()).toContain('599,96');
    expect(open).not.toHaveBeenCalled();
    expect(transport.calls.map(c => c.name)).toEqual([moneyReceivables.name, moneyReceivableCheck.name]);
  });

  it('records only the explicit manual event and re-reads the promise before offering another action', async () => {
    const { prepare, click, transport, user, open } = show(page(), fixture(moneyRecordContact, { recorded: true }),
      page({ ...row, phone: null, promiseOn: today, lastContact: { date: today, channel: 'whatsapp' }, action: 'promised' }));
    await prepare();
    await user.selectOptions(screen.getByRole('combobox'), 'whatsapp');
    const date = screen.getByLabelText(/Nouvelle date/);
    fireEvent.change(date, { target: { value: '2026-12-14' } });
    await click('Enregistrer le message envoyé');
    expect(transport.calls).toHaveLength(1);
    fireEvent.change(date, { target: { value: today } });
    await click('Enregistrer le message envoyé');
    expect(await screen.findByRole('list')).toHaveTextContent('Paiement promis le 15/12/2026');
    expect(transport.calls[1]).toMatchObject({ name: moneyRecordContact.name });
    expect(transport.calls[1]?.input).toEqual({ invoiceId: row.invoiceId, revision: row.revision, channel: 'whatsapp', promiseOn: today, eventId: expect.any(String) });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('discards a stale draft without opening or copying anything and hides revoked access', async () => {
    const { prepare, click, open, client } = show(page(), fixture(moneyReceivableCheck, { valid: false }), failure(moneyReceivables, 403, 'forbidden_role'));
    await prepare();
    await click('Ouvrir le téléphone');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole('region')).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('allows keyboard toggles, and a refresh drops the editor when an invoice is disputed', async () => {
    const { user, click, open } = show(page(), page({ ...row, phone: null, action: 'paused', pause: {
      scope: 'invoice', reason: 'Montant contesté', until: null,
    } }));
    (await screen.findByRole('button', { name: 'Voir le détail' })).focus();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Préparer une relance' })).toHaveFocus();
    await user.keyboard(' ');
    expect(screen.getByRole('textbox')).toBeVisible();
    await click('Actualiser');
    expect(await screen.findByText('Montant contesté')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('restarts changed pages at the first fresh row', async () => {
    const next = 'c'.repeat(64);
    const { click, transport } = show(fixture(moneyReceivables, { ...ready, rows: [row], count: 2, totalCentimes: '79995', next }),
      fixture(moneyReceivables, { ...blank, state: 'stale' }), page({ ...row, reference: 'FA-2', openCentimes: '19999' }));
    await click('Voir le détail');
    await click('Page suivante');
    expect(await screen.findByText('FA-2')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Les données ont changé');
    expect(screen.queryByText('FA-1')).toBeNull();
    expect(transport.calls.map(c => c.input)).toEqual([{ after: null }, { after: next }, { after: null }]);
  });

  it('offers an explicit retry for a stale first page instead of resetting repeatedly', async () => {
    const { click, transport } = show(fixture(moneyReceivables, { ...blank, state: 'stale' }), page());
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de vérifier les soldes');
    expect(transport.calls).toHaveLength(1);
    await click('Réessayer');
    expect(await screen.findByRole('region')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(transport.calls.map(c => c.input)).toEqual([{ after: null }, { after: null }]);
  });

  it('keeps RTL totals and drafts exact with Western digits', async () => {
    await setLanguage('ar');
    const { click } = show(page({ ...row, openCentimes: '9007199254740993', phone: '٠٦٦١١٢٣٤٥٦' }));
    expect(await screen.findByText('\u206690 071 992 547 409,93 DH\u2069')).toHaveAttribute('dir', 'ltr');
    expect(document.documentElement.dir).toBe('rtl');
    await click('عرض التفاصيل');
    await click('تحضير تذكير');
    expect(screen.getByRole('region')).not.toHaveTextContent(/[٠-٩۰-۹]/);
    expect(screen.getByText('+212661123456')).toBeVisible();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('409,93');
  });
});
