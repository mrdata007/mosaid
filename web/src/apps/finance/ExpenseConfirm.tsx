// Confirmer la dépense (1595, REVIEW STOP: money): the person checks what the receipt says (total, VAT, date), says whether
// the cash box or the bank paid it and picks its category; then expenses.confirm numbers it and takes the money. Nothing is
// chosen silently: cash box or bank is asked when the receipt does not say. With the books on, a category without a ledger
// account cannot be confirmed (expense_category_account_required): who holds ledger.view + ledger.setup picks the account
// here and says whether its VAT is recoverable, once per category (ledger.rule_save, PIN); the others are told who can. A
// category that has its account already keeps it, whatever is typed. Creating the category and linking it can be repeated
// safely, so a refusal after them only asks to confirm again. Amounts are typed or the server's, never computed.
// Learning (1638): what the last expenses of the same shop all had (category, cash box or bank) comes already chosen, and the
// form says so under the field. The receipt's own answer and the person's always win; without a habit the form asks as before.
import { cashRegisters, expensesCategories, expensesConfirm, expensesCreateCategory, expensesHabit, ledgerAccounts, ledgerRuleSave, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { ErrorState, Loading } from '../../views/states/states';
import { RefusalLine, Row, todayIso, useActiveBankAccounts, useMoneyWrite } from '../comptabilite/money';
import { ALLOWED_RATES_2026 } from '../vat-rates-2026';
import type { Expense } from './Expenses';

/** The category select's "new one" choice (never an id). */
const NEW = 'new';
/** A category's name as app.create_expense_category compares it: letter case and extra spaces do not count. */
const sameName = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

type Missing = 'total' | 'vat' | 'vatTooHigh' | 'date' | 'future' | 'paidFrom' | 'till' | 'bankAccount' | 'category' | 'name' | 'account' | 'recoverable' | 'noAccount';
/** The field each message sits under. That field takes the focus: the form is longer than a phone's screen. */
const FIELD: Record<Missing, string> = {
  total: 'total', vat: 'vat', vatTooHigh: 'vat', date: 'date', future: 'date', paidFrom: 'from', till: 'till', bankAccount: 'bank',
  category: 'category', noAccount: 'category', name: 'name', account: 'account', recoverable: 'recoverable',
};
type Account = OpOutput<typeof ledgerAccounts>[number];
const accountText = (a: Pick<Account, 'code' | 'name'>) => `${a.code} ${a.name}`;
/** A cash box with what it holds: an expense above it is refused (insufficient_cash). */
const tillText = (r: OpOutput<typeof cashRegisters>[number]) => `${r.name} · ${formatMoney(r.balanceCentimes)}`;

/** The accounts an expense may go to (pure): active, not a group, class 6 (charges) or 2 (assets), as save_ledger_rule asks. */
export const expenseAccounts = (all: readonly Account[]) => all.filter((a) => a.active && !a.isGroup && /^[26]/.test(a.code));

/**
 * The VAT rate the amounts give, to the centime (pure): 10 % or 20 %. Null when they give neither (no VAT, or several rates on
 * one receipt) or do not tell which (a few centimes): the rate is then unknown, never guessed.
 */
export function vatRateOf(totalCentimes: number, vatCentimes: number): number | null {
  const base = totalCentimes - vatCentimes;
  const fits = ALLOWED_RATES_2026.filter((bp) => bp > 0 && Math.abs(base * bp - vatCentimes * 10_000) <= 10_000);
  return vatCentimes > 0 && fits.length === 1 ? fits[0]! : null;
}

export function ExpenseConfirm({ e, onClose }: { e: Expense; onClose: () => void }) {
  const { t } = useTranslation('accueil');
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const id = useId();
  const field = (key: string) => `${id}-${key}`;
  const write = useMoneyWrite();
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (write.refusal) answer.current?.scrollIntoView?.({ block: 'nearest' });
  }, [write.refusal]);

  const mayCash = granted.has('cash.view');
  const registers = useOp(cashRegisters, {}, { enabled: mayCash });
  const banks = useActiveBankAccounts();
  const categories = useOp(expensesCategories, {});
  // a help only: its failure is not said, the form then asks everything
  const learned = useOp(expensesHabit, { expenseId: e.id }, { retry: false });

  const [total, setTotal] = useState(e.totalCentimes === null ? '' : moneyInput(e.totalCentimes));
  const [vat, setVat] = useState(e.vatCentimes === null ? '' : moneyInput(e.vatCentimes));
  const [date, setDate] = useState(e.expenseDate);
  const [paidFrom, setPaidFrom] = useState<'cash' | 'bank' | null>(e.paidFrom);
  const [register, setRegister] = useState(e.cashRegisterId);
  const [bank, setBank] = useState<string | null>(null);
  const [typedCategory, setCategory] = useState(e.categoryId);
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  const [recoverable, setRecoverable] = useState(''); // 'yes' or 'no' once answered: never guessed
  const [missing, setMissing] = useState<Missing | null>(null);

  const tills = (registers.data ?? []).filter((r) => r.active);
  const accounting = categories.data?.accounting ?? false;
  const listed = categories.data?.categories ?? [];

  // the habit, kept only where this person's own lists still offer it
  const habit = learned.data ?? null;
  const usualCategory = habit?.category && listed.some((c) => c.id === habit.category!.id) ? habit.category : null;
  const paid = habit?.paid ?? null;
  const usualPaid = paid && tills.length > 0 && (paid.from === 'cash' ? tills.some((r) => r.id === paid.cashRegisterId) : !paid.bankAccountId || banks.banks.some((b) => b.id === paid.bankAccountId)) ? paid : null;

  const category = typedCategory ?? usualCategory?.id ?? '';
  const from = tills.length === 0 ? 'bank' : (paidFrom ?? usualPaid?.from ?? null);
  const till = tills.find((r) => r.id === (register ?? usualPaid?.cashRegisterId)) ?? tills.find((r) => r.isDefault) ?? (tills.length === 1 ? tills[0] : undefined);
  const bankId = bank ?? usualPaid?.bankAccountId ?? banks.defaultBankId;
  const usual = (times: number) => (habit?.shop ? t('expenses.confirm.usualShop', { count: times, shop: habit.shop }) : t('expenses.confirm.usual', { count: times }));
  const paidAsUsual = usualPaid && from === usualPaid.from && (from === 'cash' ? till?.id === usualPaid.cashRegisterId : !usualPaid.bankAccountId || bankId === usualPaid.bankAccountId);

  // a "new" name that is in the list already is that category: with an account, there is nothing to ask and nothing to replace
  const twin = category === NEW ? listed.find((c) => sameName(c.name) === sameName(name)) : undefined;
  const known = twin ?? listed.find((c) => c.id === category);
  const chosen = category === NEW ? NEW : (known?.id ?? '');
  const needsAccount = accounting && (known ? !known.hasAccount : chosen === NEW);
  const canLink = granted.has('ledger.view') && granted.has('ledger.setup');
  const chart = useOp(ledgerAccounts, {}, { enabled: needsAccount && canLink });
  const accounts = expenseAccounts(chart.data ?? []);
  const picked = accounts.find((a) => a.code === account.trim() || accountText(a) === account.trim());

  /** What still has to be filled, the first one only; null = ready. */
  function firstMissing(): Missing | null {
    const ttc = parseMoney(total);
    const tva = parseMoney(vat);
    if (!ttc) return 'total';
    if (tva === null) return 'vat';
    if (tva > ttc) return 'vatTooHigh';
    if (!date) return 'date';
    if (date > todayIso()) return 'future';
    if (!from) return 'paidFrom';
    if (from === 'cash' && !till) return 'till';
    if (from === 'bank' && banks.banks.length > 1 && !bankId) return 'bankAccount';
    if (accounting && !chosen) return 'category';
    if (chosen === NEW && !name.trim()) return 'name';
    if (needsAccount && !canLink) return 'noAccount';
    if (needsAccount && !picked) return 'account';
    if (needsAccount && !recoverable) return 'recoverable';
    return null;
  }

  function submit() {
    const first = firstMissing();
    // drawn first: scrolling before the message is there would leave it below the edge under the last field
    flushSync(() => setMissing(first));
    if (first) {
      const input = document.getElementById(field(FIELD[first]));
      input?.focus();
      input?.scrollIntoView?.({ block: 'center' });
      return;
    }
    const totalCentimes = parseMoney(total)!;
    const vatCentimes = parseMoney(vat)!;
    // The rate was read with the amounts: once one of them is corrected (or typed because it could not be read), it is the rate
    // they now give, or none. Not always none: the VAT declaration leaves out an expense without a rate, so its VAT would be
    // lost there.
    const corrected = totalCentimes !== e.totalCentimes || vatCentimes !== e.vatCentimes;
    void write.run(async (clientEventId) => {
      try {
        const categoryId = known?.id ?? (chosen === NEW ? (await client.callOp(expensesCreateCategory, { name })).id : null);
        if (needsAccount) {
          // Read again just before linking: the name may be that of a category switched off, or linked by someone else a
          // moment ago. An account and a VAT answer that are there already are never replaced from here.
          const now = (await client.callOp(expensesCategories, {})).categories.find((c) => c.id === categoryId);
          if (!now?.hasAccount) {
            await client.callOp(ledgerRuleSave, {
              key: 'expense_default', scopeType: 'expense_category', scopeId: categoryId, vatRateBp: null, accountId: picked!.id, vatDeductible: recoverable === 'yes',
            });
          }
        }
        await client.callOp(expensesConfirm, {
          clientEventId,
          expenseId: e.id,
          fields: {
            totalCentimes,
            vatCentimes,
            ...(corrected && { vatRateBp: vatRateOf(totalCentimes, vatCentimes) }),
            expenseDate: date!,
            categoryId,
            paidFrom: from!,
            cashRegisterId: from === 'cash' ? till!.id : null,
            bankAccountId: from === 'bank' ? bankId : null,
          },
        });
      } catch (err) {
        // the category may exist or be linked by now, or its account may have been switched off: ask again what is missing
        await queryClient.invalidateQueries({ queryKey: [expensesCategories.name] });
        throw err;
      }
    }, onClose, 'accueil:expenses.confirm.done');
  }

  // a list that failed, or that waits for the network
  const failed = [registers, categories, chart].find((q) => q.isError || (q.data === undefined && q.isPaused));
  const loading = (mayCash && registers.isPending) || categories.isPending || learned.isLoading;
  // the accounts are on their way: none to pick yet, so nothing to confirm yet (the rest of the form stays)
  const chartLoading = needsAccount && canLink && chart.isPending;
  // said until it is put right; the missing account of a category is said without being asked (below)
  const problem = missing && missing !== 'noAccount' && missing === firstMissing() ? missing : null;
  const said = (key: string) => problem && FIELD[problem] === key && <div className="o-field__error" role="alert">{t(`expenses.missing.${problem}`)}</div>;

  return (
    <Dialog
      title={t('expenses.confirm.title')}
      onClose={onClose}
      buttons={[
        { label: write.retryable ? label('compta:money.retry') : t('expenses.confirm.title'), primary: true, disabled: write.busy || write.blocked || loading || chartLoading || !!failed, onClick: submit },
        { label: label('compta:money.close'), onClick: onClose },
      ]}
    >
      {failed ? <ErrorState error={failed.error ?? new ApiFailure(0, 'network')} onRetry={() => void failed.refetch()} /> : loading ? <Loading rows={4} /> : (
        <div className="o-money">
          <Row labelKey="accueil:expenses.confirm.total" id={field('total')}>
            <input id={field('total')} className="o-field__input" dir="ltr" inputMode="decimal" value={total} onChange={(x) => setTotal(x.target.value)} />
            {said('total')}
          </Row>
          <Row labelKey="accueil:expenses.confirm.vat" id={field('vat')}>
            <input id={field('vat')} className="o-field__input" dir="ltr" inputMode="decimal" value={vat} aria-describedby={field('vat-hint')} onChange={(x) => setVat(x.target.value)} />
            <div id={field('vat-hint')} className="o-field__hint">{t('expenses.confirm.vatHint')}</div>
            {said('vat')}
          </Row>
          <Row labelKey="accueil:expenses.confirm.date" id={field('date')}>
            <DateInput id={field('date')} value={date} onChange={setDate} required formatHint />
            {said('date')}
          </Row>
          {tills.length === 0 ? <p>{t('expenses.confirm.noTill')}</p> : (
            <Row labelKey="accueil:expenses.confirm.paidFrom" id={field('from')}>
              <select id={field('from')} className="o-field__input" value={from ?? ''} aria-describedby={paidAsUsual ? field('from-usual') : undefined} onChange={(x) => setPaidFrom(x.target.value === 'cash' ? 'cash' : 'bank')}>
                {!from && <option value="">{t('expenses.confirm.choose')}</option>}
                <option value="cash">{t('expenses.confirm.cash')}</option>
                <option value="bank">{t('expenses.confirm.bank')}</option>
              </select>
              {paidAsUsual && <div id={field('from-usual')} className="o-field__hint">{usual(usualPaid.times)}</div>}
              {said('from')}
            </Row>
          )}
          {from === 'cash' && (
            <Row labelKey="compta:money.register.register" id={field('till')}>
              <select id={field('till')} className="o-field__input" value={till?.id ?? ''} onChange={(x) => setRegister(x.target.value)}>
                {!till && <option value="">{label('compta:money.register.chooseRegister')}</option>}
                {tills.map((r) => <option key={r.id} value={r.id}>{tillText(r)}</option>)}
              </select>
              {said('till')}
            </Row>
          )}
          {from === 'bank' && banks.banks.length > 1 && (
            <Row labelKey="compta:money.register.bankAccount" id={field('bank')}>
              <select id={field('bank')} className="o-field__input" value={bankId ?? ''} onChange={(x) => setBank(x.target.value)}>
                {!bankId && <option value="">{label('compta:money.register.chooseBankAccount')}</option>}
                {banks.banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </select>
              {said('bank')}
            </Row>
          )}
          <Row labelKey="accueil:expenses.confirm.category" id={field('category')}>
            <select id={field('category')} className="o-field__input" value={chosen} aria-describedby={usualCategory && chosen === usualCategory.id ? field('category-usual') : undefined} onChange={(x) => { setCategory(x.target.value); setAccount(''); setRecoverable(''); }}>
              {accounting ? !chosen && <option value="">{t('expenses.confirm.choose')}</option> : <option value="">{t('expenses.confirm.noCategory')}</option>}
              {listed.map((c) => (
                <option key={c.id} value={c.id}>{accounting && !c.hasAccount ? t('expenses.confirm.toLink', { name: c.name }) : c.name}</option>
              ))}
              {(!accounting || canLink) && <option value={NEW}>{t('expenses.confirm.newCategory')}</option>}
            </select>
            {usualCategory && chosen === usualCategory.id && <div id={field('category-usual')} className="o-field__hint">{usual(usualCategory.times)}</div>}
            {said('category')}
          </Row>
          {chosen === NEW && (
            <Row labelKey="accueil:expenses.confirm.categoryName" id={field('name')}>
              <input id={field('name')} className="o-field__input" maxLength={80} value={name} onChange={(x) => setName(x.target.value)} />
              {accounting && twin?.hasAccount && <div className="o-field__hint" role="status">{t('expenses.confirm.sameName')}</div>}
              {said('name')}
            </Row>
          )}
          {needsAccount && !canLink && <p role="status">{t('expenses.missing.noAccount')}</p>}
          {needsAccount && canLink && (chartLoading ? <Loading rows={1} /> : (
            <>
              <Row labelKey="accueil:expenses.confirm.account" id={field('account')}>
                <input id={field('account')} className="o-field__input" dir="ltr" list={field('chart')} autoComplete="off" value={account} aria-describedby={field('account-hint')} onChange={(x) => setAccount(x.target.value)} />
                <datalist id={field('chart')}>
                  {accounts.map((a) => <option key={a.id} value={accountText(a)} />)}
                </datalist>
                <div id={field('account-hint')} className="o-field__hint">{t('expenses.confirm.accountHint')}</div>
                {said('account')}
              </Row>
              <Row labelKey="accueil:expenses.confirm.recoverable" id={field('recoverable')}>
                <select id={field('recoverable')} className="o-field__input" value={recoverable} aria-describedby={field('recoverable-hint')} onChange={(x) => setRecoverable(x.target.value)}>
                  {!recoverable && <option value="">{t('expenses.confirm.choose')}</option>}
                  <option value="yes">{t('expenses.confirm.yes')}</option>
                  <option value="no">{t('expenses.confirm.no')}</option>
                </select>
                <div id={field('recoverable-hint')} className="o-field__hint">{t('expenses.confirm.recoverableHint')}</div>
                {said('recoverable')}
              </Row>
            </>
          ))}
          {write.busy && <p role="status">{label('compta:money.working')}</p>}
          <div ref={answer}><RefusalLine refusal={write.refusal} /></div>
        </div>
      )}
    </Dialog>
  );
}
