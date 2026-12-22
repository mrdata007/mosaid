// Bank statement files as banks and people write them (tester's 19 invented files, 2026-12-22): what is read, what is left out because it
// is not an operation, and what is refused with its line and column. Never a sign or a date guessed.
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { checkStatement, readStatement, readStatementFile, StatementRefusal } from '../src/bank/statement.js';
import { rawZip, xlsxEntries, xlsxFile, type FixtureCell } from './fixtures-imports.js';

const csv = (...lines: string[]) => Buffer.from(lines.join('\r\n'));
const excel = (...rows: FixtureCell[][]) => xlsxFile({ sheets: [{ name: 'Relevé', rows }] });
/** An Excel date cell: the days since 30/12/1899. */
const excelDate = (iso: string): FixtureCell => ({ raw: `<c r="{ref}" s="1"><v>${(Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86_400_000}</v></c>` });
const amounts = async (bytes: Buffer) => (await readStatement(bytes)).map(line => line.amount);
const balance = (line: number, text: string) => ({ line, kind: 'balance', text });

async function refusal(bytes: Buffer) {
  const error = await readStatementFile(bytes).then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(StatementRefusal);
  return (error as StatementRefusal).issues;
}

describe('18 of the 19 sample files are read: the same three operations, 10 000,00 before and 14 104,99 after', () => {
  const samples: Record<string, ReturnType<typeof balance>[]> = {
    'a-simple.csv': [],
    'b-titres.csv': [],
    'c-solde-precedent.csv': [balance(7, 'SOLDE PRECEDENT')],
    'd-solde-final.csv': [balance(10, 'SOLDE FINAL')],
    'e-total.csv': [balance(10, 'TOTAL DES MOUVEMENTS')],
    'f-date-d-operation.csv': [],
    'g-debit-mad.csv': [],
    'h-operation.csv': [],
    'i-nature.csv': [],
    'j-montant.csv': [],
    'k-montant-sens.csv': [],
    'm-date-courte.csv': [],
    'n-virgule.csv': [],
    'o-arabe.csv': [],
    'p-excel.xlsx': [],
    'q-excel-solde.xlsx': [balance(7, 'SOLDE PRECEDENT'), balance(11, 'SOLDE FINAL')],
    'r-excel-texte.xlsx': [],
    'releve-dec.csv': [balance(7, 'SOLDE PRECEDENT'), balance(11, 'SOLDE FINAL')],
  };
  it.each(Object.keys(samples))('%s: the charge goes out, the transfer and the cheque come in, the balances add up', async name => {
    const lines = await readStatement(await readFile(new URL('./fixtures/bank/layouts/' + name, import.meta.url)));
    expect(lines.map(({ date, label, amount }) => [date, label, amount])).toEqual([
      ['2026-12-21', 'FRAIS TENUE DE COMPTE', -4500n],
      ['2026-12-22', 'VIREMENT RECU CLIENT ESSAI SARL FA-2026-0003', 124500n],
      ['2026-12-22', 'REMISE CHEQUE N° 1234568 REM-2026-0001', 290499n],
    ]);
    expect(checkStatement({ start: '2026-12-01', end: '2026-12-22', opening: 1000000n, closing: 1410499n }, lines, 1000000n)).toEqual([]);
  });
  it.each(Object.entries(samples))('%s: the lines left out are named', async (name, skipped) => {
    expect((await readStatementFile(await readFile(new URL('./fixtures/bank/layouts/' + name, import.meta.url)))).skipped).toEqual(skipped);
  });
  it('l-debit-moins.csv: its only debit has a minus, and no balance before it says that the money went out: refused; with that balance, read', async () => {
    const file = await readFile(new URL('./fixtures/bank/layouts/l-debit-moins.csv', import.meta.url), 'latin1');
    expect(await refusal(Buffer.from(file, 'latin1'))).toEqual([{ kind: 'sign', line: 7, column: 'Débit', value: '-45,00' }]);
    const opened = file.replace('\n21/12/2026;', '\n01/12/2026;;SOLDE PRECEDENT;;;10 000,00\n21/12/2026;');
    expect(await amounts(Buffer.from(opened, 'latin1'))).toEqual([-4500n, 124500n, 290499n]);
  });
});

describe('usual headings', () => {
  it.each(["Date d'opération", 'Date de l’opération', 'DATE OPERATION', 'Date op.', 'Date comptable', 'Date de comptabilisation', "Date d'écriture",
    'Date du mouvement', 'Date de transaction', 'التاريخ', 'تاريخ العملية'])('date: %s', async heading => {
    expect(await amounts(csv(heading + ';Libellé;Débit;Crédit', '21/12/2026;FRAIS;45,00;'))).toEqual([-4500n]);
  });
  it.each(['LIBELLE', "Libellé de l'opération", 'Désignation', 'Intitulé', 'Opération', 'Nature', "Nature de l'opération", "Détails de l'opération",
    'البيان', 'بيان العملية', 'طبيعة العملية'])('label: %s', async heading => {
    expect((await readStatement(csv('Date;' + heading + ';Débit;Crédit', '21/12/2026;FRAIS;45,00;')))[0]).toMatchObject({ label: 'FRAIS', amount: -4500n });
  });
  it.each([['Débit (MAD)', 'Crédit (MAD)'], ['Débit en DH', 'Crédit en DH'], ['DEBITS', 'CREDITS'], ['Montant au débit', 'Montant au crédit'],
    ['Montant débit (dirhams)', 'Montant crédit (dirhams)'], ['Mouvements débiteurs', 'Mouvements créditeurs'], ['مدين', 'دائن'],
    ['المبلغ المدين (درهم)', 'المبلغ الدائن (درهم)']])('money out and in: %s, %s', async (debit, credit) => {
    expect(await amounts(csv(`Date;Libellé;${debit};${credit}`, '21/12/2026;FRAIS;45,00;', '22/12/2026;VIREMENT;;1 245,00'))).toEqual([-4500n, 124500n]);
  });
  it.each([['Montant', 'Sens'], ['Montant (DH)', 'D/C'], ['Montant', 'Débit / Crédit'], ["Montant de l'opération", "Sens de l'opération"], ['المبلغ', 'الاتجاه'],
    ['المبلغ بالدرهم', 'مدين/دائن']])('one amount and its direction: %s, %s', async (amount, sens) => {
    expect(await amounts(csv(`Date;Libellé;${amount};${sens}`, '21/12/2026;FRAIS;45,00;D', '22/12/2026;VIREMENT;1 245,00;C'))).toEqual([-4500n, 124500n]);
  });
  it.each([['D', 'C'], ['DB', 'CR'], ['Débit', 'Crédit'], ['DEBITEUR', 'CREDITEUR'], ['-', '+'], ['مدين', 'دائن']])('« Sens » written %s and %s', async (out, into) => {
    expect(await amounts(csv('Date;Libellé;Montant;Sens', `21/12/2026;FRAIS;45,00;${out}`, `22/12/2026;VIREMENT;1 245,00;${into}`))).toEqual([-4500n, 124500n]);
  });
  it('a heading read before today still wins over the newer ones beside it', async () => {
    const lines = await readStatement(csv('Date de comptabilisation;Date opération;Intitulé;Libellé;Débiteur;Créditeur;Montant de la transaction;Montant',
      '23/12/2026;21/12/2026;COMPTE COURANT;FRAIS;ESSAI SARL;BANQUE EXEMPLE;-4,20;-45,00'));
    expect(lines).toEqual([{ date: '2026-12-21', label: 'FRAIS', amount: -4500n, balance: null }]);
  });
  it('« Libellé » is the label even beside « Opération »; the value date and a reference are not read', async () => {
    expect(await readStatement(csv('Date;Date de valeur;Opération;Libellé;Référence;Débit;Crédit;Solde', '21/12/2026;23/12/2026;AGIOS;FRAIS DE TENUE;SOLDE FINAL;45,00;;9 955,00')))
      .toEqual([{ date: '2026-12-21', label: 'FRAIS DE TENUE', amount: -4500n, balance: 995500n }]);
  });
  it('finds the separator under a title that has none, whatever it is', async () => {
    for (const mark of [';', '\t', ',']) {
      const table = [['Date', 'Libellé', 'Débit', 'Crédit'], ['21/12/2026', 'FRAIS', '45.00', '']].map(cells => cells.join(mark));
      expect(await amounts(csv('BANQUE EXEMPLE', 'Relevé du 01/12/2026, compte courant', '', ...table)), JSON.stringify(mark)).toEqual([-4500n]);
      expect(await amounts(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), csv('BANQUE EXEMPLE', ...table)])), 'with a BOM').toEqual([-4500n]);
    }
    expect((await readStatementFile(csv('BANQUE EXEMPLE', '', 'Date;Libellé;Débit;Crédit', '21/12/2026;FRAIS;45,00;', ';TOTAL;45,00;'))).skipped).toEqual([balance(5, 'TOTAL')]);
  });
});

describe('lines that are not operations are left out, and named', () => {
  const file = (...lines: string[]) => csv('Date;Libellé;Débit;Crédit;Solde', '21/12/2026;FRAIS;45,00;;9 955,00', ...lines);
  const read = async (...lines: string[]) => {
    const { lines: operations, skipped } = await readStatementFile(file(...lines));
    expect(operations.map(o => o.amount)).toEqual([-4500n]);
    return skipped;
  };
  it.each(['SOLDE PRECEDENT', 'Solde précédent', 'ANCIEN SOLDE', 'NOUVEAU SOLDE', 'SOLDE DEPART AU 30/11/2026', 'SOLDE AU 30 NOVEMBRE 2026', 'Solde créditeur au 22.12.2026',
    'SOLDE EN VOTRE FAVEUR', 'SOLDE A REPORTER', 'REPORT A NOUVEAU', 'TOTAL DES MOUVEMENTS', 'SOUS-TOTAL PAGE 1', 'TOTAL GENERAL', 'CUMUL DES MOUVEMENTS',
    'الرصيد السابق', 'الرصيد النهائي', 'الرصيد في 30/11/2026', 'رصيد بداية المدة', 'مجموع الحركات'])('%s: alone, or even with a date and an amount', async words => {
    expect(await read(`22/12/2026;${words};;;9 955,00`, `22/12/2026;${words};;9 955,00;`, `;${words};45,00;9 955,00;`)).toEqual([3, 4, 5].map(line => balance(line, words)));
  });
  it.each(['TOTAL', 'Totaux', 'SOLDE', 'REPORT', 'TOTAL CREDIT', 'إجمالي'])('%s: only when the line is no operation (no date, no amount, or both sides)', async words => {
    expect(await read(`;${words};45,00;9 955,00;`, `;${words};;9 955,00;`, `22/12/2026;${words};;;9 955,00`, `22/12/2026;${words};45,00;9 955,00;`)).toHaveLength(4);
    expect(await refusal(file(`22/12/2026;${words};;300,00;`))).toEqual([{ kind: 'total', line: 3, column: 'Libellé', value: words }]);
  });
  it.each(['SOLDE FACTURE 12', 'SOLDE DE TOUT COMPTE', 'TOTAL MAROC SA', 'STATION TOTAL AGDAL', 'REPORT ECHEANCE PRET', 'VIREMENT ACME SOLDE FINAL', 'FRAIS OUVERTURE DE COMPTE'])(
    '%s is an operation', async label => {
      expect((await readStatement(file(`22/12/2026;${label};300,00;;`))).at(-1)).toMatchObject({ label, amount: -30000n });
      expect(await refusal(file(`22/12/2026;${label};;;9 655,00`))).toEqual([{ kind: 'noAmount', line: 3, column: null, value: '' }]);
    });
  it('a balance under other words, when it is the balance of the line before: nothing moved', async () => {
    expect(await read('22/12/2026;ARRETE DE COMPTE;;;9 955,00')).toEqual([balance(3, 'ARRETE DE COMPTE')]);
    // the first line has nothing before it: a balance, or an operation that lost its amount?
    expect(await refusal(csv('Date;Libellé;Débit;Crédit;Solde', '01/12/2026;OUVERTURE;;;10 000,00', '21/12/2026;FRAIS;45,00;;9 955,00'))).toEqual([{ kind: 'noAmount', line: 2, column: null, value: '' }]);
  });
  it('a balance written in the date column or without words, a page of text, the headings again, an amount of 0', async () => {
    expect(await read('SOLDE AU 21/12/2026;;;;9 955,00', ';;;;9 955,00', ';;;;', 'Page 1/2;;;;', 'Date;Libellé;Débit;Crédit;Solde', ';suite du libellé;;;', '22/12/2026;COMMISSION;0,00;;9 955,00',
      '22/12/2026;COMMISSION;0,00;0,00;', '22/12/2026;COMMISSION;0,00;-;')).toEqual([
      balance(3, 'SOLDE AU 21/12/2026'), balance(4, '9 955,00'), { line: 6, kind: 'text', text: 'Page 1/2' }, { line: 7, kind: 'text', text: 'Date Libellé' },
      { line: 8, kind: 'text', text: 'suite du libellé' }, ...[9, 10, 11].map(line => ({ line, kind: 'zero', text: 'COMMISSION' })),
    ]);
  });
  it('an Excel total whose formula was never computed', async () => {
    const sum = { raw: '<c r="{ref}"><f>SUM(C2:C2)</f></c>' };
    expect(await readStatementFile(excel(['Date', 'Libellé', 'Débit', 'Crédit'], [excelDate('2026-12-21'), 'FRAIS', 45, null], ['Total', null, sum, sum]))).toEqual({
      lines: [{ date: '2026-12-21', label: 'FRAIS', amount: -4500n, balance: null }], skipped: [balance(3, 'Total')],
    });
  });
});

describe('what cannot be read is refused with its line and column', () => {
  const split = (...lines: string[]) => refusal(csv('Date opération;Libellé;Débit (MAD);Crédit (MAD);Solde', ...lines));
  it.each([
    ['12/21/2026;FRAIS;45,00;;', { kind: 'date', column: 'Date opération', value: '12/21/2026' }], // never the month first
    ['31/11/2026;FRAIS;45,00;;', { kind: 'date', column: 'Date opération', value: '31/11/2026' }],
    ['12/21/2026;FRAIS;;;9 955,00', { kind: 'date', column: 'Date opération', value: '12/21/2026' }],
    ['21/12/2026;FRAIS;;;9 955,00', { kind: 'noAmount', column: null, value: '' }],
    ['à venir;FRAIS;45,00;;', { kind: 'date', column: 'Date opération', value: 'à venir' }],
    [';FRAIS;45,00;;', { kind: 'missing', column: 'Date opération', value: '' }], // not taken from the line above
    ['21/12/2026;;45,00;;', { kind: 'missing', column: 'Libellé', value: '' }],
    ['21/12/2026;FRAIS;1,234;;', { kind: 'amount', column: 'Débit (MAD)', value: '1,234' }],
    ['21/12/2026;VIREMENT;;45,00 EUR;', { kind: 'amount', column: 'Crédit (MAD)', value: '45,00 EUR' }],
    ['21/12/2026;FRAIS;45,00;;9 955,00 CR', { kind: 'amount', column: 'Solde', value: '9 955,00 CR' }],
    ['21/12/2026;FRAIS;45,00;1 245,00;', { kind: 'bothSides', column: null, value: '' }],
    ['21/12/2026;RETOUR;;-45,00;', { kind: 'sign', column: 'Crédit (MAD)', value: '-45,00' }],
    ['21/12/2026;' + 'x'.repeat(2001) + ';45,00;;', { kind: 'tooLong', column: 'Libellé', value: 'x'.repeat(2001) }],
  ])('%.40s', async (line, issue) => {
    expect(await split(line)).toEqual([{ line: 2, ...issue }]);
  });
  it('names every fault, not only the first', async () => {
    expect((await split('32/12/2026;;abc;;', '21/12/2026;FRAIS;45,00;;', '21/12/2026;FRAIS;;;')).map(i => [i.line, i.kind])).toEqual([[2, 'date'], [2, 'missing'], [2, 'amount'], [4, 'noAmount']]);
  });
  it('a formula Excel never computed, in a column that counts', async () => {
    expect(await refusal(excel(['Date', 'Libellé', 'Débit', 'Crédit', 'Note'], [excelDate('2026-12-21'), 'FRAIS', { raw: '<c r="{ref}"><f>40+5</f></c>' }, null, null])))
      .toEqual([{ kind: 'formula', line: 2, column: 'Débit', value: '' }]);
  });
  it('a currency other than the dirham, or none in the column that says it', async () => {
    expect(await refusal(csv('Date;Libellé;Débit;Crédit;Devise', '21/12/2026;FRAIS;45,00;;EUR', '21/12/2026;FRAIS;45,00;;', '21/12/2026;FRAIS;45,00;;Dirhams'))).toEqual([
      { kind: 'currency', line: 2, column: 'Devise', value: 'EUR' }, { kind: 'missing', line: 3, column: 'Devise', value: '' },
    ]);
    expect(await refusal(csv('Date;Libellé;Débit EUR;Crédit EUR', '21/12/2026;FRAIS;45,00;'))).toMatchObject([{ kind: 'amountColumn', line: 1 }]);
  });
  it.each([
    ['Titre;;;', [{ kind: 'headings', line: null, column: null, value: '' }]],
    ['Date;Libellé;Débit;', [{ kind: 'amountColumn', line: 1, column: null, value: 'Date · Libellé · Débit' }]],
    ['Date de valeur;Libellé;Débit;Crédit', [{ kind: 'dateColumn', line: 1, column: null, value: 'Date de valeur · Libellé · Débit · Crédit' }]],
    ['Date;Référence;Montant EUR;Solde', ['labelColumn', 'amountColumn'].map(kind => ({ kind, line: 1, column: null, value: 'Date · Référence · Montant EUR · Solde' }))],
    ['Date;Libellé;Montant;Débit', [{ kind: 'twoColumns', line: 1, column: 'Montant', value: 'Débit' }]],
    ['Date opération;Date comptable;Libellé;Montant', [{ kind: 'twoColumns', line: 1, column: 'Date opération', value: 'Date comptable' }]],
  ])('headings « %s »', async (headings, issues) => {
    expect(await refusal(csv(headings, '21/12/2026;FRAIS;45,00;'))).toEqual(issues);
  });
  it('a file without operations', async () => {
    expect(await split('21/12/2026;SOLDE PRECEDENT;;;10 000,00')).toEqual([{ kind: 'empty', line: null, column: null, value: '' }]);
  });
  it('still says when it is not a file of ours', async () => {
    await expect(readStatement(Buffer.from('%PDF-1.5\nDate;Libellé'))).rejects.toMatchObject({ code: 'unsupported_type' });
    await expect(readStatement(csv('Date;Libellé;Débit;Crédit', ...Array<string>(5001).fill('21/12/2026;FRAIS;45,00;')))).rejects.toMatchObject({ code: 'too_many_rows' });
  });
  it('a file made to be slow is answered at once', async () => {
    await expect(readStatement(csv('Nature;'.repeat(600_000)))).rejects.toMatchObject({ code: 'too_many_columns' });
    const balances = Array<string>(19_000).fill('21/12/2026;ARRETE;;;0,00');
    expect((await readStatementFile(csv('Date;Libellé;Débit;Crédit;Solde', '20/12/2026;FRAIS;45,00;;0,00', ...balances))).skipped).toHaveLength(19_000);
  });
});

describe('a sign is never guessed', () => {
  const sens = (...lines: string[]) => csv('Date;Libellé;Montant;Sens', ...lines);
  const lone = (...lines: string[]) => csv('Date;Libellé;Montant;Solde', ...lines);
  it('« Sens »: an unknown or empty word, a minus against it', async () => {
    expect(await refusal(sens('21/12/2026;FRAIS;45,00;D', '21/12/2026;FRAIS;45,00;X', '21/12/2026;FRAIS;45,00;', '21/12/2026;VIREMENT;45,00;crédit'))).toEqual([
      { kind: 'direction', line: 3, column: 'Sens', value: 'X' }, { kind: 'missing', line: 4, column: 'Sens', value: '' },
    ]);
    expect(await refusal(sens('21/12/2026;RETOUR;-45,00;C'))).toEqual([{ kind: 'sign', line: 2, column: 'Montant', value: '-45,00' }]);
    expect(await amounts(sens('21/12/2026;FRAIS;-45,00;D', '21/12/2026;AGIOS;-3,00;D', '21/12/2026;VIREMENT;45,00;C'))).toEqual([-4500n, -300n, 4500n]);
    expect(await refusal(csv('Date;Libellé;Débit;Crédit;Sens', '21/12/2026;FRAIS;45,00;;D', '21/12/2026;FRAIS;45,00;;C'))).toEqual([{ kind: 'direction', line: 3, column: 'Sens', value: 'C' }]);
  });
  it('a debit with a minus is money out when they all have one, unclear when only some do', async () => {
    const debits = (...values: string[]) => csv('Date;Libellé;Débit;Crédit', ...values.map(v => `21/12/2026;FRAIS;${v};`));
    expect(await amounts(debits('-45,00', '-3,00'))).toEqual([-4500n, -300n]);
    expect(await refusal(debits('45,00', '-3,00'))).toEqual([{ kind: 'sign', line: 3, column: 'Débit', value: '-3,00' }]);
  });
  it('the only debit, with a minus: a charge, or a charge given back? Only the balances can say', async () => {
    const split = (...lines: string[]) => csv('Date;Libellé;Débit;Crédit;Solde', ...lines);
    const before = '01/12/2026;SOLDE PRECEDENT;;;10 000,00';
    const doubt = (line: number) => [{ kind: 'sign', line, column: 'Débit', value: '-45,00' }];
    expect(await refusal(split('21/12/2026;EXTOURNE FRAIS;-45,00;;'))).toEqual(doubt(2));
    expect(await refusal(split('20/12/2026;VIREMENT;;300,00;', '21/12/2026;EXTOURNE FRAIS;-45,00;;'))).toEqual(doubt(3)); // a credit says nothing of it
    expect(await refusal(sens('21/12/2026;EXTOURNE FRAIS;-45,00;D'))).toEqual([{ kind: 'sign', line: 2, column: 'Montant', value: '-45,00' }]);
    // the balance before it is printed: above it, or below when the newest line comes first
    expect(await amounts(split(before, '21/12/2026;FRAIS;-45,00;;9 955,00'))).toEqual([-4500n]);
    expect(await amounts(split('21/12/2026;FRAIS;-45,00;;9 955,00', before))).toEqual([-4500n]);
    // the balance went up: the money came in
    expect(await refusal(split(before, '21/12/2026;EXTOURNE FRAIS;-45,00;;10 045,00'))).toEqual([{ kind: 'balances', line: 3, column: 'Débit', value: '-45,00' }]);
    // the same amount twice: with the oldest line first it went out, with the newest first nothing says it
    expect(await refusal(split('22/12/2026;VIREMENT;;45,00;10 090,00', '21/12/2026;EXTOURNE FRAIS;-45,00;;10 045,00'))).toEqual(doubt(3));
    // balances that do not follow prove nothing
    expect(await refusal(split(before, '21/12/2026;FRAIS;-45,00;;9 955,00', '22/12/2026;VIREMENT;;300,00;99 999,00'))).toEqual(doubt(3));
  });
  it('a lone « Montant » must show its signs: a minus somewhere, or a plus everywhere', async () => {
    expect(await refusal(lone('21/12/2026;FRAIS;45,00;', '22/12/2026;VIREMENT;1 245,00;'))).toEqual([{ kind: 'unsigned', line: 2, column: 'Montant', value: '45,00' }]);
    expect(await refusal(excel(['Date', 'Libellé', 'Montant', 'Type'], [excelDate('2026-12-21'), 'FRAIS', 45, 'RETRAIT']))).toMatchObject([{ kind: 'unsigned', line: 2, value: '45' }]);
    expect(await amounts(lone('21/12/2026;FRAIS;-45,00;', '22/12/2026;VIREMENT;1 245,00;'))).toEqual([-4500n, 124500n]);
    expect(await amounts(lone('21/12/2026;VIREMENT;+45,00;', '22/12/2026;VIREMENT;+ 1 245,00;'))).toEqual([4500n, 124500n]);
    // the plus marks the money in here: what of the amount without one?
    expect(await refusal(lone('21/12/2026;FRAIS;45,00;', '22/12/2026;VIREMENT;+1 245,00;'))).toMatchObject([{ kind: 'unsigned', line: 2 }]);
  });
  it('or be proved by the balances printed, on every line', async () => {
    const credits = ['21/12/2026;VIREMENT;45,00;10 045,00', '22/12/2026;VIREMENT;1 245,00;11 290,00'];
    expect(await amounts(lone('01/12/2026;SOLDE PRECEDENT;;10 000,00', ...credits))).toEqual([4500n, 124500n]);
    expect(await refusal(lone(...credits))).toMatchObject([{ kind: 'unsigned', line: 2 }]); // the first line: nothing before it
    expect(await refusal(lone('01/12/2026;SOLDE PRECEDENT;;10 000,00', '21/12/2026;FRAIS;45,00;9 955,00', '22/12/2026;VIREMENT;1 245,00;11 200,00'))).toMatchObject([{ kind: 'unsigned', line: 3 }]);
  });
  it('balances that say the opposite of the signs refuse the file: a company ledger, where the bank’s credit is a debit', async () => {
    const ledger = csv('Date;Libellé;Débit;Crédit;Solde', '20/12/2026;VENTE;500,00;;10 500,00', '21/12/2026;FRAIS;;45,00;10 455,00', '22/12/2026;VENTE;1 245,00;;11 700,00');
    expect(await refusal(ledger)).toEqual([
      { kind: 'balances', line: 3, column: 'Crédit', value: '45,00' }, { kind: 'balances', line: 4, column: 'Débit', value: '1 245,00' },
    ]);
  });
  it('the newest line first is read as it is; balances that do not follow are left to the check on import', async () => {
    const newest = lone('22/12/2026;VIREMENT;1 245,00;11 200,00', '21/12/2026;FRAIS;-45,00;9 955,00', '01/12/2026;SOLDE PRECEDENT;;10 000,00');
    expect(await amounts(newest)).toEqual([124500n, -4500n]);
    expect(await amounts(lone('21/12/2026;FRAIS;-45,00;9 955,00', '22/12/2026;VIREMENT;1 245,00;99 999,00'))).toEqual([-4500n, 124500n]);
  });
});

describe('an Excel workbook: nothing it holds is dropped in silence', () => {
  const titles = ['Date', 'Libellé', 'Débit', 'Crédit'];
  const charge = [excelDate('2026-12-21'), 'FRAIS', 45, null];
  const read = [{ date: '2026-12-21', label: 'FRAIS', amount: -4500n, balance: null }];
  /** Its sheets in order. Hidden in Excel: these columns (A is 1), this sheet. */
  function workbook(sheets: Record<string, FixtureCell[][]>, hide: { columns?: number[]; sheet?: string } = {}) {
    const cols = hide.columns ? `<cols>${hide.columns.map(c => `<col min="${c}" max="${c}" width="12" hidden="1"/>`).join('')}</cols>` : '';
    return rawZip(xlsxEntries({ sheets: Object.entries(sheets).map(([name, rows]) => ({ name, rows })) }).map(entry => ({
      ...entry, data: String(entry.data).replace('<sheetData>', cols + '<sheetData>').replace(`<sheet name="${hide.sheet}"`, `<sheet name="${hide.sheet}" state="hidden"`),
    })));
  }
  it('another sheet that holds something is named; an empty or a hidden one is not', async () => {
    expect(await readStatementFile(workbook({ Décembre: [titles, charge], Janvier: [titles, charge], Feuil3: [], Listes: [['x']] }, { sheet: 'Listes' })))
      .toEqual({ lines: read, skipped: [], unread: [{ kind: 'sheet', name: 'Janvier' }] });
    expect(await readStatementFile(workbook({ Décembre: [titles, charge] }))).toEqual({ lines: read, skipped: [] });
  });
  it.each([
    ['no headings', [['BANQUE EXEMPLE']], { kind: 'headings', line: null, column: null, value: '' }],
    ['some of the headings', [['Date', 'Libellé']], { kind: 'amountColumn', line: 1, column: null, value: 'Date · Libellé' }],
    ['no operation', [titles], { kind: 'empty', line: null, column: null, value: '' }],
  ])('the first sheet is not the statement (%s): the refusal says that only that one was read', async (_, rows, issue) => {
    expect(await refusal(workbook({ Infos: rows, Relevé: [titles, charge] }))).toEqual([issue, { kind: 'sheet', line: null, column: null, value: 'Infos' }]);
    expect(await refusal(workbook({ Infos: rows }))).toEqual([issue]);
  });
  it.each([['Devise', 'EUR'], ['Sens', 'C'], ['Solde', 9955], ['Montant', -45]])('a hidden column that counts refuses the file: « %s »', async (heading, value) => {
    expect(await refusal(workbook({ Relevé: [[...titles, heading], [...charge, value]] }, { columns: [5] }))).toEqual([{ kind: 'hiddenColumn', line: 1, column: heading, value: '' }]);
  });
  it('and one the statement cannot do without is not said to be missing, but hidden', async () => {
    expect(await refusal(workbook({ Relevé: [['BANQUE EXEMPLE'], [], titles, charge] }, { columns: [2, 4] }))).toEqual([
      { kind: 'hiddenColumn', line: 3, column: 'Libellé', value: '' }, { kind: 'hiddenColumn', line: 3, column: 'Crédit', value: '' },
    ]);
  });
  it('any other hidden column is named, and nothing of it is read', async () => {
    const rows = [[...titles, 'Opération', 'Référence', null, 'Note'], [...charge, 'AGIOS', 'R1', 'x', null], [null, null, null, null, null, 'R2', null, null]];
    expect(await readStatementFile(workbook({ Relevé: rows }, { columns: [5, 6, 7, 8] }))).toEqual({
      lines: read, skipped: [], unread: ['Opération', 'Référence', 'G'].map(name => ({ kind: 'hiddenColumn', name })), // « Note » is empty
    });
  });
});

describe('a date is never guessed', () => {
  const dated = (...dates: string[]) => csv('Date;Libellé;Débit;Crédit', ...dates.map(date => `${date};FRAIS;45,00;`));
  const days = async (...dates: string[]) => (await readStatement(dated(...dates))).map(line => line.date);
  it('the day comes first, with a year of two or four figures', async () => {
    expect(await days('21/12/2026', '3/1/2027', '21-12-26', '21.12.26 10:32')).toEqual(['2026-12-21', '2027-01-03', '2026-12-21', '2026-12-21']);
    expect(await days('05/11/2026', '30/11/2026', '05/12/2026')).toEqual(['2026-11-05', '2026-11-30', '2026-12-05']);
    expect(await days('٢١/١٢/٢٠٢٦')).toEqual(['2026-12-21']);
  });
  it.each([
    ['the month seems first', ['12/01/2026', '12/02/2026', '12/03/2026'], 2],
    ['the year seems first', ['26/12/21', '26/12/22'], 2],
  ])('%s: refused', async (_, dates, line) => {
    expect(await refusal(dated(...dates))).toEqual([{ kind: 'dateOrder', line, column: 'Date', value: dates[line - 2] }]);
  });
  it('Excel dates mixed with dates left as text: Excel may have read the month first', async () => {
    const issue = [{ kind: 'mixedDates', line: 3, column: 'Date', value: '21/12/2026' }];
    const rows = [[excelDate('2026-03-12'), 'FRAIS', 45, null], ['21/12/2026', 'FRAIS', 45, null]];
    expect(await refusal(excel(['Date', 'Libellé', 'Débit', 'Crédit'], ...rows))).toEqual(issue);
    expect(await refusal(dated('2026-03-12', '21/12/2026'))).toEqual(issue);
  });
});
