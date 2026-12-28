// 2026-12-22 (first invoice number, HIGH): a company coming from other software imported FA-2026-0450, and its first
// invoice here took FA-2026-0001 without a word; no screen offered company.set_invoice_start_number. Fails on main:
// - Comptabilité › Paramètres shows the next number and lets the owner choose the first one, also once invoicing is live;
// - the import of the unpaid customer invoices ends with that question;
// - the confirmation sheet warns when an imported invoice already reaches the number, and leads to the choice.
// The rule stays the server's: owner, PIN, never after the first numbered invoice (said on screen).
import { companyInvoiceNumbering, companySetInvoiceStartNumber, IMPORT_TARGET_METAS, invoicesPost, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { i18n, setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../shell/context';
import { FormView } from '../../views/form/FormView';
import { DEMO_JOB, importServer } from '../../views/import/fixtures';
import { ListView } from '../../views/list/ListView';
import { SettingsPage } from '../../views/settings/SettingsPage';
import { chatterServer } from '../chatter-fixtures';
import { formatNumberPreview } from '../comptabilite/configuration';
import { taxesServer } from '../comptabilite/fixtures';
import { companyServer, planFixtures } from '../fixtures';
import { startNumberServer, type StartNumberInit } from '../invoice-start.fixtures';
import { numberIn, parseFirstNumber, printedNumber } from '../invoice-start.logic';
import { ordersServer, ordersState } from '../ventes/commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../ventes/factures.fixtures';
import { salesServer } from '../ventes/fixtures';

const FORMAT = '{kind_prefix}-{year}-{number:0000}';
const FA450 = { ref: 'FA-2026-0450', number: 450 };

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};
const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view', 'partners.view', 'company.edit', 'data.import'];

interface Options extends StartNumberInit {
  isOwner?: boolean;
  permissions?: string[];
  live?: boolean;
  /** Answers put before the others (e.g. one refusal). */
  first?: FixtureEntry[];
  /** The new read is not answered (an older API), or by `first` alone. */
  noRead?: boolean;
}

function renderAt(path: string, opts: Options = {}) {
  const orders = ordersState();
  const series = startNumberServer(opts);
  const job = importServer({ meta: IMPORT_TARGET_METAS.customer_open_items!, rows: 3, errorLines: [], start: { status: 'done', nextRow: 3 } });
  const answered = new Set(series.entries.map((e) => e.op.name));
  const others = [
    ...companyServer({ isOwner: opts.isOwner ?? true, invoicingLive: opts.live ?? true }),
    ...ordersServer(undefined, orders),
    ...invoicingServer(orders, { live: opts.live ?? true }).entries,
    ...taxesServer().entries,
    ...salesServer().entries,
    ...chatterServer().entries,
    ...job.entries,
    ...planFixtures(),
  ].filter((e) => !answered.has(e.op.name));
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? ALL), ...series.entries.filter((e) => !(opts.noRead && e.op === companyInvoiceNumbering)), ...others],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
      'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
      ...job.routes,
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input);
  return { user: userEvent.setup(), calls, series };
}

const SETTINGS = '/a/comptabilite/parametres';
const IMPORT_END = `/a/comptabilite/factures?import=${DEMO_JOB}`;
const DRAFT = `/a/ventes/factures/${FORM_INVOICES.draft}`;
const FIXED = 'Une facture a déjà son numéro officiel : le premier numéro ne change plus.';
const setter = companySetInvoiceStartNumber.name;

type User = ReturnType<typeof userEvent.setup>;
/** The first screen of a file loads its code: slow on a busy machine. */
const OPENS = { timeout: 15_000 };
const settingsBlock = () => screen.findByTestId('start-number', {}, OPENS);
const importNote = () => screen.findByTestId('start-number-after-import', {}, OPENS);
/** Opens the dialog from `where` and types the number. */
async function typeNumber(user: User, where: HTMLElement, number: string) {
  await user.click(within(where).getByRole('button', { name: /^(Choisir|Changer) le premier numéro$/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Premier numéro de facture' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Premier numéro dans Mosaid' }), number);
  return dialog;
}
/** The same, then saves. */
async function choose(user: User, where: HTMLElement, number: string) {
  const dialog = await typeNumber(user, where, number);
  await user.click(within(dialog).getByRole('button', { name: 'Enregistrer ce numéro' }));
  return dialog;
}
async function openSheet(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Confirmer' }, OPENS));
  return screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
}

describe('the printed number and the number inside it', () => {
  it('prints with the company format: zeros in front, never cut', () => {
    expect(printedNumber(FORMAT, 2026, 451)).toBe('FA-2026-0451');
    expect(printedNumber(FORMAT, 2026, 123456)).toBe('FA-2026-123456');
    expect(printedNumber('{number}/{year} {kind_prefix}', 2027, 7)).toBe('7/2027 FA');
    // the example of the number format box is the same as before
    expect(formatNumberPreview('{kind_prefix}/{year}/{number:00000}')).toBe('FA/2026/00001');
  });

  it('reads the number back with the same format', () => {
    expect(numberIn(FORMAT, 2026, 'FA-2026-0451')).toBe(451);
    expect(numberIn('{kind_prefix}{year}{number:0000}', 2026, 'FA20260451')).toBe(451);
    expect(numberIn('F.{kind_prefix}/{number}/{year}', 2026, 'F.FA/9/2026')).toBe(9);
    expect(numberIn(FORMAT, 2026, 'FA-2025-0451')).toBeNull();
    expect(numberIn(FORMAT, 2026, 'AV-2026-0451')).toBeNull();
  });

  it('takes a whole number from 1 to 999999999, Western or Arabic digits, and nothing else', () => {
    expect(parseFirstNumber(' 451 ')).toBe(451);
    expect(parseFirstNumber('1 200')).toBe(1200);
    expect(parseFirstNumber('٤٥١')).toBe(451);
    for (const bad of ['', '0', '-4', '4,5', 'FA-2026-0451', '1000000000']) expect(parseFirstNumber(bad), bad).toBeNull();
  });
});

describe('Comptabilité › Paramètres', () => {
  it('the owner chooses the first number next to the format, even once invoicing is live; the next number is read again', async () => {
    const { user, calls } = renderAt(SETTINGS, { highest: FA450 });
    const block = await settingsBlock();
    // in the box of the number format, which is locked by now
    const box = block.closest<HTMLElement>('.o-settings__box')!;
    expect(within(box).getByText('Format du numéro de facture')).toBeInTheDocument();
    expect(within(box).getByText(/Le format ne peut plus être modifié/)).toBeInTheDocument();
    expect(block).toHaveTextContent('Prochaine facture de 2026 : FA-2026-0001');
    expect(within(block).getByRole('note')).toHaveTextContent('Vous avez importé la facture FA-2026-0450.');
    expect(block).toHaveTextContent("C'est possible jusqu'à votre première facture confirmée, pas après.");

    await user.click(within(block).getByRole('button', { name: 'Choisir le premier numéro' }));
    const dialog = await screen.findByRole('dialog', { name: 'Premier numéro de facture' });
    expect(dialog).toHaveTextContent('Tapez le numéro qui suit la toute dernière facture de votre ancien logiciel, même si elle est déjà payée.');
    expect(dialog).toHaveTextContent('Plus haut numéro importéFA-2026-0450');
    expect(dialog).toHaveTextContent("Numéro prévu aujourd'huiFA-2026-0001");
    expect(dialog).toHaveTextContent('Exemple : après FA-2026-0450, tapez 451.');
    // never pre-filled: a paid invoice after 0450 is not in the import
    const field = within(dialog).getByRole('textbox', { name: 'Premier numéro dans Mosaid' });
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    await user.type(field, '463');
    expect(within(dialog).getByRole('status')).toHaveTextContent('Votre prochaine facture : FA-2026-0463');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(setter)).toEqual([{ year: 2026, nextNumber: 463 }]);
    expect(await screen.findByText('Votre prochaine facture aura le numéro FA-2026-0463.')).toBeInTheDocument();
    expect(screen.getByTestId('start-number')).toHaveTextContent('Prochaine facture de 2026 : FA-2026-0463');
    expect(within(screen.getByTestId('start-number')).queryByRole('note')).toBeNull();
    // the example of the locked format follows: "0001" would contradict the choice
    expect(box).toHaveTextContent('FA-2026-0463');
    expect(box).not.toHaveTextContent('FA-2026-0001');
    // still changeable until the first confirmed invoice
    expect(screen.getByRole('button', { name: 'Changer le premier numéro' })).toBeEnabled();
  });

  it('a number the imported invoices already reach is said before it is saved; the safe answer comes first', async () => {
    const { user, calls } = renderAt(SETTINGS, { highest: FA450 });
    const dialog = await choose(user, await settingsBlock(), '450');
    const field = within(dialog).getByRole('textbox');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('La facture FA-2026-0450 existe déjà dans vos factures importées. Commencez à 451 ou plus');
    // it takes the place of "Enregistrer ce numéro": a double click there never keeps the number
    const fix = within(dialog).getByRole('button', { name: 'Corriger le numéro' });
    expect(fix).toHaveClass('o-btn--primary');
    expect(fix.compareDocumentPosition(within(dialog).getByRole('button', { name: 'Enregistrer quand même' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // nor does Enter in the field
    field.focus();
    await user.keyboard('{Enter}');
    expect(calls(setter)).toHaveLength(0);
    await user.click(fix);
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(field).toHaveFocus();
    // the number typed is selected: typing replaces it
    await user.keyboard('451{Enter}');
    await waitFor(() => expect(calls(setter)).toEqual([{ year: 2026, nextNumber: 451 }]));
  });

  it('the owner may still keep a lower number, as the server allows', async () => {
    const { user, calls } = renderAt(SETTINGS, { highest: FA450 });
    const dialog = await choose(user, await settingsBlock(), '12');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer quand même' }));
    await waitFor(() => expect(calls(setter)).toEqual([{ year: 2026, nextNumber: 12 }]));
    // the page goes on saying that numbers will be used twice
    await waitFor(() => expect(screen.getByTestId('start-number')).toHaveTextContent('Prochaine facture de 2026 : FA-2026-0012'));
    expect(within(screen.getByTestId('start-number')).getByRole('note')).toHaveTextContent('Vous avez importé la facture FA-2026-0450.');
  });

  it('nothing typed or not a number: said under the field, nothing sent', async () => {
    const { user, calls } = renderAt(SETTINGS);
    const dialog = await choose(user, await settingsBlock(), 'FA-451');
    const field = within(dialog).getByRole('textbox');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Tapez seulement des chiffres, par exemple 451.');
    expect(calls(setter)).toHaveLength(0);
  });

  it('once an invoice has its number: said plainly, no button', async () => {
    renderAt(SETTINGS, { started: true, next: 12, highest: FA450 });
    const block = await settingsBlock();
    expect(block).toHaveTextContent('Prochaine facture de 2026 : FA-2026-0012');
    expect(block).toHaveTextContent(FIXED);
    expect(within(block).queryByRole('button')).toBeNull();
    expect(within(block).queryByRole('note')).toBeNull();
  });

  it('not the owner: sees the number, cannot choose it', async () => {
    renderAt(SETTINGS, { isOwner: false, highest: FA450 });
    const block = await settingsBlock();
    expect(block).toHaveTextContent('Seul le propriétaire peut choisir ce numéro.');
    expect(within(block).queryByRole('button')).toBeNull();
  });

  it('an invoice confirmed while the number is typed: the server refuses, the dialog stays and says the number is fixed', async () => {
    const { user, calls, series } = renderAt(SETTINGS);
    const dialog = await typeNumber(user, await settingsBlock(), '451');
    series.state.started = true;
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer ce numéro' }));
    await waitFor(() => expect(within(dialog).queryByRole('textbox')).toBeNull());
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent(FIXED);
    expect(within(dialog).queryByRole('button', { name: 'Enregistrer ce numéro' })).toBeNull();
    expect(calls(setter)).toHaveLength(1);
    // the page behind says the same
    expect(screen.getByTestId('start-number')).toHaveTextContent(FIXED);
  });

  it('an invoice confirmed since the page was read: opening the dialog says so, it never vanishes without a word', async () => {
    const { user, series } = renderAt(SETTINGS);
    const block = await settingsBlock();
    series.state.started = true;
    await user.click(within(block).getByRole('button', { name: 'Choisir le premier numéro' }));
    await waitFor(() => expect(within(block).queryByRole('button')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Premier numéro de facture' })).toHaveTextContent(FIXED);
  });

  it('the PIN is asked; without it nothing changes, with it the number is saved', async () => {
    const needsPin = failure(companySetInvoiceStartNumber, 401, 'pin_required');
    const series = startNumberServer();
    const { user, calls } = renderAt(SETTINGS, { first: [needsPin, needsPin, series.entries.find((e) => e.op === companySetInvoiceStartNumber)!] });
    const dialog = await choose(user, await settingsBlock(), '451');
    const pin = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await user.click(within(pin).getByRole('button', { name: 'Annuler' }));
    expect(await within(dialog).findByText("Code PIN non saisi : rien n'a changé. Recommencez et saisissez-le.")).toBeInTheDocument();
    expect(screen.getByTestId('start-number')).toHaveTextContent('FA-2026-0001');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer ce numéro' }));
    const again = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await user.type(within(again).getByLabelText(/^Code PIN/), '482913');
    await user.click(within(again).getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Votre prochaine facture aura le numéro FA-2026-0451.')).toBeInTheDocument();
    expect(calls(setter)).toEqual(Array(3).fill({ year: 2026, nextNumber: 451 }));
  });

  it('a lost connection on save keeps what was typed', async () => {
    const { user } = renderAt(SETTINGS, { first: [failure(companySetInvoiceStartNumber, 503, 'internal')] });
    const dialog = await choose(user, await settingsBlock(), '451');
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox')).toHaveValue('451');
    expect(within(dialog).getByRole('button', { name: 'Enregistrer ce numéro' })).toBeEnabled();
  });

  it('the read fails: said, with a way to ask again; the rest of the page works', async () => {
    let down = true;
    const read = startNumberServer().entries.find((e) => e.op === companyInvoiceNumbering)!;
    const { user, calls } = renderAt(SETTINGS, { noRead: true, first: [{ op: companyInvoiceNumbering, answer: (i) => (down ? { status: 400, body: { code: 'internal' } } : read.answer(i)) }] });
    const alert = (await screen.findByText("Le numéro de la prochaine facture n'a pas pu être lu.", {}, OPENS)).closest<HTMLElement>('[role="alert"]')!;
    expect(screen.getByText('Format du numéro de facture')).toBeInTheDocument();
    // asked once: a read that keeps failing never loops
    expect(calls(companyInvoiceNumbering.name)).toHaveLength(1);
    down = false;
    await user.click(within(alert).getByRole('button', { name: 'Réessayer' }));
    expect(await settingsBlock()).toHaveTextContent('Prochaine facture de 2026 : FA-2026-0001');
    expect(calls(companyInvoiceNumbering.name)).toHaveLength(2);
  });

  it('an API without the new read: the page is as before', async () => {
    const { calls } = renderAt(SETTINGS, { noRead: true });
    expect(await screen.findByText('Format du numéro de facture', {}, OPENS)).toBeInTheDocument();
    await waitFor(() => expect(calls(companyInvoiceNumbering.name)).toHaveLength(1));
    expect(screen.queryByTestId('start-number')).toBeNull();
    // not even an empty line under the format (screenshot baseline g2-compta-parametres)
    expect(screen.getByText('Format du numéro de facture').closest('.o-settings__box')!.querySelector('.o-settings__extra')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the end of the unpaid customer invoices import', () => {
  it('says that the next invoice would reuse a number, and the owner chooses from there', async () => {
    const { user, calls } = renderAt(IMPORT_END, { highest: FA450 });
    const note = await importNote();
    expect(note).toHaveTextContent('Le plus haut numéro importé est FA-2026-0450, mais votre prochaine facture aurait le numéro FA-2026-0001.');
    await choose(user, note, '451');
    await waitFor(() => expect(calls(setter)).toEqual([{ year: 2026, nextNumber: 451 }]));
    await waitFor(() => expect(screen.getByTestId('start-number-after-import')).toHaveTextContent('Votre prochaine facture aura le numéro FA-2026-0451. Vérifiez'));
  });

  it('asks even when no imported number is higher (the last invoices may all be paid)', async () => {
    renderAt(IMPORT_END);
    const note = await importNote();
    expect(note).toHaveTextContent('Votre prochaine facture aura le numéro FA-2026-0001. Vérifiez qu\'il suit la toute dernière facture de votre ancien logiciel, même déjà payée.');
    expect(within(note).getByRole('button', { name: 'Choisir le premier numéro' })).toBeEnabled();
  });

  it('someone else than the owner is told to ask the owner', async () => {
    renderAt(IMPORT_END, { isOwner: false, counter: false, highest: FA450 });
    const note = await importNote();
    expect(note).toHaveTextContent('Demandez au propriétaire de le faire dans Comptabilité › Paramètres');
    expect(within(note).queryByRole('button')).toBeNull();
  });

  it('the read fails: said under the finished import, asked once', async () => {
    const { calls } = renderAt(IMPORT_END, { noRead: true, first: [failure(companyInvoiceNumbering, 400, 'internal')] });
    expect(await screen.findByText("Le numéro de la prochaine facture n'a pas pu être lu.", {}, OPENS)).toBeInTheDocument();
    expect(screen.getByText(/Import terminé/)).toBeInTheDocument();
    expect(calls(companyInvoiceNumbering.name)).toHaveLength(1);
  });

  it('nothing once an invoice has its number', async () => {
    const { calls } = renderAt(IMPORT_END, { started: true, highest: FA450 });
    expect(await screen.findByText(/Import terminé/, {}, OPENS)).toBeInTheDocument();
    await waitFor(() => expect(calls(companyInvoiceNumbering.name)).toHaveLength(1));
    expect(screen.queryByTestId('start-number-after-import')).toBeNull();
  });
});

describe('the confirmation sheet of the first invoice', () => {
  it('warns that the number was already used; the owner chooses there, the sheet then shows the right number', async () => {
    const { user, calls } = renderAt(DRAFT, { highest: FA450 });
    const sheet = await openSheet(user);
    const alert = await within(sheet).findByRole('alert');
    expect(alert).toHaveTextContent('Ce numéro a sans doute déjà servi');
    expect(alert).toHaveTextContent('Vous avez importé la facture FA-2026-0450 de votre ancien logiciel.');
    expect(within(sheet).getByTestId('post-confirm')).toHaveTextContent('FA-2026-0001');
    // the safe answer has the focus: Enter opens the choice, it does not confirm
    expect(within(alert).getByRole('button', { name: 'Choisir le premier numéro' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Premier numéro de facture' })).toBeInTheDocument();
    expect(calls(invoicesPost.name)).toHaveLength(0);
    await user.keyboard('451{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Premier numéro de facture' })).toBeNull());
    expect(calls(setter)).toEqual([{ year: 2026, nextNumber: 451 }]);
    await waitFor(() => expect(within(sheet).getByTestId('post-confirm')).toHaveTextContent('FA-2026-0451'));
    expect(within(sheet).queryByRole('alert')).toBeNull();
    // the focus is back on the choice, where a typing mistake can still be corrected: a held Enter confirms nothing
    const change = within(sheet).getByRole('button', { name: 'Changer le premier numéro' });
    expect(change).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Premier numéro de facture' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(calls(invoicesPost.name)).toHaveLength(0);
    await user.click(within(sheet).getByRole('button', { name: 'Confirmer la facture' }));
    await waitFor(() => expect(calls(invoicesPost.name)).toHaveLength(1));
  });

  it('a seller is told to ask the owner first; confirming is not blocked', async () => {
    const { user } = renderAt(DRAFT, { highest: FA450, isOwner: false, counter: false });
    const sheet = await openSheet(user);
    const alert = await within(sheet).findByRole('alert');
    expect(alert).toHaveTextContent('Avant de confirmer, demandez au propriétaire de choisir le premier numéro');
    expect(within(alert).queryByRole('button')).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Confirmer la facture' })).toBeEnabled();
  });

  it('no warning once the first number is above the imported ones: one quiet line, the last moment to correct it', async () => {
    const { user } = renderAt(DRAFT, { highest: FA450, next: 451 });
    const sheet = await openSheet(user);
    expect(await within(sheet).findByText('FA-2026-0451')).toBeInTheDocument();
    const line = await within(sheet).findByTestId('start-number-first');
    expect(line).toHaveTextContent('une fois confirmée, il ne changera plus.');
    expect(within(line).getByRole('button', { name: 'Changer le premier numéro' })).toBeEnabled();
    expect(within(sheet).queryByRole('alert')).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Confirmer la facture' })).toHaveFocus();
  });

  it('a seller sees nothing more when the number is right', async () => {
    const { user, calls } = renderAt(DRAFT, { highest: FA450, next: 451, isOwner: false });
    const sheet = await openSheet(user);
    expect(await within(sheet).findByText('FA-2026-0451')).toBeInTheDocument();
    await waitFor(() => expect(calls(companyInvoiceNumbering.name)).toHaveLength(1));
    expect(within(sheet).queryByRole('alert')).toBeNull();
    expect(within(sheet).queryByTestId('start-number-first')).toBeNull();
  });

  it('nothing imported: the owner still sees one quiet line on number 1, and Enter still confirms', async () => {
    const { user, calls } = renderAt(DRAFT);
    const sheet = await openSheet(user);
    const line = await within(sheet).findByTestId('start-number-first');
    expect(line).toHaveTextContent("C'est votre première facture dans Mosaid. Si vous en avez déjà fait en 2026 avec un autre logiciel, son numéro doit suivre la dernière");
    expect(within(line).getByRole('button', { name: 'Choisir le premier numéro' })).toBeEnabled();
    expect(within(sheet).queryByRole('alert')).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Confirmer la facture' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls(invoicesPost.name)).toHaveLength(1));
  });

  it('the read fails: the sheet is as before, asked once, confirming still works', async () => {
    const { user, calls } = renderAt(DRAFT, { noRead: true, first: [failure(companyInvoiceNumbering, 400, 'internal')] });
    const sheet = await openSheet(user);
    expect(await within(sheet).findByText('FA-2026-0001')).toBeInTheDocument();
    await waitFor(() => expect(calls(companyInvoiceNumbering.name)).toHaveLength(1));
    expect(within(sheet).queryByRole('alert')).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Confirmer la facture' }));
    await waitFor(() => expect(calls(invoicesPost.name)).toHaveLength(1));
    expect(calls(companyInvoiceNumbering.name)).toHaveLength(1);
  });

  it('an invoice already has its number: the sheet is as before', async () => {
    const { user, calls } = renderAt(DRAFT, { started: true, next: 12, highest: FA450 });
    const sheet = await openSheet(user);
    expect(await within(sheet).findByText('FA-2026-0012')).toBeInTheDocument();
    await waitFor(() => expect(calls(companyInvoiceNumbering.name)).toHaveLength(1));
    expect(within(sheet).queryByRole('alert')).toBeNull();
    expect(within(sheet).queryByTestId('start-number-first')).toBeNull();
  });
});

describe('in Arabic', () => {
  afterEach(async () => {
    await setLanguage('fr', document, '');
  });

  it('the settings block and the dialog are Arabic, numbers left to right with Western digits', async () => {
    await setLanguage('ar', document, '');
    expect(i18n.dir()).toBe('rtl');
    const { user, calls } = renderAt(SETTINGS, { highest: FA450 });
    const block = await settingsBlock();
    expect(block).toHaveTextContent('الفاتورة القادمة لسنة 2026: FA-2026-0001');
    for (const n of within(block).getAllByText(/^FA-2026-\d{4}$/)) expect(n).toHaveAttribute('dir', 'ltr');
    await user.click(within(block).getByRole('button', { name: 'اختيار رقم أول فاتورة' }));
    const dialog = await screen.findByRole('dialog', { name: 'رقم أول فاتورة' });
    expect(dialog).toHaveTextContent('مثال: بعد FA-2026-0450 اكتب 451.');
    await user.type(within(dialog).getByRole('textbox', { name: 'أول رقم في Mosaid' }), '451');
    await user.click(within(dialog).getByRole('button', { name: 'حفظ هذا الرقم' }));
    await waitFor(() => expect(calls(setter)).toEqual([{ year: 2026, nextNumber: 451 }]));
    expect(await screen.findByText('ستحمل فاتورتك القادمة الرقم \u2066FA-2026-0451\u2069.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[\u0660-\u0669]/);
  });
});
