// Comptabilité › Tableau de bord (catalogue comptabilite.md C-01): the journal cards in two columns. Backed by
// accounting.dashboard (one call). Each section is null when the person may not see it: then its card is not
// drawn (never a 0). Sales card: drafts to validate, unpaid, late (count + server sum), each a link to the
// customer invoices with that filter; bills card: to validate (+ unpaid / late with supplier_payments.view);
// cash / bank cards: cash position and weekly balances. Live bank connection and POS are replica-only.
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { accountingDashboard, cashBankBalanceSet, cashMove, cashRegisters, cashSetDefaultRegister, parseMoney as parseSignedMoney, type OpOutput } from '@erp/contract';
import { lazy, Suspense, useId, useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { grants } from '../permissions';
import { i18n, withArabic } from '../../i18n';
import { Money } from '../../i18n/Money';
import { formatBigIntMoney } from '../../i18n/format';
import { usePlan } from '../../plan/context';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { Dropdown } from '../../views/Dropdown';
import { DateInput } from '../../views/form/DateInput';
import { ArrowRightIcon } from '../../views/icons';
import { ClockIcon } from '../../views/icons-shell';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { COMPTABILITE, grantsAction, planLockedToken, type LabelKey } from '../registry';
import { RefusalLine, todayIso, useActiveBankAccounts, useMoneyWrite } from './money';
import { canImportBill } from '../inbox/app';
import { InvoiceGaps } from './invoice-gaps';
import './comptabilite.css';
import '../../views/bureau/bureau.css';
import './dashboard.css';

type Dashboard = OpOutput<typeof accountingDashboard>;
const NewInvoiceDialog = lazy(() => withArabic(import('../ventes/factures.new')).then(m => ({ default: m.NewInvoiceDialog })));
const k = (s: string) => `compta:dashboard.${s}` as LabelKey;
const mk = (s: string) => `compta:money.${s}` as LabelKey;
const BASE = '/a/comptabilite';

export interface StatLine {
  id: string;
  /** Already translated ("3 Factures à valider"). */
  text: string;
  centimes: number | null;
  to?: string;
  warning?: boolean;
  stub?: boolean;
}

export type DashboardDialogAction = 'bankBalance' | 'defaultRegister' | 'cashDeposit' | 'invoice' | 'gaps';

export interface Card {
  id: string;
  titleKey: LabelKey;
  to?: string;
  accent?: boolean;
  primary: { labelKey: LabelKey; to?: string; action?: DashboardDialogAction; stub?: boolean } | null;
  links: { id: string; labelKey: LabelKey; to?: string; action?: DashboardDialogAction; stub?: boolean }[];
  /** A muted line under the title (Odoo: the journal's e-mail alias; stub). */
  subStub?: boolean;
  stats: StatLine[];
  due?: NonNullable<Dashboard['charts']>['sales'];
  positions?: NonNullable<Dashboard['charts']>['positions'];
  chart: 'bars' | 'line' | null;
  stub?: boolean;
}

const count = (key: string, n: number) => i18n.t(`dashboard.${key}` as 'dashboard.title', { ns: 'compta', count: n });

/**
 * The cards of the sections the server sent (null section = no card), in the reference's order. Pure: the
 * figures are the server's; links carry the list filter that shows the same documents.
 */
export function dashboardCards(d: Dashboard, granted: ReadonlySet<string>, fullPlan = true): Card[] {
  const cards: Card[] = [];
  if (d.sales) {
    cards.push({
      id: 'sales',
      titleKey: k('sales'),
      to: `${BASE}/factures`,
      accent: true,
      primary: grants(granted, ['sales.view', 'sales.manage', 'partners.view'])
        ? { labelKey: k('newInvoice'), action: 'invoice' } : null,
      links: grants(granted, ['sales.view', 'payments.view', 'numbering.view'])
        ? [{ id: 'gaps', labelKey: k('sequenceGaps'), action: 'gaps' }] : [],
      stats: [
        { id: 'draft', text: count('toValidate', d.sales.draft.count), centimes: d.sales.draft.centimes, to: `${BASE}/factures?f=draft` },
        { id: 'unpaid', text: count('unpaid', d.sales.unpaid.count), centimes: d.sales.unpaid.centimes, to: `${BASE}/factures?f=unpaid` },
        { id: 'overdue', text: count('overdue', d.sales.overdue.count), centimes: d.sales.overdue.centimes, to: `${BASE}/factures?f=overdue` },
      ],
      chart: 'bars', due: d.charts?.sales,
    });
  }
  if (d.bills) {
    const b = d.bills;
    cards.push({
      id: 'bills',
      titleKey: k('bills'),
      to: `${BASE}/factures-fournisseurs`,
      accent: true,
      primary: canImportBill(granted)
        ? { labelKey: k('upload'), to: '/a/inbox/boite?upload=bill' } : null,
      // "Créer manuellement": a bill typed by hand (bills.propose, purchases.draft), "sans pièce" until a file is attached
      links: grants(granted, ['purchases.draft']) ? [{ id: 'manual', labelKey: k('createManually'), to: `${BASE}/factures-fournisseurs/new` }] : [],
      subStub: true,
      stats: [
        { id: 'toValidate', text: count('toValidate', b.toValidate.count), centimes: b.toValidate.centimes, to: `${BASE}/factures-fournisseurs?f=proposed,needs_check` },
        ...(b.unpaid ? [{ id: 'unpaid', text: count('billsUnpaid', b.unpaid.count), centimes: b.unpaid.centimes, to: `${BASE}/factures-fournisseurs?f=unpaid` }] : []),
        ...(b.overdue ? [{ id: 'overdue', text: count('billsOverdue', b.overdue.count), centimes: b.overdue.centimes, to: `${BASE}/factures-fournisseurs?f=overdue` }] : []),
      ],
      chart: 'bars', due: d.charts?.bills,
    });
  }
  if (grants(granted, ['ledger.view', 'ledger.post_manual'])) {
    cards.push({
      id: 'misc', titleKey: k('misc'), to: `${BASE}/journal-cgnc?journal=OD`,
      primary: fullPlan ? { labelKey: k('newEntry'), to: `${BASE}/journal-cgnc?new=OD` } : null,
      links: [], stats: [], chart: null,
    });
  }
  if (d.cash) {
    const c = d.cash;
    const canManageCash = grants(granted, ['cash.manage']);
    const canViewBank = grants(granted, ['bank.view']);
    cards.push({
      id: 'bank',
      titleKey: k('bank'),
      to: canViewBank ? `${BASE}/rapprocher` : canManageCash ? `${BASE}/comptes-bancaires` : undefined,
      primary: canManageCash
        ? { labelKey: k(c.bankCentimes !== null ? 'updateBankBalance' : 'setBankBalance'), action: 'bankBalance' }
        : { labelKey: k('connectBank'), stub: true },
      links: [
        ...(canViewBank ? [{ id: 'reconcile', labelKey: k('reconcileLink'), to: `${BASE}/rapprocher` }] : []),
        ...(canManageCash ? [{ id: 'accounts', labelKey: k('bankAccountsLink'), to: `${BASE}/comptes-bancaires` }] : []),
        ...(!granted.has(planLockedToken('pro')) && grants(granted, ['payments.view'])
          ? [{ id: 'portefeuille', labelKey: 'compta:menu.portefeuille' as LabelKey, to: `${BASE}/portefeuille` }]
          : []),
        ...(!granted.has(planLockedToken('pro')) && grants(granted, ['supplier_payments.view'])
          ? [{ id: 'chequesEmis', labelKey: 'compta:menu.cheques-emis' as LabelKey, to: `${BASE}/cheques-emis` }]
          : []),
        ...(grants(granted, ['supplier_payments.view'])
          ? [{ id: 'carnets', labelKey: 'compta:menu.carnets' as LabelKey, to: `${BASE}/carnets` }]
          : []),
        ...(canViewBank && grants(granted, ['bank.import']) ? [
          { id: 'newTx', labelKey: k('newTransaction'), to: `${BASE}/rapprocher?entry=manual` },
          { id: 'import', labelKey: k('importFile'), to: `${BASE}/rapprocher?entry=file` },
        ] : []),
      ],
      // the last bank balance typed or reconciled statement closing balance (none: no line, never 0)
      stats: [
        ...(c.bankCentimes !== null ? [{ id: 'bank', text: i18n.t('dashboard.bankBalance', { ns: 'compta', date: c.bankAsOf ? formatDateValue(c.bankAsOf) : '' }), centimes: c.bankCentimes }] : []),
        ...(c.bankAccounts ?? []).map((a) => ({
          id: a.id, text: a.name + ' · ' + (a.asOf ? formatDateValue(a.asOf) : i18n.t('dashboard.noClosing', { ns: 'compta' })),
          centimes: a.closingCentimes,
        })),
      ],
      chart: 'line', positions: d.charts?.positions,
    });
    cards.push({
      id: 'cash',
      titleKey: k('cash'),
      primary: canManageCash ? { labelKey: k('defaultRegister'), action: 'defaultRegister' } : null,
      links: canManageCash ? [{ id: 'cashDeposit', labelKey: k('cashDeposit'), action: 'cashDeposit' }] : [],
      stats: [{ id: 'cash', text: i18n.t('dashboard.cashBalance', { ns: 'compta' }), centimes: c.cashCentimes }],
      chart: 'line', positions: d.charts?.positions,
    });
  }
  cards.push({ id: 'pos', titleKey: k('pos'), primary: { labelKey: k('newEntry'), stub: true }, links: [], stats: [], chart: null, stub: true });
  return cards;
}

/** Odoo's card menu toggle (vertical ellipsis), a glyph not a word. */
const MENU_GLYPH = '⋮';

const BUCKETS = ['due', 'lastWeek', 'thisWeek', 'nextWeek', 'week2', 'notDue'] as const;

const duePeriods = ['earlier', 'lastWeek', 'thisWeek', 'nextWeek', 'week2', 'later', 'undated'] as const;

function PositionChart({ positions, bank }: { positions: NonNullable<Card['positions']>; bank: boolean }) {
  const label = useLabel();
  const points = positions.flatMap((p, index) => {
    const amount = bank ? p.bankCentimes : p.cashCentimes;
    return amount === null ? [] : [{ index, date: p.asOf, source: bank ? p.bankAsOf : null, amount: BigInt(amount) }];
  });
  // A single observation carried forward is not evidence of a trend.
  if (points.length < 2 || (bank && new Set(points.map(p => p.source)).size < 2)) return null;
  const low = points.reduce((v, p) => p.amount < v ? p.amount : v, points[0]!.amount);
  const high = points.reduce((v, p) => p.amount > v ? p.amount : v, points[0]!.amount);
  const coords = points.map(p => ({
    ...p, x: 5 + p.index * 290 / (positions.length - 1),
    y: high === low ? 30 : 55 - Number((p.amount - low) * 500n / (high - low)) / 10,
  }));
  return (
    <figure className="o-jcard__history">
      <figcaption>{label(k('weeklyBalance'))}</figcaption>
      <svg aria-hidden="true" viewBox="0 0 300 60" preserveAspectRatio="none">
        {coords.map((p, i) => {
          const prev = coords[i - 1];
          return (
            <g key={p.date}>
              {prev && p.index === prev.index + 1 && (
                <line x1={prev.x} y1={prev.y} x2={p.x} y2={p.y} stroke="currentColor" strokeWidth="2" />
              )}
              <circle cx={p.x} cy={p.y} r="3" fill="currentColor" />
            </g>
          );
        })}
      </svg>
      <details>
        <summary>{label(k('balanceDetails'))}</summary>
        <dl>
          {points.map(p => (
            <div key={p.date}>
              <dt>
                <bdi dir="ltr">{formatDateValue(p.date)}</bdi>
                {p.source && p.source !== p.date && (
                  <small>{i18n.t('dashboard.bankBalance', { ns: 'compta', date: formatDateValue(p.source) })}</small>
                )}
              </dt>
              <dd><bdi dir="ltr">{formatBigIntMoney(p.amount)}</bdi></dd>
            </div>
          ))}
        </dl>
      </details>
    </figure>
  );
}

function DueChart({ values }: { values: NonNullable<Card['due']> }) {
  const label = useLabel();
  const amounts = duePeriods.map(period => ({ period, amount: BigInt(values[period]) })).filter(row => row.amount > 0n);
  if (!amounts.length) return null;
  const maximum = amounts.reduce((max, row) => row.amount > max ? row.amount : max, 0n);
  return (
    <figure className="o-jcard__due">
      <figcaption>{label(k('dueChart'))}</figcaption>
      <dl>
        {amounts.map(({ period, amount }) => (
          <div key={period} data-past={period === 'earlier' || period === 'lastWeek' || undefined}>
            <dt>{label(k(`buckets.${period}`))}</dt>
            <dd><bdi dir="ltr">{formatBigIntMoney(amount)}</bdi></dd>
            <svg aria-hidden="true" viewBox="0 0 1000 1" preserveAspectRatio="none">
              <rect width={Number(amount * 1000n / maximum)} height="1" />
            </svg>
          </div>
        ))}
      </dl>
    </figure>
  );
}

function BankBalanceDialog({ initialCentimes, onClose }: { initialCentimes: number | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const bankAccounts = useActiveBankAccounts();
  const [bankAccountId, setBankAccountId] = useState<string | null>(null);
  const [asOf, setAsOf] = useState<string | null>(todayIso());
  const [amount, setAmount] = useState(initialCentimes !== null ? moneyInput(initialCentimes) : '');
  const [invalid, setInvalid] = useState<'amount' | 'paidOn' | 'bankAccount' | null>(null);
  const showBankPicker = bankAccounts.banks.length > 1;
  const selectedBankId = bankAccountId ?? bankAccounts.defaultBankId ?? null;

  function submit() {
    const parsed = parseSignedMoney(amount);
    if (showBankPicker && !selectedBankId) return setInvalid('bankAccount');
    if (!parsed.ok) return setInvalid('amount');
    if (!asOf) return setInvalid('paidOn');
    setInvalid(null);
    void w.run(
      (clientEventId) =>
        client.callOp(cashBankBalanceSet, {
          clientEventId,
          asOf,
          amountCentimes: parsed.centimes,
          ...(showBankPicker && selectedBankId ? { bankAccountId: selectedBankId } : {}),
        }),
      onClose,
      k('bankBalanceDialog.saved'),
    );
  }

  return (
    <Dialog
      title={label(k('bankBalanceDialog.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? mk('retry') : k('bankBalanceDialog.save')), primary: true, disabled: w.busy || w.blocked, onClick: submit },
        { label: label(mk('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        {showBankPicker && (
          <div className="o-field o-money__row">
            <label className="o-field__label" htmlFor={`${ids}-ba`}>
              {label(k('bankBalanceDialog.bankAccount'))}
            </label>
            <select
              id={`${ids}-ba`}
              className="o-field__input"
              aria-invalid={invalid === 'bankAccount' || undefined}
              value={selectedBankId ?? ''}
              onChange={(e) => setBankAccountId(e.target.value || null)}
            >
              {!bankAccounts.defaultBankId && <option value="">{label(k('bankBalanceDialog.chooseBankAccount'))}</option>}
              {bankAccounts.banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="o-field o-money__row">
          <label className="o-field__label" htmlFor={`${ids}-d`}>
            {label(k('bankBalanceDialog.date'))}
          </label>
          <DateInput id={`${ids}-d`} value={asOf} onChange={setAsOf} invalid={invalid === 'paidOn'} required />
        </div>
        <div className="o-field o-money__row">
          <label className="o-field__label" htmlFor={`${ids}-a`}>
            {label(k('bankBalanceDialog.amount'))}
          </label>
          <input
            id={`${ids}-a`}
            className="o-field__input"
            inputMode="decimal"
            aria-invalid={invalid === 'amount' || undefined}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>
        {invalid && (
          <p className="o-money__refusal" role="alert">
            {label(mk(`invalid.${invalid}`))}
          </p>
        )}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function CashDepositDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const registersQuery = useOp(cashRegisters, {});
  const activeRegisters = (registersQuery.data ?? []).filter((r) => r.active);
  const defaultRegisterId = activeRegisters.find((r) => r.isDefault)?.id ?? (activeRegisters.length === 1 ? activeRegisters[0]?.id : null) ?? null;
  const bankAccounts = useActiveBankAccounts();
  const showBankPicker = bankAccounts.banks.length > 1;
  const [registerId, setRegisterId] = useState<string | null>(null);
  const [bankAccountId, setBankAccountId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [occurredOn, setOccurredOn] = useState<string | null>(todayIso());
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState<'register' | 'bankAccount' | 'amount' | 'paidOn' | null>(null);
  const selectedRegisterId = registerId ?? defaultRegisterId;
  const selectedBankId = bankAccountId ?? bankAccounts.defaultBankId ?? null;

  function submit() {
    const cents = parseMoney(amount);
    if (!selectedRegisterId) return setInvalid('register');
    if (showBankPicker && !selectedBankId) return setInvalid('bankAccount');
    if (cents === null || cents < 1) return setInvalid('amount');
    if (!occurredOn) return setInvalid('paidOn');
    setInvalid(null);
    const cleanNote = note.trim() ? note.trim() : null;
    void w.run(
      (clientEventId) =>
        client.callOp(cashMove, {
          clientEventId,
          registerId: selectedRegisterId,
          kind: 'to_bank',
          amountCentimes: cents,
          occurredOn,
          note: cleanNote,
          ...(showBankPicker && selectedBankId ? { bankAccountId: selectedBankId } : {}),
        }),
      onClose,
      k('cashDepositDialog.saved'),
    );
  }

  return (
    <Dialog
      title={label(k('cashDepositDialog.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? mk('retry') : k('cashDepositDialog.save')), primary: true, disabled: w.busy || w.blocked || activeRegisters.length === 0, onClick: submit },
        { label: label(mk('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        {registersQuery.isPending ? (
          <Loading rows={1} />
        ) : registersQuery.error ? (
          <ErrorState error={registersQuery.error} onRetry={() => void registersQuery.refetch()} />
        ) : activeRegisters.length === 0 ? (
          <p>{label(k('noRegisters'))}</p>
        ) : (
          <>
            <div className="o-field o-money__row">
              <label className="o-field__label" htmlFor={`${ids}-r`}>
                {label(k('cashDepositDialog.register'))}
              </label>
              <select
                id={`${ids}-r`}
                className="o-field__input"
                aria-invalid={invalid === 'register' || undefined}
                value={selectedRegisterId ?? ''}
                onChange={(e) => setRegisterId(e.target.value || null)}
              >
                {!defaultRegisterId && <option value="">{label(mk('register.chooseRegister'))}</option>}
                {activeRegisters.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            {showBankPicker && (
              <div className="o-field o-money__row">
                <label className="o-field__label" htmlFor={`${ids}-ba`}>
                  {label(k('cashDepositDialog.bankAccount'))}
                </label>
                <select
                  id={`${ids}-ba`}
                  className="o-field__input"
                  aria-invalid={invalid === 'bankAccount' || undefined}
                  value={selectedBankId ?? ''}
                  onChange={(e) => setBankAccountId(e.target.value || null)}
                >
                  {!bankAccounts.defaultBankId && <option value="">{label(k('bankBalanceDialog.chooseBankAccount'))}</option>}
                  {bankAccounts.banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="o-field o-money__row">
              <label className="o-field__label" htmlFor={`${ids}-a`}>
                {label(k('cashDepositDialog.amount'))}
              </label>
              <input
                id={`${ids}-a`}
                className="o-field__input"
                inputMode="decimal"
                aria-invalid={invalid === 'amount' || undefined}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
            <div className="o-field o-money__row">
              <label className="o-field__label" htmlFor={`${ids}-d`}>
                {label(k('cashDepositDialog.date'))}
              </label>
              <DateInput id={`${ids}-d`} value={occurredOn} onChange={setOccurredOn} invalid={invalid === 'paidOn'} required />
            </div>
            <div className="o-field o-money__row">
              <label className="o-field__label" htmlFor={`${ids}-n`}>
                {label(k('cashDepositDialog.note'))}
              </label>
              <input id={`${ids}-n`} className="o-field__input" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </>
        )}
        {invalid && (
          <p className="o-money__refusal" role="alert">
            {label(mk(`invalid.${invalid}`))}
          </p>
        )}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function DefaultRegisterDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const q = useOp(cashRegisters, {});
  const active = (q.data ?? []).filter((r) => r.active);
  const [choice, setChoice] = useState<string | null>(null);
  const selected = choice ?? active.find((r) => r.isDefault)?.id ?? '';
  const w = useMoneyWrite();
  return <Dialog title={label(k('defaultRegister'))} onClose={onClose} buttons={[
    { label: label(k('bankBalanceDialog.save')), primary: true, disabled: !selected || w.busy || w.blocked,
      onClick: () => void w.run((clientEventId) => client.callOp(cashSetDefaultRegister, { clientEventId, registerId: selected }), onClose) },
    { label: label(mk('cancel')), onClick: onClose },
  ]}>
    {q.isPending ? <Loading rows={1} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      : !active.length ? <p>{label(k('noRegisters'))}</p>
      : <label>{label(mk('register.register'))}
        <select className="o-field__input" value={selected} onChange={(e) => setChoice(e.target.value)}>
          <option value="">{label(mk('register.chooseRegister'))}</option>
          {active.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>}
    <RefusalLine refusal={w.refusal} />
  </Dialog>;
}

function JournalIcon({ id }: { id: string }) {
  // One visual cue per journal. The heading supplies its accessible name.
  const outline = id === 'sales' ? 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4'
    : id === 'bills' ? 'M4 8h16l-1 13H5zM8 10V7a4 4 0 0 1 8 0v3'
    : id === 'bank' ? 'm3 8 9-5 9 5H3Zm3 4v5m6-5v5m6-5v5M3 21h18'
    : 'M3 7h18v12H3zM4 7l13-4v4M16 11h5v4h-5a2 2 0 0 1 0-4Z';
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={outline} /></svg>;
}

function JournalStat({ stat: s, stubs, featured }: { stat: StatLine; stubs: boolean; featured: boolean }) {
  const amount = s.centimes !== null && (
    <span className="o-jcard__amount">
      <Money centimes={s.centimes} />
    </span>
  );
  if (s.to && !stubs) {
    return (
      <li className="o-jcard__stat" data-stat={s.id} data-featured={featured || undefined}>
        <Link className="o-jcard__link o-jcard__destination" to={s.to}>
          <span className="o-jcard__label">
            {s.id === 'overdue' && <ClockIcon />}
            <span>{s.text}</span>
          </span>
          {amount}
        </Link>
      </li>
    );
  }
  return (
    <li className="o-jcard__stat" data-stat={s.id} data-featured={featured || undefined}>
      {s.to ? (
        <Link className="o-jcard__link" to={s.to}>{s.text}</Link>
      ) : (
        <span className="o-jcard__link" data-warning={s.warning || undefined} aria-disabled={s.stub || undefined}>
          {s.text}
        </span>
      )}
      {amount}
    </li>
  );
}

const journalShortcuts: Record<string, readonly string[]> = {
  sales: ['balance-clients', 'paiements', 'avoirs', 'releve-client'],
  bills: ['balance-fournisseurs', 'paiements-fournisseurs', 'remboursements', 'factures-hors-delai'],
  bank: ['remises', 'lettres-banque', 'tresorerie-previsionnelle', 'alertes-finance'],
  cash: ['tresorerie-previsionnelle', 'alertes-finance'],
  misc: ['grand-livre-cgnc', 'balance-cgnc', 'cloture-periode'],
};

function JournalMenu({ card }: { card: Card }) {
  const label = useLabel();
  const granted = usePermissions();
  const links = (journalShortcuts[card.id] ?? []).flatMap(id => {
    const destination = COMPTABILITE.actions[id];
    return destination && !destination.replicaOnly && grantsAction(granted, destination)
      ? [{ id, text: label(destination.titleKey) }] : [];
  });
  if (!links.length) return null;
  return (
    <Dropdown align="end" buttonClassName="o-btn o-btn--secondary o-jcard__more" menuClassName="o-menu"
      label={i18n.t('dashboard.actions', { ns: 'compta', journal: label(card.titleKey) })}
      button={<span aria-hidden="true">{MENU_GLYPH}</span>}>
      {close => links.map(({ id, text }) => (
        <Link key={id} role="menuitem" className="o-menu__item" to={`${BASE}/${id}`} onClick={() => close()}>{text}</Link>
      ))}
    </Dropdown>
  );
}

function CardView({ card, onAction }: { card: Card; onAction: (action: DashboardDialogAction) => void }) {
  const label = useLabel();
  const stubs = showStubs();
  const shown = <T extends { stub?: boolean }>(x: T) => !x.stub || stubs;
  const stats = card.stats.filter(shown);
  const featured = stubs ? undefined : stats.find(s => s.id === 'unpaid') ?? stats[0];
  const ordered = featured ? [featured, ...stats.filter(s => s !== featured)] : stats;
  return (
    <article data-journal={card.id} className="o-jcard" data-accent={card.accent || undefined} aria-labelledby={`jcard-${card.id}`}>
      <div className="o-jcard__head">
        {!stubs && <span className="o-jcard__icon"><JournalIcon id={card.id} /></span>}
        {card.to ? (
          <Link id={`jcard-${card.id}`} className="o-jcard__title" to={card.to}>
            {label(card.titleKey)}{!stubs && <ArrowRightIcon />}
          </Link>
        ) : (
          <span id={`jcard-${card.id}`} className="o-jcard__title">
            {label(card.titleKey)}
          </span>
        )}
        {stubs ? (
          <span className="o-jcard__menu" aria-disabled="true">{MENU_GLYPH}</span>
        ) : <JournalMenu card={card} />}
      </div>
      {card.subStub && stubs && <div className="o-jcard__sub" aria-hidden="true" />}
      <div className="o-jcard__body">
        <div className="o-jcard__left">
          {card.primary && shown(card.primary) && (
            card.primary.to ? (
              <Link className={stubs ? 'o-btn o-btn--primary o-jcard__btn' : 'o-btn o-btn--secondary o-jcard__btn'} to={card.primary.to}>
                {label(card.primary.labelKey)}
              </Link>
            ) : card.primary.action ? (
              <button type="button" className={stubs ? 'o-btn o-btn--primary o-jcard__btn' : 'o-btn o-btn--secondary o-jcard__btn'} onClick={() => onAction(card.primary!.action!)}>
                {label(card.primary.labelKey)}
              </button>
            ) : (
              <button type="button" className={stubs ? 'o-btn o-btn--primary o-jcard__btn' : 'o-btn o-btn--secondary o-jcard__btn'} aria-disabled={card.primary.stub || undefined}>
                {label(card.primary.labelKey)}
              </button>
            )
          )}
          {card.links.filter(shown).map((l) =>
            l.to ? (
              <Link key={l.id} className={!stubs && l.id === 'manual' ? 'o-btn o-btn--secondary o-jcard__btn' : 'o-jcard__link'} to={l.to}>
                {label(l.labelKey)}
              </Link>
            ) : l.action ? (
              <button key={l.id} type="button" className="o-jcard__link o-link" onClick={() => onAction(l.action!)}>
                {label(l.labelKey)}
              </button>
            ) : (
              <span key={l.id} className="o-jcard__link" aria-disabled="true">
                {label(l.labelKey)}
              </span>
            ),
          )}
        </div>
        {card.id === 'bank' && !stubs && !stats.some(s => s.id === 'bank') && (
          <p className="o-jcard__hint">
            {label(k(card.primary?.action === 'bankBalance' ? 'bankMissingManage' : 'bankMissing'))}
          </p>
        )}
        <ul className="o-jcard__stats">
          {ordered.map((s) => (
            <JournalStat key={s.id} stat={s} stubs={stubs} featured={s === featured} />
          ))}
        </ul>
      </div>
      {!stubs && card.due && <DueChart values={card.due} />}
      {!stubs && card.positions && <PositionChart positions={card.positions} bank={card.id === 'bank'} />}
      {card.chart && stubs && (
        <div className="o-jcard__chart" data-kind={card.chart} aria-hidden="true">
          {card.chart === 'bars' &&
            BUCKETS.map((b) => (
              <span key={b} className="o-jcard__bucket">
                {label(k(`buckets.${b}`))}
              </span>
            ))}
        </div>
      )}
    </article>
  );
}

export function ComptaDashboard() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const plan = usePlan();
  const q = useOp(accountingDashboard, { includeCharts: true });
  const [dialog, setDialog] = useState<DashboardDialogAction | null>(null);
  const body = () => {
    if (q.isPending) return showStubs() ? <Loading rows={4} /> : (
      <div className="o-jdash" aria-busy="true">
        {['a', 'b', 'c', 'd'].map(id => <div key={id} className="o-jcard"><Loading rows={3} /></div>)}
      </div>
    );
    if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    const cards = dashboardCards(q.data, granted, plan?.access === 'full').filter((c) => !c.stub || showStubs());
    if (!cards.some((c) => !c.stub)) return <Empty help={label(k('empty'))} />;
    return (
      <div className="o-jdash">
        {cards.map((c) => (
          <CardView key={c.id} card={c} onAction={setDialog} />
        ))}
      </div>
    );
  };
  return (
    <div className="o-jdash-view" data-bureau={showStubs() ? undefined : 'accounts'}>
      {showStubs() ? <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} /> : (
        <header className="o-jdash-header">
          <h1>{label('compta:menu.tableau-de-bord')}</h1>
          {grants(granted, ['collection.view']) && (
            <Link to={`${BASE}/relances`} className="o-btn o-btn--primary">{label('compta:menu.relances')}<ArrowRightIcon /></Link>
          )}
        </header>
      )}
      <div className="o-content o-jdash-content">{body()}</div>
      {dialog === 'gaps' && <InvoiceGaps onClose={() => setDialog(null)} />}
      {dialog === 'invoice' && (
        <Suspense fallback={<Loading />}>
          <NewInvoiceDialog onClose={() => setDialog(null)} invoicePath={`${BASE}/factures`} />
        </Suspense>
      )}
      {dialog === 'defaultRegister' && <DefaultRegisterDialog onClose={() => setDialog(null)} />}
      {dialog === 'bankBalance' && <BankBalanceDialog initialCentimes={q.data?.cash?.bankCentimes ?? null} onClose={() => setDialog(null)} />}
      {dialog === 'cashDeposit' && <CashDepositDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
