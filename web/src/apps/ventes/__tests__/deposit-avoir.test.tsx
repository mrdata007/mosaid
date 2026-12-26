// 1571 (REVIEW STOP: money): "Avoir" on a facture d'acompte. A deposit line is credited by money (what is left of it:
// not deducted by an invoice, not credited yet). The dialog states that amount and the note's total from the server's
// figures (invoices.get lines[].creditLeftTtcCentimes), never the deposit line's own TTC, never a quantity to lower.
// Tryout 2026-12-18: it said "Baissez une quantité" with no field and "dans la limite de 1 800,00 DH" when 600 was left.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { creditNotesCreate } from '@erp/contract';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { demoOrder } from '../commandes.fixtures';
import { CreditNoteDialog, creditPlan, defaultEdits, depositCredit } from '../factures.avoir';
import { demoInvoice } from '../factures.fixtures';
import type { Invoice } from '../factures.form';

const VIEWS: ViewRenderers = { list: () => null, form: () => null };
const L20 = '00000000-0000-4000-8007-00000000a020';
const L10 = '00000000-0000-4000-8007-00000000a010';

/** A posted deposit FA-2026-0001 of 3 600,00 TTC: 20 % 1 800,00 and 10 % 1 800,00; `left` = what the server says is left. */
function deposit(left: [number | undefined, number | undefined]): Invoice {
  const base = demoInvoice('posted', demoOrder('invoiced'));
  const line = (id: string, position: number, rate: number, ht: number, vat: number, l: number | undefined) => ({
    ...base.lines[0]!,
    lineId: id,
    position,
    itemId: null,
    unitId: null,
    description: `Acompte de 30 % sur le bon de commande BC-2026-0001 du 01/12/2026 (TVA ${rate / 100} %)`,
    qty: '1.000',
    unitPriceCentimes: 180000,
    vatRateBp: rate,
    htCentimes: ht,
    vatCentimes: vat,
    ttcCentimes: 180000,
    salesOrderLineId: null,
    deductsInvoiceId: null,
    ...(l === undefined ? {} : { creditLeftTtcCentimes: l }),
  });
  return {
    ...base,
    displayNumber: 'FA-2026-0001',
    isDeposit: true,
    pricesIncludeVat: true,
    htCentimes: 313636,
    vatCentimes: 46364,
    ttcCentimes: 360000,
    lines: [line(L20, 1, 2000, 150000, 30000, left[0]), line(L10, 2, 1000, 163636, 16364, left[1])],
  };
}

function renderDialog(rec: Invoice, answers: FixtureEntry[] = []) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage']), ...answers], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter([{ path: '*', element: <CreditNoteDialog rec={rec} onClose={() => undefined} /> }], { initialEntries: ['/'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { transport, user: userEvent.setup(), calls: () => transport.calls.filter((c) => c.name === 'credit_notes.create') };
}

describe('Avoir on a deposit: the amounts come from the server', () => {
  it('depositCredit: per line what is left, the total; a line with nothing left is not sent', () => {
    expect(depositCredit(deposit([60000, 180000]))).toEqual({ lines: { [L20]: 60000, [L10]: 180000 }, totalCentimes: 240000, known: true });
    expect(depositCredit(deposit([0, 0]))).toEqual({ lines: { [L20]: 0, [L10]: 0 }, totalCentimes: 0, known: true });
    // an older answer without the figure: unknown (the dialog says the database takes what is left)
    expect(depositCredit(deposit([undefined, undefined])).known).toBe(false);
    const plan = creditPlan(deposit([0, 180000]), defaultEdits(deposit([0, 180000])));
    expect(plan).toEqual({ lines: [{ invoiceLineId: L10, qty: 1 }] });
  });

  it('partly deducted: states the amount credited per line and in total, no quantity, no 1 800,00 ceiling', async () => {
    const { user, calls } = renderDialog(deposit([60000, 180000]), [fixture(creditNotesCreate, { id: '00000000-0000-4000-8007-00000000c001' })]);
    const dlg = await screen.findByRole('dialog', { name: 'Avoir' });
    expect(within(dlg).queryByRole('textbox')).toBeNull();
    expect(dlg).not.toHaveTextContent(/Baissez|quantité|note de crédit|dans la limite/i);
    const rows = within(dlg).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Remboursé par cet avoir : 600,00 DH TTC');
    expect(rows[1]).toHaveTextContent('Remboursé par cet avoir : 1 800,00 DH TTC');
    expect(dlg).toHaveTextContent("Montant de l'avoir : 2 400,00 DH TTC");
    expect(dlg).toHaveTextContent("ce qui reste de l'acompte FA-2026-0001");
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect((calls()[0]!.input as { lines: unknown[] }).lines).toEqual([
      { invoiceLineId: L20, qty: 1 },
      { invoiceLineId: L10, qty: 1 },
    ]);
  });

  it('a line with nothing left says so and is not sent', async () => {
    const { user, calls } = renderDialog(deposit([0, 180000]), [fixture(creditNotesCreate, { id: '00000000-0000-4000-8007-00000000c002' })]);
    const dlg = await screen.findByRole('dialog', { name: 'Avoir' });
    const rows = within(dlg).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Rien à rembourser sur cette ligne : déjà déduite ou remboursée.');
    expect(dlg).toHaveTextContent("Montant de l'avoir : 1 800,00 DH TTC");
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect((calls()[0]!.input as { lines: unknown[] }).lines).toEqual([{ invoiceLineId: L10, qty: 1 }]);
  });

  it('nothing left at all: says why, offers only Fermer (no Extourner)', async () => {
    renderDialog(deposit([0, 0]));
    const dlg = await screen.findByRole('dialog', { name: 'Avoir' });
    expect(dlg).toHaveTextContent('Rien à rembourser : cet acompte est entièrement déduit par des factures ou déjà remboursé par des avoirs.');
    expect(within(dlg).queryByRole('button', { name: "Créer l'avoir" })).toBeNull();
    expect(within(dlg).getAllByRole('button', { name: 'Fermer' }).length).toBeGreaterThan(0);
  });

  it('refused (over_credit: the deposit changed meanwhile): deposit words, never a quantity', async () => {
    const { user } = renderDialog(deposit([60000, 180000]), [failure(creditNotesCreate, 400, 'over_credit')]);
    const dlg = await screen.findByRole('dialog', { name: 'Avoir' });
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    const alert = await within(dlg).findByRole('alert');
    expect(alert).toHaveTextContent("Le solde de l'acompte a changé entre-temps (une facture ou un avoir vient de l'utiliser) : rien n'a été créé. Fermez puis rouvrez l'avoir pour voir le nouveau montant.");
    expect(alert).not.toHaveTextContent(/quantité/i);
  });

  it('Arabic: the deposit wording in Arabic, Western digits', async () => {
    for (const ns of ['ventes', 'views', 'shell']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      renderDialog(deposit([60000, 180000]));
      const dlg = await screen.findByRole('dialog');
      // amounts sit in direction isolates (U+2066 / U+2069); spaces as one
      const text = (dlg.textContent ?? '').replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ');
      expect(text).toContain('المبلغ المسترجع بهذا الإشعار: 600,00 DH (TTC)');
      expect(text).toContain('مبلغ الإشعار الدائن: 2 400,00 DH (TTC)');
      expect(text).toContain('الدفعة المسبقة FA-2026-0001');
      expect(text).not.toMatch(/[\u0660-\u0669]/);
      expect(text).not.toMatch(/Remboursé|Montant de l'avoir/);
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});

describe('Avoir wording: "Avoir", never "note de crédit" (FR)', () => {
  it('an ordinary invoice: the body and the refusals say avoir', async () => {
    renderDialog(demoInvoice('posted', demoOrder('invoiced')));
    const dlg = await screen.findByRole('dialog', { name: 'Avoir' });
    expect(dlg).toHaveTextContent('Un avoir en brouillon reprend les lignes de la facture FA-2026-0012');
    expect(dlg).not.toHaveTextContent(/note de crédit/i);
    const words = [
      i18n.t('creditNoteDialog.body', { ns: 'ventes', number: 'X' }),
      i18n.t('creditNoteDialog.refusal.over', { ns: 'ventes' }),
      i18n.t('creditNoteDialog.refusal.network', { ns: 'ventes' }),
      i18n.t('creditNoteDialog.refusal.forbidden', { ns: 'ventes' }),
    ];
    for (const w of words) expect(w).not.toMatch(/note de crédit|notes de crédit/i);
  });
});
