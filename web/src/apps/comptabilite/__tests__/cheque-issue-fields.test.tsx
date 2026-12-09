// 1484 web: the issue dialog carries cause, remarks, invoice date, payment delay, due date, the LCN fields,
// « Duplicata de » and the print options. Every option and every new field is off or empty unless filled in.
import {
  instrumentBooksList,
  issuedDuplicateCandidates,
  issuedSave,
  mePermissions,
} from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { portfolioServer } from '../portfolio.fixtures';
import '../screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const PERMS = ['sales.view', 'partners.view', 'payments.view', 'payments.record', 'supplier_payments.view', 'supplier_payments.record', 'cheques.prepare', 'cheques.issue'];
const chequeBook = {
  id: '10000000-0000-4000-8000-000000000001', bankAccountId: '10000000-0000-4000-8000-000000000002', kind: 'cheque' as const,
  series: 'CH', firstNumber: '0000001', lastNumber: '0000005', receivedOn: '2026-01-01', status: 'active' as const, note: null,
};
const lcnBook = { ...chequeBook, id: '10000000-0000-4000-8000-000000000003', kind: 'lcn' as const, series: 'LC', firstNumber: '0100', lastNumber: '0105' };
const spoiledLeaf = '10000000-0000-4000-8000-0000000000a1';
const candidates = [
  { leafId: spoiledLeaf, bookId: chequeBook.id, number: '0000002', state: 'spoiled' as const, payeeName: null, amountCentimes: null },
  { leafId: '10000000-0000-4000-8000-0000000000a2', bookId: chequeBook.id, number: '0000003', state: 'cancelled' as const, payeeName: 'Bois SARL', amountCentimes: 250_000 },
];
const savedId = '30000000-0000-4000-8000-000000000001';

function open(extra: FixtureEntry[] = []) {
  const pf = portfolioServer();
  const transport = fixtureTransport(
    [
      ...extra,
      fixture(instrumentBooksList, [chequeBook, lcnBook]),
      fixture(issuedSave, { id: savedId }),
      fixture(issuedDuplicateCandidates, candidates),
      fixture(mePermissions, PERMS),
      ...companyServer(), ...pf.entries, ...salesServer().entries, ...chatterServer().entries,
    ],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } },
      'POST /v1/instrument-print/issue-place': { status: 200, body: { city: 'Casablanca', arabicWordsConfirmed: false } },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/portefeuille'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}><RouterProvider router={router} /></ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), saves: () => transport.calls.filter((c) => c.name === issuedSave.name) };
}
async function dialogOf(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Préparer un chèque' }));
  await within(dialog.getByLabelText('Chéquier')).findByRole('option', { name: /0000001/ });
  return dialog;
}
const basics = (dialog: ReturnType<typeof within>) => {
  fireEvent.change(dialog.getByLabelText('Bénéficiaire'), { target: { value: 'Bois SARL' } });
  fireEvent.change(dialog.getByLabelText('Montant (DH)'), { target: { value: '2500' } });
  fireEvent.change(dialog.getByLabelText('Date d’émission'), { target: { value: '18/11/2026' } });
};

describe('cheque issue fields', () => {
  it('sends only the basics, and no field or option, when nothing new is filled in', async () => {
    const { user, saves } = open();
    const dialog = await dialogOf(user);
    basics(dialog);
    for (const name of ['Barré (deux traits)', 'Payable à vue']) expect(dialog.getByRole('checkbox', { name })).not.toBeChecked();
    expect(dialog.queryByLabelText('Tiré')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    const input = saves()[0]!.input as Record<string, unknown>;
    expect(input).toMatchObject({ payeeName: 'Bois SARL', amountCentimes: 250_000, issueDate: '2026-11-18', bookId: chequeBook.id });
    for (const key of ['cause', 'remarks', 'invoiceDate', 'paymentDelayDays', 'dueDate', 'duplicateOfLeafId', 'printOptions', 'drawerName', 'draweeName']) {
      expect(input, key).not.toHaveProperty(key);
    }
  });

  it('sends cause, remarks, invoice date, delay and the due date computed from them', async () => {
    const { user, saves } = open();
    const dialog = await dialogOf(user);
    basics(dialog);
    fireEvent.change(dialog.getByLabelText('Concerne'), { target: { value: '  Facture F-2026-14  ' } });
    fireEvent.change(dialog.getByLabelText('Remarques'), { target: { value: 'Remise en main propre' } });
    fireEvent.change(dialog.getByLabelText('Date de la facture'), { target: { value: '10/11/2026' } });
    fireEvent.change(dialog.getByLabelText('Délai de paiement (jours)'), { target: { value: '3o0' } });
    expect(dialog.getByLabelText('Délai de paiement (jours)')).toHaveValue('30');
    expect(dialog.getByLabelText('Échéance')).toHaveValue('10/12/2026');
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.input).toMatchObject({
      cause: 'Facture F-2026-14', remarks: 'Remise en main propre', invoiceDate: '2026-11-10', paymentDelayDays: 30, dueDate: '2026-12-10',
    });
  });

  it('lets a typed due date win over the computed one and blocks a due date before the issue date', async () => {
    const { user, saves } = open();
    const dialog = await dialogOf(user);
    basics(dialog);
    fireEvent.change(dialog.getByLabelText('Date de la facture'), { target: { value: '10/11/2026' } });
    fireEvent.change(dialog.getByLabelText('Délai de paiement (jours)'), { target: { value: '30' } });
    fireEvent.change(dialog.getByLabelText('Échéance'), { target: { value: '17/11/2026' } });
    expect(await dialog.findByRole('alert')).toHaveTextContent('L’échéance ne peut pas précéder la date d’émission.');
    expect(dialog.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Échéance'), { target: { value: '25/11/2026' } });
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Enregistrer' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.input).toMatchObject({ dueDate: '2026-11-25', paymentDelayDays: 30 });
  });

  it('offers the spoiled, lost and cancelled leaves as « Duplicata de » and sends the chosen leaf', async () => {
    const { user, saves } = open();
    const dialog = await dialogOf(user);
    basics(dialog);
    const pick = await dialog.findByLabelText('Duplicata de');
    expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Aucun (nouveau papier)', '0000002 · Formule annulée', expect.stringMatching(/^0000003 · Annulé · Bois SARL · 2\s?500/),
    ]);
    await user.selectOptions(pick, spoiledLeaf);
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.input).toMatchObject({ duplicateOfLeafId: spoiledLeaf });
  });

  it('hides « Duplicata de » when no leaf can be replaced', async () => {
    const { user } = open([fixture(issuedDuplicateCandidates, [])]);
    const dialog = await dialogOf(user);
    expect(dialog.queryByLabelText('Duplicata de')).toBeNull();
  });

  it('sends barré and payable à vue only when ticked', async () => {
    const { user, saves } = open();
    const dialog = await dialogOf(user);
    basics(dialog);
    await user.click(dialog.getByRole('checkbox', { name: 'Barré (deux traits)' }));
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.input).toMatchObject({ printOptions: { crossed: true } });
    expect((saves()[0]!.input as { printOptions: object }).printOptions).not.toHaveProperty('payableAtSight');
  });

  it('sends payable à vue next to barré', async () => {
    const { user, saves } = open();
    const dialog = await dialogOf(user);
    basics(dialog);
    await user.click(dialog.getByRole('checkbox', { name: 'Barré (deux traits)' }));
    await user.click(dialog.getByRole('checkbox', { name: 'Payable à vue' }));
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect((saves()[0]!.input as { printOptions: object }).printOptions).toEqual({ crossed: true, payableAtSight: true });
  });
});

describe('LCN in the same dialog', () => {
  async function lcnDialog(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await dialogOf(user);
    await user.selectOptions(dialog.getByLabelText('Type de papier'), 'lcn');
    await within(dialog.getByLabelText('Carnet de LCN')).findByRole('option', { name: /0100/ });
    return dialog;
  }
  it('lists only LCN books for an LCN, and only cheque books for a cheque', async () => {
    const { user } = open();
    const dialog = await dialogOf(user);
    expect(within(dialog.getByLabelText('Chéquier')).getAllByRole('option').map((o) => o.textContent)).toEqual(['CH · 0000001 · 0000005']);
    await user.selectOptions(dialog.getByLabelText('Type de papier'), 'lcn');
    expect(within(await dialog.findByLabelText('Carnet de LCN')).getAllByRole('option').map((o) => o.textContent)).toEqual(['LC · 0100 · 0105']);
    expect(dialog.queryByLabelText('Chéquier')).toBeNull();
    expect(dialog.queryByLabelText('Catégorie (hors fournisseur)')).toBeNull();
    for (const name of ['Barré (deux traits)', 'Payable à vue']) expect(dialog.queryByRole('checkbox', { name })).toBeNull();
  });

  it('needs the drawer and a due date, then sends drawer, drawee, due date and the ticked LCN options', async () => {
    const { user, saves } = open();
    const dialog = await lcnDialog(user);
    basics(dialog);
    const save = dialog.getByRole('button', { name: 'Enregistrer' });
    expect(save).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Tireur'), { target: { value: 'Tireur SARL' } });
    expect(save).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Échéance'), { target: { value: '18/12/2026' } });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.change(dialog.getByLabelText('Adresse du tireur'), { target: { value: '5 rue des Fleurs' } });
    fireEvent.change(dialog.getByLabelText('Tiré'), { target: { value: 'Tiré SA' } });
    fireEvent.change(dialog.getByLabelText('Adresse du tiré'), { target: { value: '12 rue du Port' } });
    fireEvent.change(dialog.getByLabelText('Agence du tiré'), { target: { value: 'Agence Maarif' } });
    await user.click(dialog.getByRole('checkbox', { name: 'Bon pour aval' }));
    await user.click(dialog.getByRole('checkbox', { name: 'Date d’acceptation' }));
    // The acceptance date starts on the issue date and can be changed.
    const acceptance = dialog.getAllByRole('textbox').find((el) => (el as HTMLInputElement).value === '18/11/2026' && el.id.endsWith('-accept'))!;
    fireEvent.change(acceptance, { target: { value: '20/11/2026' } });
    await user.click(save);
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.input).toMatchObject({
      bookId: lcnBook.id, drawerName: 'Tireur SARL', drawerAddress: '5 rue des Fleurs', draweeName: 'Tiré SA', draweeAddress: '12 rue du Port',
      draweeBranch: 'Agence Maarif', dueDate: '2026-12-18', printOptions: { bonPourAval: true, acceptanceDate: '2026-11-20' },
    });
    expect(saves()[0]!.input).not.toHaveProperty('nonSupplierCategory');
  });

  it('keeps LCN options off by default and blocks an acceptance date outside issue date and due date', async () => {
    const { user, saves } = open();
    const dialog = await lcnDialog(user);
    basics(dialog);
    fireEvent.change(dialog.getByLabelText('Tireur'), { target: { value: 'Tireur SARL' } });
    fireEvent.change(dialog.getByLabelText('Échéance'), { target: { value: '18/12/2026' } });
    expect(dialog.getByRole('checkbox', { name: 'Bon pour aval' })).not.toBeChecked();
    expect(dialog.getByRole('checkbox', { name: 'Date d’acceptation' })).not.toBeChecked();
    await user.click(dialog.getByRole('checkbox', { name: 'Date d’acceptation' }));
    const accept = () => dialog.getAllByRole('textbox').find((el) => el.id.endsWith('-accept'))!;
    fireEvent.change(accept(), { target: { value: '19/12/2026' } });
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Enregistrer' })).toBeDisabled());
    fireEvent.change(accept(), { target: { value: '17/11/2026' } });
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Enregistrer' })).toBeDisabled());
    // Unticking drops the option altogether.
    await user.click(dialog.getByRole('checkbox', { name: 'Date d’acceptation' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Enregistrer' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.input).not.toHaveProperty('printOptions');
  });
});

describe('Arabic strings', () => {
  it('shows every new label in Arabic with Western digits', async () => {
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    const { user } = open();
    await dialogOf(user);
    try {
      await i18n.changeLanguage('ar');
      const dialog = within(await screen.findByRole('dialog'));
      for (const text of ['نوع الورقة', 'بخصوص', 'ملاحظات', 'تاريخ الفاتورة', 'أجل الأداء (بالأيام)', 'تاريخ الاستحقاق', 'نسخة بدل عن', 'الحقول المطبوعة',
        'شيك مسطّر (خطّان)', 'واجب الأداء عند الاطلاع']) {
        expect(await dialog.findByText(text), text).toBeVisible();
      }
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
  it('has the same new keys, filled, in French and Arabic', async () => {
    const fr = (await import('../../../i18n/fr/compta.json')).default.issuedCheque as Record<string, string>;
    const ar = (await import('../../../i18n/ar/compta.json')).default.issuedCheque as Record<string, string>;
    const added = ['kind', 'lcnBook', 'cause', 'remarks', 'invoiceDate', 'paymentDelay', 'dueDate', 'dueBeforeIssue', 'drawerName', 'drawerAddress',
      'draweeName', 'draweeAddress', 'draweeBranch', 'duplicateOf', 'duplicateNone', 'printOptions', 'optCrossed', 'optAtSight', 'optAcceptance', 'optAval'];
    for (const key of added) {
      expect(fr[key], 'fr ' + key).toBeTruthy(); expect(ar[key], 'ar ' + key).toBeTruthy();
      expect(`${fr[key]}${ar[key]}`, key).not.toMatch(/[٠-٩]/);
    }
  });
});
