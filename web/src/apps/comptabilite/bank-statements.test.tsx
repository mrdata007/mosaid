import { bankDepositsGet, bankStatementRefusal, issuedLinkBankLine, issuedList, paymentsGet, paymentsList, bankConfirm, bankStatementLines, bankStatementProposals, bankStatementsList, bankMatches, bankStatementGrid, bankUndo, statementAccounts, mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, it, expect } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type RouteFixtures } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { i18n, setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../../shell/context';
import { companyServer } from '../fixtures';

it('opens a bank line and shows two proposals without submitting a confirmation', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.view']), ...companyServer(), fixture(statementAccounts, [{ id, label: 'Compte fictif' }]),
    fixture(bankStatementsList, [{ id, accountId: id, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '1000', status: 'balanced', checks: [] }]),
    fixture(bankStatementLines, [{ id, line: 1, date: '2026-11-02', label: 'Remise fictive', amount: '1000', balance: null, accountantReview: false, keywordFlag: false }]),
    fixture(bankMatches, [{matchId:second,kind:'payment',id:second,amount:'1',action:'link',manualOverride:true}]), fixture(bankStatementProposals, [id, second].map((key, i) => ({
      id: key, kind: 'payment' as const, amount: '1000',
      referenceHit: false, partnerHit: false, daysApart: 1, reference: 'FICTIF-' + i, action: 'link' as const
    }))),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Compte fictif/ }, { timeout: 10_000 }));
  await user.click(await screen.findByRole('button', { name: /Remise fictive/ }));
  expect(await screen.findByText(/FICTIF-0/)).toBeInTheDocument();
  expect(await screen.findByText(/rapprochement manuel/)).toBeInTheDocument();
  expect(await screen.findByText(/FICTIF-1/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Confirmer/ })).toBeNull();
  expect(transport.calls.some(c => c.name === 'bank_statements.confirm')).toBe(false);
});

it.each([
  ['fr', /remet le chèque ou l’effet à son statut d’avant/, 'La TVA de ce mois est déjà déclarée. Rien n’a été modifié. Voyez avec le comptable.', 'document_linked'],
  ['ar', /يعيد الشيك أو الكمبيالة إلى حالته السابقة/, 'تم التصريح بـ TVA لهذا الشهر. لم يتغير أي شيء. راجع المحاسب.', 'document_linked'],
  ['fr', /remet le chèque ou l’effet à son statut d’avant/, 'L’argent de ce chèque a été rendu au client : annulez d’abord le remboursement. Rien n’a été modifié.', 'refund_linked'],
  ['ar', /يعيد الشيك أو الكمبيالة إلى حالته السابقة/, 'رُدّ مال هذا الشيك للزبون: ألغِ ردّ المال أولاً. لم يتغير أي شيء.', 'refund_linked'],
] as const)('a cleared cheque can be undone from its bank line, its effect said before, a refusal in words (%s)', async (lang, effect, refused, code) => {
  await setLanguage(lang);
  try {
    const id = '11111111-1111-4111-8111-111111111111';
    const match = '22222222-2222-4222-8222-222222222222';
    const transport = fixtureTransport([
      fixture(mePermissions, ['bank.view', 'bank.reconcile', 'cash.manage']), ...companyServer(), fixture(statementAccounts, [{ id, label: 'Compte fictif' }]),
      fixture(bankStatementsList, [{ id, accountId: id, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '1000', status: 'reconciled', checks: [] }]),
      fixture(bankStatementLines, [{ id, line: 1, date: '2026-11-02', label: 'Remise fictive', amount: '1000', balance: null, accountantReview: false, keywordFlag: false }]),
      fixture(bankMatches, [{ matchId: match, kind: 'payment', id: match, amount: '1000', action: 'clear', manualOverride: false }]), fixture(bankStatementProposals, []),
      failure(bankUndo, 409, code),
    ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
    render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Compte fictif/ }, { timeout: 10_000 }));
    await user.click(await screen.findByRole('button', { name: /Remise fictive/ }));
    const undo = await screen.findByRole('button', { name: i18n.t('sage-task-3.undo', { ns: 'compta' }) });
    expect(undo).toHaveAccessibleDescription(effect);
    await user.click(undo);
    expect(await screen.findByText(refused)).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === bankUndo.name).map((c) => (c.input as { matchId: string }).matchId)).toEqual([match]);
  } finally {
    await setLanguage('fr');
  }
});

it.each(['file', 'manual'])('opens the statement form from the %s shortcut without making an entry', async entry => {
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.import', 'bank.view']), ...companyServer(), fixture(statementAccounts, []), fixture(bankStatementsList, []),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher?entry=' + entry] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  expect(await screen.findByRole('button', { name: 'Saisir un relevé' })).toHaveAttribute('aria-expanded', 'true');
  expect(document.querySelector(entry === 'file' ? '.o-bank-entry input[type=file]' : 'textarea[name=rows]')).toHaveFocus();
  expect(transport.calls.some(c => c.name === bankStatementGrid.name)).toBe(false);
});

// 2026-12-22: this page saves by itself (no shared record form or window) and never looks for a mistyped date: the page's
// own API client does (shell/ActionPage.tsx). Before, « Au » 31/11/2026 was saved as the date typed before it.
it('a mistyped date saves no statement, with the cursor in the box; corrected, that date is sent', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const transport = fixtureTransport([fixture(mePermissions, ['bank.import', 'bank.view']), ...companyServer(),
    fixture(statementAccounts, [{ id: accountId, label: 'Compte fictif' }]), fixture(bankStatementsList, []), fixture(bankStatementGrid, { id: accountId })], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher?entry=manual'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  const end = await screen.findByLabelText('Au');
  await user.type(document.querySelector('textarea[name=rows]')!, '03/11/2026;Essai fictif;-0,01;');
  await user.type(screen.getByLabelText('Du'), '01/11/2026');
  await user.type(end, '30/11/2026');
  await user.type(screen.getByLabelText('Solde initial'), '1,00');
  await user.type(screen.getByLabelText('Solde final'), '0,99');
  await user.clear(end);
  await user.type(end, '31/11/2026');
  await user.click(screen.getByRole('button', { name: 'Vérifier et enregistrer' }));
  await waitFor(() => expect(end).toHaveFocus());
  expect(end).toHaveValue('31/11/2026');
  expect(screen.getByText('Date invalide (jj/mm/aaaa)')).toBeInTheDocument();
  expect(transport.calls.some((c) => c.name === bankStatementGrid.name)).toBe(false);
  await user.clear(end);
  await user.type(end, '29/11/2026');
  await user.click(screen.getByRole('button', { name: 'Vérifier et enregistrer' }));
  await waitFor(() => expect(transport.calls.find((c) => c.name === bankStatementGrid.name)?.input).toMatchObject({ start: '2026-11-01', end: '2026-11-29' }));
});

it('previews a file and saves its edited facts and fingerprint only on confirmation', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const transport = fixtureTransport([fixture(mePermissions,['bank.import','bank.view']), ...companyServer(),
    fixture(statementAccounts,[{id:accountId,label:'Compte fictif'}]), fixture(bankStatementsList,[]), fixture(bankStatementGrid,{id:accountId})], {
    'GET /v1/web/session':{status:200,body:{state:'signed_in',displayName:'Essai'}},
    'POST /v1/bank/statements/preview':{status:200,body:{fileSha256:'a'.repeat(64),rows:[['2026-11-03','Essai; fictif','-1',null]]}}
  });
  const router = createMemoryRouter(appRoutes(), {initialEntries:['/a/comptabilite/rapprocher']});
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByText('Saisir un relevé'));
  await user.upload(screen.getByLabelText(/Fichier CSV ou Excel/), new File(['fictif'],'test.csv',{type:'text/csv'}));
  expect(await screen.findByDisplayValue(/Essai; fictif/)).toHaveValue('03/11/2026;"Essai; fictif";-0.01;');
  expect(transport.calls.some(c=>c.name==='bank_statements.grid')).toBe(false);
  // G2: the dates are typed jj/mm/aaaa (our DateInput; the browser's date box showed mm/dd/yyyy); sent ISO
  await user.type(screen.getByLabelText('Du'), '01/11/2026');
  await user.type(screen.getByLabelText('Au'), '30/11/2026');
  await user.type(screen.getByLabelText('Solde initial'), '1,00');
  await user.type(screen.getByLabelText('Solde final'), '0,99');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  expect(transport.calls.find(c=>c.name==='bank_statements.grid')?.input).toMatchObject({
    accountId, opening:'100', closing:'99', fileSha256:'a'.repeat(64), rows:[['2026-11-03','Essai; fictif','-1',null]]
  });
});

describe('a statement file the server refuses, or reads without some of its lines', () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const good = { fileSha256: 'a'.repeat(64), rows: [['2026-12-21', 'FRAIS', '-4500', '995500']] };
  afterEach(() => setLanguage('fr', document, ''));

  /** Opens the entry and gives a function that chooses a file; the server gives `answers` in turn. */
  async function open(answers: RouteFixtures[string], language: 'fr' | 'ar' = 'fr') {
    await setLanguage(language, document, '');
    const transport = fixtureTransport([fixture(mePermissions, ['bank.import', 'bank.view']), ...companyServer(),
      fixture(statementAccounts, [{ id: accountId, label: 'Compte fictif' }]), fixture(bankStatementsList, []), fixture(bankStatementGrid, { id: accountId })], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } }, 'POST /v1/bank/statements/preview': answers,
    });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher?entry=file'] });
    render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
    const file = await screen.findByLabelText(language === 'fr' ? /Fichier CSV ou Excel/ : /ملف CSV أو Excel/, {}, { timeout: 10_000 });
    return { transport, choose: (chosen = new File(['fictif'], 'releve.csv', { type: 'text/csv' })) => userEvent.upload(file, chosen) };
  }

  it.each([
    ['fr', ['Ce fichier n’a pas pu être lu', 'Ligne 8, colonne « Sens » : « X » ne convient pas', 'Ligne 9 : le montant manque', '… et 18 autres erreurs.',
      'Corrigez le fichier, puis choisissez-le à nouveau. Vous pouvez aussi saisir (ou coller) les lignes à la main ci-dessous.'], 'Saisir à la main', 'Une erreur est survenue'],
    ['ar', ['تعذّرت قراءة هذا الملف', 'السطر 8، العمود «\u2068Sens\u2069»: «\u2068X\u2069» غير مناسب', 'السطر 9: المبلغ ناقص', '… و18 خطأً آخر.', 'يمكنك أيضاً إدخال السطور (أو لصقها) يدوياً أدناه.'],
      'الإدخال يدوياً', 'حدث خطأ'],
  ] as const)('%s: names each line and column, and offers to type the lines', async (language, texts, byHand, generic) => {
    const issues = [{ kind: 'direction', line: 8, column: 'Sens', value: 'X' }, { kind: 'noAmount', line: 9, column: null, value: '' }];
    const { transport, choose } = await open({ status: 400, body: { code: 'invalid_input', issues, count: 20 } }, language);
    await choose();
    const alert = await screen.findByRole('alert');
    for (const text of texts) expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent(generic);
    await userEvent.click(screen.getByRole('button', { name: byHand }));
    expect(document.querySelector('textarea[name=rows]')).toHaveValue('');
    expect(transport.calls.some(c => c.name === bankStatementGrid.name)).toBe(false);
  });

  it.each([
    ['fr', ['Page 2 : « 0123AB 05 12 FRAIS | 45,00 » n’a pas pu être lu.', 'Vous pouvez aussi saisir (ou coller) les lignes à la main ci-dessous.'], 'Corrigez le fichier'],
    ['ar', ['الصفحة 2: تعذّرت قراءة «\u20680123AB 05 12 FRAIS | 45,00\u2069».', 'يمكنك أيضاً إدخال السطور (أو لصقها) يدوياً أدناه.'], 'صحّح الملف'],
  ] as const)('%s: takes a PDF; a refused one names the page, and nobody is asked to correct the bank\'s PDF', async (language, texts, correctIt) => {
    const issues = [{ kind: 'pdfLine', line: 2, column: null, value: '0123AB 05 12 FRAIS | 45,00' }];
    const { choose } = await open([{ status: 200, body: good }, { status: 400, body: { code: 'invalid_input', issues, count: 1 } }], language);
    const pdf = new File(['fictif'], 'releve.pdf', { type: 'application/pdf' });
    await choose(pdf);
    const box = document.querySelector('textarea[name=rows]');
    await waitFor(() => expect(box).toHaveValue('21/12/2026;"FRAIS";-45.00;9955.00'));
    expect(box).toHaveAttribute('dir', 'ltr'); // date, label, amount, balance: in that order in Arabic too
    await choose(pdf);
    const alert = await screen.findByRole('alert');
    for (const text of texts) expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent(correctIt);
  });

  it.each([['fr', 'Ce fichier n’est pas un CSV, un Excel (.xlsx) ou un PDF lisible.', 'à la main'], ['ar', 'هذا الملف ليس CSV ولا Excel (.xlsx) ولا PDF مقروءاً.', 'يدوياً']] as const)(
    '%s: a file that is not a CSV, an Excel or a PDF is said in words', async (language, words, byHand) => {
      const { choose } = await open({ status: 400, body: { code: 'unsupported_type' } }, language);
      await choose();
      expect(await screen.findByRole('alert')).toHaveTextContent(words);
      expect(screen.getByText(i18n.t('compta:sage-task-3.fileByHand'))).toHaveTextContent(byHand);
    });

  it('a server that fails keeps the usual words, and says nothing of the file', async () => {
    const { choose } = await open({ status: 500, body: { code: 'internal', requestId: 'abc' } });
    await choose();
    expect(await screen.findByRole('alert')).toHaveTextContent('Le serveur a rencontré un problème');
    expect(screen.queryByText(/coller\) les lignes/)).toBeNull();
  });

  it('says which lines were left out, and only then; another file starts again', async () => {
    const skipped = [{ line: 7, kind: 'balance', text: 'SOLDE PRECEDENT' }, { line: 11, kind: 'zero', text: 'COMMISSION' }, { line: 12, kind: 'text', text: 'Page 1/2' }];
    const refusal = { status: 400, body: { code: 'invalid_input', issues: [{ kind: 'empty', line: null, column: null, value: '' }], count: 1 } };
    const { choose } = await open([{ status: 200, body: { ...good, skipped } }, refusal, { status: 200, body: good }]);
    await choose();
    const box = (await screen.findByText('3 lignes du fichier ne sont pas des opérations : elles ne sont pas reprises.')).closest('[role=status]')!;
    expect(within(box as HTMLElement).getAllByRole('listitem').map(li => li.textContent)).toEqual([
      'Ligne 7 : « SOLDE PRECEDENT » (solde ou total)', 'Ligne 11 : « COMMISSION » (montant de 0)', 'Ligne 12 : « Page 1/2 » (sans montant)',
    ]);
    expect(box).toHaveTextContent('Une opération s’y trouve ? Ajoutez-la dans les lignes ci-dessous.');
    expect(document.querySelector('textarea[name=rows]')).toHaveValue('21/12/2026;"FRAIS";-45.00;9955.00');
    await choose();
    expect(await screen.findByRole('alert')).toHaveTextContent('Le fichier ne contient aucune opération.');
    expect(screen.queryByText(/ne sont pas reprises/)).toBeNull();
    await choose();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(document.querySelector('.o-bank-entry__issues')).toBeNull();
  });

  it.each([
    ['fr', ['Non lu dans ce fichier :', 'Feuille « Janvier »', 'Colonne masquée « Référence »', 'Une opération s’y trouve ?']],
    ['ar', ['لم يُقرأ من هذا الملف:', 'الورقة «\u2068Janvier\u2069»', 'العمود المخفي «\u2068Référence\u2069»', 'هل بينها عملية؟']],
  ] as const)('%s: says which sheets and hidden columns were not read, also when no line was left out', async (language, texts) => {
    const unread = [{ kind: 'sheet', name: 'Janvier' }, { kind: 'hiddenColumn', name: 'Référence' }];
    const { choose } = await open({ status: 200, body: { ...good, unread } }, language);
    await choose();
    const box = (await screen.findByText(texts[0])).closest('[role=status]')!;
    for (const text of texts) expect(box).toHaveTextContent(text);
    expect(box.querySelectorAll('ul')).toHaveLength(1); // nothing said of lines
    expect(document.querySelector('textarea[name=rows]')).toHaveValue('21/12/2026;"FRAIS";-45.00;9955.00');
  });

  it('a refused file leaves no line and no fingerprint of the file before it; lines typed by hand stay', async () => {
    const ok = { status: 200, body: good };
    const refused = { status: 400, body: { code: 'invalid_input', issues: [{ kind: 'empty', line: null, column: null, value: '' }], count: 1 } };
    const { transport, choose } = await open([ok, refused, ok, refused]);
    const box = () => document.querySelector<HTMLTextAreaElement>('textarea[name=rows]');
    const read = '21/12/2026;"FRAIS";-45.00;9955.00';
    const typed = read + '\n22/12/2026;"VERSEMENT";100.00;10055.00';
    await choose();
    await waitFor(() => expect(box()).toHaveValue(read));
    await choose();
    await screen.findByRole('alert');
    expect(box()).toHaveValue('');
    await choose();
    await waitFor(() => expect(box()).toHaveValue(read));
    fireEvent.change(box()!, { target: { value: typed } });
    await choose();
    await screen.findByRole('alert');
    expect(box()).toHaveValue(typed);
    for (const [label, value] of [['Du', '01/12/2026'], ['Au', '31/12/2026'], ['Solde initial', '10000,00'], ['Solde final', '10055,00']] as const) await userEvent.type(screen.getByLabelText(label), value);
    await userEvent.click(screen.getByRole('button', { name: 'Vérifier et enregistrer' }));
    const saved = transport.calls.find(c => c.name === bankStatementGrid.name)?.input as { rows: unknown[]; fileSha256?: string };
    expect(saved.rows).toHaveLength(2);
    expect(saved.fileSha256).toBeUndefined(); // else the file before could never be imported again
  });

  it('in Arabic: one line left out, its French words in their own order', async () => {
    const { choose } = await open({ status: 200, body: { ...good, skipped: [{ line: 7, kind: 'balance', text: 'SOLDE AU 30/11/2026' }] } }, 'ar');
    await choose();
    expect(await screen.findByText('سطر واحد في الملف ليس عملية، فلم يُؤخذ.')).toBeInTheDocument();
    expect(screen.getByText('السطر 7: «\u2068SOLDE AU 30/11/2026\u2069» (رصيد أو مجموع)')).toBeInTheDocument();
  });

  it('every reason has its sentence in both languages, with its line and column', () => {
    const issue = bankStatementRefusal.shape.issues.element.shape;
    for (const lng of ['fr', 'ar'] as const) {
      const say = i18n.getFixedT(lng, 'compta', 'sage-task-3');
      for (const kind of issue.kind.options) {
        const text = say(`fileIssue.${kind}`, { line: 41, column: 'COLONNE', value: 'VALEUR' });
        expect(text, `${lng} ${kind}`).not.toMatch(/fileIssue|\{\{/);
        const wholeFile = ['headings', 'empty', 'sheet'].includes(kind) || (kind.startsWith('pdf') && kind !== 'pdfLine');
        if (!wholeFile) expect(text, `${lng} ${kind}`).toContain('41');
      }
      for (const count of [1, 2, 3, 11, 100]) {
        for (const key of ['skipped', 'moreSkipped', 'moreIssues'] as const) {
          if (lng === 'ar') expect(say(key, { count }), `${key} ${count}`).not.toMatch(/[a-zé]/); // no French form in its place
        }
      }
    }
  });
});

it.each(['bounce','deposit'] as const)('shows the %s effects and waits for a second click before writing', async kind => {
  const id = '11111111-1111-4111-8111-111111111111';
  const ref = 'CHQ-FICTIF';
  const deposit = kind === 'deposit';
  const detail = deposit ? fixture(bankDepositsGet, {
    id, status:'done', displayNumber:'REM-1', bankName:null, bankAccount:null, depositedOn:'2026-11-02',
    totalCentimes:1000, note:null, createdAtLocal:'2026-11-02', doneAtLocal:'2026-11-02', cancelledAtLocal:null,
    lines:[{paymentId:id,method:'cheque',instrumentNumber:ref,bankName:null,drawerName:null,dueDate:null,paidOn:'2026-11-01',
      amountCentimes:1000,status:'deposited',customerId:id,customerName:'Fictif'}]
  }) : fixture(paymentsGet, {id, number:1, year:2026, method:'cheque',status:'cleared',amountCentimes:1000,allocatedCentimes:1000,
    paidOn:'2026-11-01',dueDate:null,partnerId:id,partnerName:'Fictif',instrumentNumber:ref,direction:'in',bankName:null,
    drawerName:null,note:null,createdAt:'2026-11-01T00:00:00Z',
    allocations:[{documentId:id,displayNumber:'FACT-FICTIVE',amountCentimes:1000,released:false}]});
  const amount = deposit ? '1000' : '-1000';
  const transport=fixtureTransport([
    fixture(mePermissions,['bank.view','bank.reconcile','cash.manage']),...companyServer(),fixture(statementAccounts,[{id,label:'Banque fictive'}]),
    fixture(bankStatementsList,[{id,accountId:id,start:'2026-11-01',end:'2026-11-30',opening:'0',closing:amount,status:'balanced',checks:[]}]),
    fixture(bankStatementLines,[{id,line:1,date:'2026-11-02',label:'Ligne fictive',amount,balance:null,accountantReview:false,keywordFlag:false}]),
    fixture(bankStatementProposals,[{id,kind:deposit?'deposit':'payment',action:deposit?'clear':'bounce',reference:'REF',amount:'1000',referenceHit:true,partnerHit:false,daysApart:0}]),
    fixture(bankMatches,[]),detail,fixture(bankConfirm,{id})
  ],{'GET /v1/web/session':{status:200,body:{state:'signed_in',displayName:'Fictif'}}});
  const router=createMemoryRouter(appRoutes(),{initialEntries:['/a/comptabilite/rapprocher']});
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  const user=userEvent.setup();
  await user.click(await screen.findByRole('button',{name:/Banque fictive/}));
  await user.click(await screen.findByRole('button',{name:/Ligne fictive/}));
  await user.click(await screen.findByRole('button',{name:'Confirmer le rapprochement · 10,00\u00a0DH'}));
  const dialog=within(await screen.findByRole('dialog'));
  expect(await dialog.findByText(/CHQ-FICTIF/)).toBeInTheDocument();
  expect(await dialog.findByText(deposit?/Aucune facture/:/FACT-FICTIVE/)).toBeInTheDocument();
  expect(transport.calls.filter(c=>c.name==='bank_statements.confirm')).toHaveLength(0);
  await user.click(dialog.getByRole('button',{name:'Confirmer le rapprochement · 10,00\u00a0DH'}));
  expect(transport.calls.filter(c=>c.name==='bank_statements.confirm')).toHaveLength(1);
});

it('BTP-005 / EPI-011: names each wrong line, sends nothing; then +200.00 typed with spaces around ; is saved as 20000', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const transport = fixtureTransport([fixture(mePermissions,['bank.import','bank.view']), ...companyServer(),
    fixture(statementAccounts,[{id:accountId,label:'Compte fictif'}]), fixture(bankStatementsList,[]), fixture(bankStatementGrid,{id:accountId})], {
    'GET /v1/web/session':{status:200,body:{state:'signed_in',displayName:'Essai'}},
  });
  const router = createMemoryRouter(appRoutes(), {initialEntries:['/a/comptabilite/rapprocher']});
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  // G2: a labelled button (it was a bare disclosure arrow) that says whether the entry is open
  const toggle = await screen.findByRole('button', { name: 'Saisir un relevé' }, { timeout: 10_000 });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // the file picker speaks French (the native input stays, hidden, under its label)
  expect(screen.getByText('Choisir un fichier')).toBeInTheDocument();
  expect(screen.getByText('Aucun fichier choisi')).toBeInTheDocument();
  // G2: the dates are typed jj/mm/aaaa (our DateInput; the browser's date box showed mm/dd/yyyy); sent ISO
  await user.type(screen.getByLabelText('Du'), '01/11/2026');
  await user.type(screen.getByLabelText('Au'), '30/11/2026');
  await user.type(screen.getByLabelText('Solde initial'), '123500');
  await user.type(screen.getByLabelText('Solde final'), '123700');
  // N08: the file leads; the typed box only on request
  expect(screen.queryByRole('textbox', { name: /Une opération par ligne/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Saisir à la main' }));
  const box = screen.getByRole('textbox', { name: /Une opération par ligne/ });
  expect(box).toHaveFocus();
  await user.type(box, '2026-11-26 ; Virement Café Atlas Agadir ; +200.00{Enter}2026-13-01 ; Faux ; 1,500');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Ligne 2 : date « 2026-13-01 » illisible');
  expect(alert).toHaveTextContent('Ligne 2 : montant « 1,500 » illisible');
  expect(alert).not.toHaveTextContent('Une erreur est survenue');
  expect(transport.calls.some(c=>c.name==='bank_statements.grid')).toBe(false);
  await user.clear(box);
  await user.type(box, '2026-11-26 ; Virement Café Atlas Agadir ; +200.00');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  expect(transport.calls.find(c=>c.name==='bank_statements.grid')?.input).toMatchObject({
    accountId, start:'2026-11-01', end:'2026-11-30', opening:'12350000', closing:'12370000', rows:[['2026-11-26','Virement Café Atlas Agadir','20000',null]]
  });
});

it('G2 form bar on "Rapprocher tout ou partie d’un paiement": uses the app inputs and submits partial allocation', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const payId = '33333333-3333-4333-8333-333333333333';
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.view', 'bank.reconcile', 'cash.manage']), ...companyServer(),
    fixture(statementAccounts, [{ id, label: 'Compte fictif' }]),
    fixture(bankStatementsList, [{ id, accountId: id, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '10000', status: 'balanced', checks: [] }]),
    fixture(bankStatementLines, [{ id, line: 1, date: '2026-11-02', label: 'Virement client', amount: '10000', balance: null, accountantReview: false, keywordFlag: false }]),
    fixture(bankStatementProposals, []),
    fixture(bankMatches, []),
    fixture(paymentsList, {
      rows: [{ id: payId, number: 12, year: 2026, method: 'transfer', status: 'recorded', amountCentimes: 15000, allocatedCentimes: 15000, paidOn: '2026-11-01', dueDate: null, partnerId: id, partnerName: 'Client Atlas', instrumentNumber: 'VIR-12' }],
      total: 1, groups: [], totals: null,
    }),
    fixture(bankConfirm, { id }),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Compte fictif/ }, { timeout: 10_000 }));
  await user.click(await screen.findByRole('button', { name: /Virement client/ }));
  const toggle = await screen.findByRole('button', { name: 'Rapprocher tout ou partie d’un paiement' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const form = screen.getByLabelText('Rechercher le tiers').closest('form')!;
  expect(form).toHaveClass('o-formbar');
  expect(screen.getByLabelText('Rechercher le tiers')).toHaveClass('o-field__input');
  const sel = screen.getByLabelText('Paiement');
  expect(sel).toHaveClass('o-field__input');
  await user.selectOptions(sel, payId);
  const check = screen.getByLabelText(/Confirmer le dernier centime/);
  expect(check).toHaveClass('o-check');
  await user.click(check);
  const alloc = screen.getByLabelText('Montant à rapprocher (DH)');
  expect(alloc).toHaveClass('o-field__input');
  expect(within(form).getByRole('button', { name: 'Rapprocher le montant saisi' })).toBeDisabled();
  await user.type(alloc, '75,25');
  expect(within(form).getByRole('button', { name: 'Rapprocher le montant saisi · 75,25\u00a0DH' })).toBeEnabled();
  await user.clear(alloc);
  await user.type(alloc, '100,00');
  const btn = within(form).getByRole('button', { name: 'Rapprocher le montant saisi · 100,00\u00a0DH' });
  expect(btn).toHaveClass('o-btn--primary');
  await user.click(btn);
  expect(transport.calls.find((c) => c.name === 'bank_statements.confirm')?.input).toMatchObject({
    lineId: id, items: [{ kind: 'payment', id: payId, action: 'clear', amount: '10000' }],
  });
});

it('W4-7a: links a handed-over issued cheque to a debit statement line via Rapprochement bancaire', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const stmtId = '22222222-2222-4222-8222-222222222222';
  const lineId = '33333333-3333-4333-8333-333333333333';
  const paperId = '44444444-4444-4444-8444-444444444444';
  const bookId = '55555555-5555-4555-8555-555555555555';
  const leafId = '66666666-6666-4666-8666-666666666666';
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.view', 'bank.reconcile', 'cash.manage', 'cheques.issue', 'supplier_payments.view']),
    ...companyServer(),
    fixture(statementAccounts, [{ id: accountId, label: 'Compte BMCE' }]),
    fixture(bankStatementsList, [{ id: stmtId, accountId, start: '2026-11-01', end: '2026-11-30', opening: '500000', closing: '380000', status: 'balanced', checks: [] }]),
    fixture(bankStatementLines, [{ id: lineId, line: 1, date: '2026-11-20', label: 'DEBIT CHQ 0005001', amount: '-120000', balance: '380000', accountantReview: false, keywordFlag: false }]),
    fixture(bankStatementProposals, [{ id: paperId, kind: 'issued_instrument', action: 'clear', reference: '0005001', amount: '120000', referenceHit: true, partnerHit: false, daysApart: 2 }]),
    fixture(bankMatches, []),
    fixture(issuedList, [{
      id: paperId, kind: 'cheque', bookId, leafId, leafNumber: '0005001', bankAccountId: accountId,
      supplierId: null, expenseId: null, payeeName: 'Fournisseur Atlas', amountCentimes: 120000,
      wordsLang: 'fr', place: 'Casablanca', issueDate: '2026-11-01', dueDate: null,
      state: 'given', handwritten: false, outcome: null, outcomeOn: null, bankLineId: null, bankDebitDate: null,
    }, {
      // 1596: a supplier payment by cheque without a paper is in this list too, but only a paper can be linked here
      source: 'payment', id: '77777777-7777-4777-8777-777777777777', kind: 'cheque', leafNumber: '0900001', payeeName: 'Paiement seul',
      amountCentimes: 120000, issueDate: '2026-11-02', dueDate: null, state: 'given', outcome: null, outcomeOn: null,
    }]),
    fixture(issuedLinkBankLine, { id: paperId }),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Compte BMCE/ }, { timeout: 10_000 }));
  await user.click(await screen.findByRole('button', { name: /DEBIT CHQ 0005001/ }));
  expect(await screen.findByText(/Chèque \/ effet émis 0005001/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Lier un chèque ou effet émis' }));
  const sel = await screen.findByLabelText('Chèque ou effet remis');
  await user.selectOptions(sel, paperId);
  expect(within(sel).queryByRole('option', { name: /0900001|Paiement seul/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: /^Lier et débiter · 1\u00a0200,00\u00a0DH$/ }));
  expect(transport.calls.find((c) => c.name === 'issued.link_bank_line')?.input).toMatchObject({
    paperId, lineId,
  });
});

it('W4-7a regression: hides bankUndo on issued_instrument link matches and gates issued_instrument confirm on cheques.issue', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const stmtId = '22222222-2222-4222-8222-222222222222';
  const lineId = '33333333-3333-4333-8333-333333333333';
  const paperId = '44444444-4444-4444-8444-444444444444';
  const linkId = '55555555-5555-4555-8555-555555555555';
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.view', 'bank.reconcile', 'cash.manage', 'supplier_payments.view']),
    ...companyServer(),
    fixture(statementAccounts, [{ id: accountId, label: 'Compte Attijari' }]),
    fixture(bankStatementsList, [{ id: stmtId, accountId, start: '2026-11-01', end: '2026-11-30', opening: '500000', closing: '450000', status: 'balanced', checks: [] }]),
    fixture(bankStatementLines, [{ id: lineId, line: 1, date: '2026-11-20', label: 'DEBIT CHQ 0007777', amount: '-50000', balance: '450000', accountantReview: false, keywordFlag: false }]),
    fixture(bankStatementProposals, [{ id: paperId, kind: 'issued_instrument', action: 'clear', reference: '0007777', amount: '50000', referenceHit: true, partnerHit: false, daysApart: 0 }]),
    fixture(bankMatches, [{ matchId: linkId, kind: 'issued_instrument', id: paperId, amount: '50000', action: 'link', manualOverride: false }]),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Compte Attijari/ }, { timeout: 10_000 }));
  await user.click(await screen.findByRole('button', { name: /DEBIT CHQ 0007777/ }));
  expect(await screen.findByText(/Chèque \/ effet émis 0007777/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirmer le rapprochement' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Confirmer le rapprochement/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Annuler le lien' })).toBeNull();
});

it('W4-7a S3: shows clear FR message when bank link is refused with invalid_date', async () => {
  const accountId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const stmtId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const lineId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const paperId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.view', 'bank.reconcile', 'cash.manage', 'cheques.issue']),
    ...companyServer(),
    fixture(statementAccounts, [{ id: accountId, label: 'Compte Attijari' }]),
    fixture(bankStatementsList, [{ id: stmtId, accountId, start: '2026-11-01', end: '2026-11-30', opening: '500000', closing: '450000', status: 'balanced', checks: [] }]),
    fixture(bankStatementLines, [{ id: lineId, line: 1, date: '2026-11-05', label: 'DEBIT CHQ 0008888', amount: '-50000', balance: '450000', accountantReview: false, keywordFlag: false }]),
    fixture(bankStatementProposals, [{ id: paperId, kind: 'issued_instrument', action: 'clear', reference: '0008888', amount: '50000', referenceHit: true, partnerHit: false, daysApart: 0 }]),
    fixture(bankMatches, []),
    failure(bankConfirm, 400, 'invalid_date'),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Compte Attijari/ }, { timeout: 10_000 }));
  await user.click(await screen.findByRole('button', { name: /DEBIT CHQ 0008888/ }));
  await user.click(await screen.findByRole('button', { name: 'Confirmer le rapprochement · 500,00\u00a0DH' }));
  expect(await screen.findByText(/ni dans le futur, ni avant le jour où le papier a été remis/)).toBeInTheDocument();
});
