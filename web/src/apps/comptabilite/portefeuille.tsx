// Comptabilité › Clients › Portefeuille (M-C-80, Mosaid): the cheques and LCN by "date d'encaissement convenue"
// (the agreed cashing day, never a guarantee), from instruments.list. Filters: À déposer cette semaine · En retard ·
// Impayés (one at a time: the op takes one `due`), Fournisseurs (direction out, drawn only with
// supplier_payments.view). The op answers the whole set for that input; search and sort are cut in the page.
// Kanban: one column per state. A card opens its payment (Paiements / Paiements fournisseurs). Nothing is summed in
// the web: the totals by status above the list are the server's (instruments.totals), with the panel filters
// (status, bank, amount, day ranges, bank account: portefeuille-filters.tsx) and the Excel/CSV export.
import { instrumentsList, type OpInput, type OpOutput } from '@erp/contract';
import type { KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { NewChequeDialog } from './cheque.new';
import { PortfolioHeader, statusKey, usePortfolioExtra } from './portefeuille-filters';
import { Shape } from '../../mosaid/Shape';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { defineLocalList, localPage, type BadgeTone } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import { activeFilters, type SearchDef } from '../../views/search/model';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { ViewControlPanel } from '../../views/ViewControlPanel';
import type { Status } from '../../mosaid/Shape';
import { defineKanban } from '../../views/kanban/types';
import type { LabelKey } from '../registry';
import { showStubs } from '../../views/replica';

const k = (s: string) => `compta:portefeuille.${s}` as LabelKey;
export type Instrument = OpOutput<typeof instrumentsList>[number];
type InstrumentStatus = Instrument['status'];

/** The pill of an instrument's state (portfolio words: En portefeuille, Déposé, Encaissé, Impayé, Annulé). */
export const INSTRUMENT_STATUS: Record<InstrumentStatus, { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  recorded: { tone: 'info', s: 'draft', labelKey: k('status.recorded') },
  deposited: { tone: 'info', s: 'info', labelKey: k('status.deposited') },
  cleared: { tone: 'success', s: 'ok', labelKey: k('status.cleared') },
  bounced: { tone: 'danger', s: 'danger', labelKey: k('status.bounced') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: k('status.cancelled') },
  // 1485: handed on to a supplier (no longer in the portfolio)
  endorsed: { tone: 'neutral', s: 'info', labelKey: k('status.endorsed') },
};
const badgeOf = (r: Instrument) => ({ ...INSTRUMENT_STATUS[r.status], labelKey: statusKey(r.status, r.direction) });
/** The kanban's columns, in the life of a cheque. */
export const BOARD_STATES: readonly InstrumentStatus[] = ['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed'];

export const PORTFOLIO_SEARCH: SearchDef = {
  filters: [
    { id: 'week', labelKey: k('filters.week'), group: 1, exclusive: true },
    { id: 'late', labelKey: k('filters.late'), group: 1, exclusive: true },
    { id: 'bounced', labelKey: k('filters.bounced'), group: 1, exclusive: true },
    { id: 'suppliers', labelKey: k('filters.suppliers'), group: 2, needs: ['supplier_payments.view'] },
  ],
  groupBys: [],
  searchFields: [
    { id: 'partner', labelKey: k('search.partner') },
    { id: 'number', labelKey: k('search.number') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

/**
 * The op input of the filters in force (pure). Fournisseurs = money out, only with supplier_payments.view
 * (without it the filter is not drawn and a hand-typed one is ignored); one due filter at a time.
 */
export function portfolioInput(filters: readonly string[], granted: ReadonlySet<string>): { direction: 'in' | 'out'; due?: 'week' | 'late' | 'bounced' } {
  const out = filters.includes('suppliers') && granted.has('supplier_payments.view');
  const due = (['week', 'late', 'bounced'] as const).find((f) => filters.includes(f)) ?? null;
  return { direction: out ? 'out' : 'in', ...(due ? { due } : {}) };
}

function usePortfolioInput() {
  const a = useAction();
  const granted = usePermissions();
  const extra = usePortfolioExtra();
  return { ...portfolioInput(activeFilters(PORTFOLIO_SEARCH, a.state), granted), ...extra };
}

/** Totals by status, filters, export and alerts above the list and the board (portefeuille-filters.tsx). */
function PortfolioBanner() {
  return <PortfolioHeader listInput={usePortfolioInput()} />;
}

const methodLabel = (m: Instrument['method']) => i18n.t(`money.method.${m}`, { ns: 'compta' });
const isLate = (r: Instrument) => r.daysLate !== null && r.daysLate > 0;
/** "N jours de retard" for a pending instrument past its day; else nothing. */
export const lateText = (r: Instrument) => (isLate(r) ? i18n.t('portefeuille.lateDays', { ns: 'compta', count: r.daysLate! }) : null);
/** Where a row / card leads: its payment, in or out. */
export const paymentPath = (r: Instrument) => `/a/comptabilite/${r.direction === 'in' ? 'paiements' : 'paiements-fournisseurs'}/${encodeURIComponent(r.paymentId)}`;

export const PORTEFEUILLE_LIST = defineLocalList<typeof instrumentsList, Instrument>({
  op: instrumentsList,
  key: 'compta.portefeuille.list',
  phoneOrder: ['partner', 'amount', 'status', 'dueDate', 'method', 'number', 'bank', 'late', 'slip', 'paidOn'],
  rowId: (r) => r.paymentId,
  columns: [
    { id: 'dueDate', labelKey: k('columns.dueDate'), widget: 'date', value: (r) => r.dueDate, sort: 'due', width: 150, strong: true, danger: isLate },
    { id: 'method', labelKey: k('columns.method'), widget: 'text', value: (r) => methodLabel(r.method), width: 90 },
    { id: 'number', labelKey: k('columns.number'), widget: 'text', value: (r) => r.instrumentNumber, width: 120 },
    { id: 'partner', labelKey: k('columns.partner'), widget: 'text', value: (r) => r.partnerName, sort: 'partner', grow: true },
    { id: 'bank', labelKey: k('columns.bank'), widget: 'text', value: (r) => r.bankName, optional: 'show', width: 150 },
    { id: 'paidOn', labelKey: k('columns.paidOn'), widget: 'date', value: (r) => r.paidOn, optional: 'hide', width: 110 },
    { id: 'late', labelKey: k('columns.late'), widget: 'text', value: lateText, optional: 'show', width: 140, danger: isLate },
    { id: 'slip', labelKey: k('columns.slip'), widget: 'text', value: (r) => r.bankDepositNumber, optional: 'show', width: 130 },
    { id: 'amount', labelKey: k('columns.amount'), widget: 'money', value: (r) => r.amountCentimes, sort: 'amount', width: 121, emphasis: true },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: badgeOf, width: 130 },
  ],
  search: PORTFOLIO_SEARCH,
  sortFields: ['due', 'amount', 'partner'],
  defaultSort: { field: 'due', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createDialog: NewChequeDialog,
  createNeeds: ['cheques.prepare', 'supplier_payments.view'],
  banner: PortfolioBanner,
  rowPath: paymentPath,
  useInput: usePortfolioInput,
  page: (all, q) =>
    localPage(all, q, {
      search: { partner: (r) => r.partnerName, number: (r) => r.instrumentNumber ?? '' },
      // the server's order (by due day) breaks ties; the day itself sorts as text (YYYY-MM-DD)
      sort: { due: (r) => r.dueDate, amount: (r) => r.amountCentimes, partner: (r) => r.partnerName },
    }),
});

/** The instruments of each board column, in the server's order (pure). Empty cancelled / endorsed column: not drawn. */
export function boardColumns(rows: readonly Instrument[]): { state: InstrumentStatus; rows: Instrument[] }[] {
  return BOARD_STATES.map((state) => ({ state, rows: rows.filter((r) => r.status === state) })).filter((c) => (c.state !== 'cancelled' && c.state !== 'endorsed') || c.rows.length > 0);
}

function Card({ r }: { r: Instrument }) {
  const label = useLabel();
  const navigate = useNavigate();
  const open = () => void navigate(paymentPath(r));
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  };
  const badge = badgeOf(r);
  const late = lateText(r);
  return (
    <article className="o-kanban__card" role="button" tabIndex={0} onClick={open} onKeyDown={keys} aria-label={`${r.partnerName} ${r.instrumentNumber ?? ''}`}>
      <div className="o-kanban__line">
        <span className="o-kanban__title" title={r.partnerName}>{r.partnerName}</span>
        <span className="o-kanban__amount">
          <Money centimes={r.amountCentimes} />
        </span>
      </div>
      <div className="o-kanban__line">
        <span className="o-kanban__sub">
          <span dir="ltr">
            {[`${methodLabel(r.method)} ${r.instrumentNumber ?? ''}`.trim(), formatDateValue(r.dueDate)].join(' · ')}
          </span>
        </span>
      </div>
      <div className="o-kanban__line o-kanban__line--end">
        <span className="o-kanban__sub" data-danger={late ? true : undefined}>
          {late ?? r.bankDepositNumber ?? ''}
        </span>
        <span className="o-badge o-kanban__badge" data-tone={badge.tone} data-s={badge.s}>
          <Shape s={badge.s} />
          {label(badge.labelKey)}
        </span>
      </div>
    </article>
  );
}

/** M-C-80 kanban: one column per state, the same op input and search as the list. */
export function PortfolioBoard() {
  const label = useLabel();
  const a = useAction();
  const input = usePortfolioInput();
  const q = useOp(instrumentsList, input as OpInput<typeof instrumentsList>, { keepPrevious: true });
  const search = a.state.search.find((s) => PORTFOLIO_SEARCH.searchFields.some((f) => f.id === s.field)) ?? null;
  const rows = q.data
    ? localPage(q.data, { filters: [], groupBy: null, search, sort: { field: 'due', dir: 'asc' }, offset: 0, limit: q.data.length }, {
        search: { partner: (r) => r.partnerName, number: (r) => r.instrumentNumber ?? '' },
        sort: {},
      }).rows
    : [];
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (rows.length === 0) body = <Empty help={label(k('board.empty'))} />;
  else
    body = (
      <div className="o-kanban o-kanban--grouped" aria-busy={q.isPlaceholderData || undefined}>
        {boardColumns(rows).map((c) => (
          <section key={c.state} className="o-kanban__column" aria-label={label(statusKey(c.state, input.direction))}>
            <header className="o-kanban__column-head">
              <span className="o-kanban__column-title">{label(statusKey(c.state, input.direction))}</span>
              <span className="o-kanban__column-count">{c.rows.length}</span>
            </header>
            {c.rows.map((r) => (
              <Card key={r.paymentId} r={r} />
            ))}
          </section>
        ))}
      </div>
    );
  return (
    <div className="o-view o-kanban-view">
      <ViewControlPanel search={PORTFOLIO_SEARCH} prefsKey={PORTEFEUILLE_LIST.key} showNew={!showStubs()} />
      <PortfolioBanner />
      <div className="o-content o-kanban-content">{body}</div>
    </div>
  );
}

export const PORTEFEUILLE_KANBAN = defineKanban({
  list: PORTEFEUILLE_LIST,
  title: (r: Instrument) => r.partnerName,
  subtitle: (r: Instrument) => r.instrumentNumber ?? '',
  board: PortfolioBoard,
});
