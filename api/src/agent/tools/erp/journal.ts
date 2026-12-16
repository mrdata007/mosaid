import { ledgerAccounts, ledgerJournals, ledgerPeriods, ledgerRules, ledgerSettings, mePermissions } from '@erp/contract';
import { parseJournalRequest } from '../../journal-request.js';
import { verifyJournal } from '../../verify/journal.js';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Casablanca' });

// Limit this draft to reclassifying ordinary supplies and rent on the seeded
// chart. Opening entries, control accounts and third-party lines stay manual.
const operatingExpense = /^(?:6125[1-4]|6131[1-6])$/;

export async function checkJournalDraft(read: ReadOp, request: string, now: Date) {
  const parsed = parseJournalRequest(request);
  if (!parsed || !operatingExpense.test(parsed.debit) || !operatingExpense.test(parsed.credit))
    throw new ToolStop('invalid_input');
  if (parsed.date > localDay.format(now)) throw new ToolStop('invalid_date');
  const rights = await read(mePermissions, {});
  if (!rights.includes('ledger.view') || !rights.includes('ledger.post_manual')) throw new ToolStop('denied');
  const settings = await read(ledgerSettings, {});
  if (!settings.live || settings.paused) throw new ToolStop('not_live');
  if (!settings.booksStart || parsed.date < settings.booksStart) throw new ToolStop('invalid_date');
  const accounts = await read(ledgerAccounts, {});
  const rules = await read(ledgerRules, {});
  function resolve(code: string) {
    const matches = accounts.filter(row => row.code === code);
    const account = matches[0];
    if (!account || matches.length !== 1 || !account.fromTemplate || account.partnerKind !== null
        || !account.name.trim() || account.name.length > 180 || /[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(account.name)
        || rules.some(r => r.accountId === account.id && r.key !== 'expense_default' && r.key !== 'expense_category'))
      throw new ToolStop('invalid_input');
    return account;
  }
  const debit = resolve(parsed.debit);
  const credit = resolve(parsed.credit);
  if (debit.id === credit.id) throw new ToolStop('invalid_input');
  const entry = { journal: 'OD', date: parsed.date, lines: [
    { accountId: debit.id, debit: parsed.amount },
    { accountId: credit.id, credit: parsed.amount },
  ] };
  const journals = await read(ledgerJournals, {});
  const periods = await read(ledgerPeriods, {});
  if (verifyJournal(entry, { accounts, journals, periods }).length) throw new ToolStop('invalid_transition');
  return { entry, debit, credit, amount: parsed.amount };
}

export async function prepareJournal(read: ReadOp, lang: Lang, request: string, now: Date): Promise<Prepared> {
  const { entry, debit, credit, amount } = await checkJournalDraft(read, request, now);
  const t = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
  const dr = t('Débit', 'مدين');
  const cr = t('Crédit', 'دائن');
  const title = t('Brouillon d’écriture OD', 'مسودة قيد OD');
  return {
    requiredPermission: 'ledger.post_manual',
    payload: { date: entry.date, debitAccountId: debit.id, creditAccountId: credit.id, amountCentimes: amount },
    preview: {
      title,
      summary: [t('Aucune écriture comptabilisée. Vérifiez le brouillon dans le journal puis confirmez avec votre PIN.',
        'لن يُسجّل أي قيد الآن. راجع المسودة في اليومية ثم أكّد بالرمز السري.')],
      diff: [
        { field: 'date', label: t('Date', 'التاريخ'), before: null, after: entry.date },
        { field: 'debit', label: dr, before: null, after: debit.code + ' · ' + debit.name },
        { field: 'credit', label: cr, before: null, after: credit.code + ' · ' + credit.name },
      ],
      amounts: [dr, cr].map(label => ({ label, centimes: amount, currency: 'MAD' })),
      records: [{ type: 'journal_draft', id: null, label: title, change: 'create', route: '/a/comptabilite/journal-cgnc?new=OD' }],
      needsPin: false, reversible: false,
    },
  };
}
