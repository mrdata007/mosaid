// Comptabilité › Tableau de bord (catalogue comptabilite.md C-01): the journal cards in two columns. Backed by
// accounting.dashboard (one call). Each section is null when the person may not see it: then its card is not
// drawn (never a 0). Sales card: drafts to validate, unpaid, late (count + server sum), each a link to the
// customer invoices with that filter; bills card: to validate (+ unpaid / late with supplier_payments.view);
// cash / bank cards: the cash position (a bank balance only when one was typed). Bank connection,
// the Point de vente card and the bar / line charts are stubs of the replica build (gaps C-01).
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { accountingDashboard, cashBankBalanceSet, cashMove, cashRegisters, cashSetDefaultRegister, parseMoney as parseSignedMoney, type OpOutput } from '@erp/contract';
import { lazy, Suspense, useId, useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { grants } from '../permissions';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { usePlan } from '../../plan/context';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { ClockIcon } from '../../views/icons-shell';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { planLockedToken, type LabelKey } from '../registry';
import { RefusalLine, todayIso, useActiveBankAccounts, useMoneyWrite } from './money';
import { canImportBill } from '../inbox/app';
import { InvoiceGaps } from './invoice-gaps';
import './comptabilite.css';
import './dashboard.css';

type Dashboard = OpOutput<typeof accountingDashboard>;
const NewInvoiceDialog = lazy(() => import('../ventes/factures.new').then(m => ({ default: m.NewInvoiceDialog })));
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
      chart: 'bars',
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
      chart: 'bars',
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
      chart: 'line',
    });
    cards.push({
      id: 'cash',
      titleKey: k('cash'),
      primary: canManageCash ? { labelKey: k('defaultRegister'), action: 'defaultRegister' } : null,
      links: canManageCash ? [{ id: 'cashDeposit', labelKey: k('cashDeposit'), action: 'cashDeposit' }] : [],
      stats: [{ id: 'cash', text: i18n.t('dashboard.cashBalance', { ns: 'compta' }), centimes: c.cashCentimes }],
      chart: 'line',
    });
  }
  cards.push({ id: 'pos', titleKey: k('pos'), primary: { labelKey: k('newEntry'), stub: true }, links: [], stats: [], chart: null, stub: true });
  return cards;
}

/** Odoo's card menu toggle (vertical ellipsis), a glyph not a word. */
const MENU_GLYPH = '⋮';

const BUCKETS = ['due', 'lastWeek', 'thisWeek', 'nextWeek', 'week2', 'notDue'] as const;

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

function JournalStat({ stat: s, stubs }: { stat: StatLine; stubs: boolean }) {
  const amount = s.centimes !== null && (
    <span className="o-jcard__amount">
      <Money centimes={s.centimes} />
    </span>
  );
  if (s.to && !stubs) {
    return (
      <li className="o-jcard__stat" data-stat={s.id}>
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
    <li className="o-jcard__stat" data-stat={s.id}>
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

function CardView({ card, onAction }: { card: Card; onAction: (action: DashboardDialogAction) => void }) {
  const label = useLabel();
  const stubs = showStubs();
  const shown = <T extends { stub?: boolean }>(x: T) => !x.stub || stubs;
  return (
    <article className="o-jcard" data-accent={card.accent || undefined} aria-labelledby={`jcard-${card.id}`}>
      <div className="o-jcard__head">
        {card.to ? (
          <Link id={`jcard-${card.id}`} className="o-jcard__title" to={card.to}>
            {label(card.titleKey)}
          </Link>
        ) : (
          <span id={`jcard-${card.id}`} className="o-jcard__title">
            {label(card.titleKey)}
          </span>
        )}
        {stubs && (
          <span className="o-jcard__menu" aria-disabled="true">
            {MENU_GLYPH}
          </span>
        )}
      </div>
      {card.subStub && stubs && <div className="o-jcard__sub" aria-hidden="true" />}
      <div className="o-jcard__body">
        <div className="o-jcard__left">
          {card.primary && shown(card.primary) && (
            card.primary.to ? (
              <Link className="o-btn o-btn--primary o-jcard__btn" to={card.primary.to}>
                {label(card.primary.labelKey)}
              </Link>
            ) : card.primary.action ? (
              <button type="button" className="o-btn o-btn--primary o-jcard__btn" onClick={() => onAction(card.primary!.action!)}>
                {label(card.primary.labelKey)}
              </button>
            ) : (
              <button type="button" className="o-btn o-btn--primary o-jcard__btn" aria-disabled={card.primary.stub || undefined}>
                {label(card.primary.labelKey)}
              </button>
            )
          )}
          {card.links.filter(shown).map((l) =>
            l.to ? (
              <Link key={l.id} className="o-jcard__link" to={l.to}>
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
        {card.id === 'bank' && !card.stats.length && !stubs && <p className="o-jcard__hint">{label(k('bankMissing'))}</p>}
        <ul className="o-jcard__stats">
          {card.stats.filter(shown).map((s) => (
            <JournalStat key={s.id} stat={s} stubs={stubs} />
          ))}
        </ul>
      </div>
      {card.chart && stubs && (
        // the reference's chart strip: no per-week figures in the database (gaps C-01), drawn empty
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
  const q = useOp(accountingDashboard, {});
  const [dialog, setDialog] = useState<DashboardDialogAction | null>(null);
  const body = () => {
    if (q.isPending) return <Loading rows={4} />;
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
    <div className="o-jdash-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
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
