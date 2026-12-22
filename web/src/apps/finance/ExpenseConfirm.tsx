// Confirmer la dépense (1595, REVIEW STOP: money): the person checks what the receipt says (total, VAT, date), says whether
// the cash box or the bank paid it and picks its category; then expenses.confirm numbers it and takes the money. Nothing is
// chosen silently: cash box or bank is asked when the receipt does not say. With the books on, a category without a ledger
// account cannot be confirmed (expense_category_account_required): who holds ledger.view + ledger.setup picks the account
// here, once per category (ledger.rule_save, PIN); the others are told who can. Creating the category and linking it can be
// repeated safely, so a refusal after them only asks to confirm again. Amounts are typed or the server's, never computed.
import { cashRegisters, expensesCategories, expensesConfirm, expensesCreateCategory, ledgerAccounts, ledgerRuleSave, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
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
import type { Expense } from './Expenses';

/** The category select's "new one" choice (never an id). */
const NEW = 'new';

type Missing = 'total' | 'vat' | 'vatTooHigh' | 'date' | 'future' | 'paidFrom' | 'till' | 'bankAccount' | 'category' | 'name' | 'account' | 'noAccount';
/** The field each message sits under. That field takes the focus: the form is longer than a phone's screen. */
const FIELD: Record<Missing, string> = {
  total: 'total', vat: 'vat', vatTooHigh: 'vat', date: 'date', future: 'date', paidFrom: 'from', till: 'till', bankAccount: 'bank',
  category: 'category', noAccount: 'category', name: 'name', account: 'account',
};
type Account = OpOutput<typeof ledgerAccounts>[number];
const accountText = (a: Pick<Account, 'code' | 'name'>) => `${a.code} ${a.name}`;
/** A cash box with what it holds: an expense above it is refused (insufficient_cash). */
const tillText = (r: OpOutput<typeof cashRegisters>[number]) => `${r.name} · ${formatMoney(r.balanceCentimes)}`;

/** The accounts an expense may go to (pure): active, not a group, class 6 (charges) or 2 (assets), as save_ledger_rule asks. */
export const expenseAccounts = (all: readonly Account[]) => all.filter((a) => a.active && !a.isGroup && /^[26]/.test(a.code));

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

  const [total, setTotal] = useState(e.totalCentimes === null ? '' : moneyInput(e.totalCentimes));
  const [vat, setVat] = useState(e.vatCentimes === null ? '' : moneyInput(e.vatCentimes));
  const [date, setDate] = useState(e.expenseDate);
  const [paidFrom, setPaidFrom] = useState<'cash' | 'bank' | null>(e.paidFrom);
  const [register, setRegister] = useState(e.cashRegisterId);
  const [bank, setBank] = useState<string | null>(null);
  const [category, setCategory] = useState(e.categoryId ?? '');
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  const [missing, setMissing] = useState<Missing | null>(null);

  const tills = (registers.data ?? []).filter((r) => r.active);
  const from = tills.length === 0 ? 'bank' : paidFrom;
  const till = tills.find((r) => r.id === register) ?? tills.find((r) => r.isDefault) ?? (tills.length === 1 ? tills[0] : undefined);
  const bankId = bank ?? banks.defaultBankId;

  const accounting = categories.data?.accounting ?? false;
  const known = categories.data?.categories.find((c) => c.id === category);
  const chosen = category === NEW ? NEW : (known?.id ?? '');
  const needsAccount = accounting && (chosen === NEW || known?.hasAccount === false);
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
    return null;
  }

  function submit() {
    const first = firstMissing();
    setMissing(first);
    if (first) {
      const input = document.getElementById(field(FIELD[first]));
      input?.focus();
      input?.scrollIntoView?.({ block: 'center' });
      return;
    }
    void write.run(async (clientEventId) => {
      try {
        const categoryId = chosen === NEW ? (await client.callOp(expensesCreateCategory, { name })).id : chosen || null;
        if (needsAccount) await client.callOp(ledgerRuleSave, { key: 'expense_default', scopeType: 'expense_category', scopeId: categoryId, vatRateBp: null, accountId: picked!.id, vatDeductible: true });
        await client.callOp(expensesConfirm, {
          clientEventId,
          expenseId: e.id,
          fields: {
            totalCentimes: parseMoney(total)!,
            vatCentimes: parseMoney(vat)!,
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
  const loading = (mayCash && registers.isPending) || categories.isPending;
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
              <select id={field('from')} className="o-field__input" value={from ?? ''} onChange={(x) => setPaidFrom(x.target.value === 'cash' ? 'cash' : 'bank')}>
                {!from && <option value="">{t('expenses.confirm.choose')}</option>}
                <option value="cash">{t('expenses.confirm.cash')}</option>
                <option value="bank">{t('expenses.confirm.bank')}</option>
              </select>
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
            <select id={field('category')} className="o-field__input" value={chosen} onChange={(x) => { setCategory(x.target.value); setAccount(''); }}>
              {accounting ? !chosen && <option value="">{t('expenses.confirm.choose')}</option> : <option value="">{t('expenses.confirm.noCategory')}</option>}
              {(categories.data?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>{accounting && !c.hasAccount ? t('expenses.confirm.toLink', { name: c.name }) : c.name}</option>
              ))}
              {(!accounting || canLink) && <option value={NEW}>{t('expenses.confirm.newCategory')}</option>}
            </select>
            {said('category')}
          </Row>
          {chosen === NEW && (
            <Row labelKey="accueil:expenses.confirm.categoryName" id={field('name')}>
              <input id={field('name')} className="o-field__input" maxLength={80} value={name} onChange={(x) => setName(x.target.value)} />
              {said('name')}
            </Row>
          )}
          {needsAccount && !canLink && <p role="status">{t('expenses.missing.noAccount')}</p>}
          {needsAccount && canLink && (chartLoading ? <Loading rows={1} /> : (
            <Row labelKey="accueil:expenses.confirm.account" id={field('account')}>
              <input id={field('account')} className="o-field__input" dir="ltr" list={field('chart')} autoComplete="off" value={account} aria-describedby={field('account-hint')} onChange={(x) => setAccount(x.target.value)} />
              <datalist id={field('chart')}>
                {accounts.map((a) => <option key={a.id} value={accountText(a)} />)}
              </datalist>
              <div id={field('account-hint')} className="o-field__hint">{t('expenses.confirm.accountHint')}</div>
              {said('account')}
            </Row>
          ))}
          {write.busy && <p role="status">{label('compta:money.working')}</p>}
          <div ref={answer}><RefusalLine refusal={write.refusal} /></div>
        </div>
      )}
    </Dialog>
  );
}
