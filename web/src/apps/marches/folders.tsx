// Marchés › Dossiers (1627): one folder per client contract or project, with everything that belongs to it.
// The list: state, value, money received, expenses, result, items made, for all the folders found. A folder: Vue d'ensemble,
// Dépenses, Produits fabriqués, Factures et encaissements, Notes. One set of figures: a folder is a project, so the same invoices,
// payments and expenses as everywhere else in Mosaid. A figure the person has no right to see is left out, never shown as 0.
import {
  expensesGet,
  marcheFoldersArchive,
  marcheFoldersClients,
  marcheFoldersExpenses,
  marcheFoldersFile,
  marcheFoldersGet,
  marcheFoldersInvoices,
  marcheFoldersList,
  marcheFoldersProductRemove,
  marcheFoldersProducts,
  marcheFoldersSetStatus,
  type OpOutput,
} from '@erp/contract';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { i18n, withArabic } from '../../i18n';
import { formatNumber } from '../../i18n/format';
import { daysFromToday } from '../../lib/calendarDay';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { Dropdown } from '../../views/Dropdown';
import { DateInput } from '../../views/form/DateInput';
import { dateText } from '../../views/form/parse';
import { Pager } from '../../views/Pager';
import { openPdf } from '../../views/preview/pdf';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { RegisterPaymentDialog } from '../comptabilite/money';
import { ExpenseConfirm } from '../finance/ExpenseConfirm';
import { receiptUrl } from '../finance/Expenses';
import { usePaused } from '../items-pick';
import { grants } from '../permissions';
import { NewInvoiceDialog, type InvoiceFolder } from '../ventes/factures.new';
import { Bars, Card, dirhams, ltr, money, Table, Tile, Tiles, type Col } from './analyse-full';
import { BillDialog, ExpenseDialog, fk, FolderDialog, FolderRefusal, ft, LinkDialog, PickInvoiceDialog, ProductDialog, StatusDialog } from './folders-dialogs';
import { FILTER_KEYS, FOLDER_TABS, folderPath, FOLDERS_PATH, folderTab, listAsk, PAGE_SIZE, PAYMENTS, SORTS, STATUSES, type Folder, type FolderInvoice, type FolderProduct, type FolderRow, type FolderTab } from './folders-logic';
import { RowActions } from './row-actions';
import { useWrite } from './ui';

// notes, activities, followers (1631)
const Chatter = lazy(() => withArabic(import('../../views/chatter/Chatter')).then((m) => ({ default: m.Chatter })));

type Tone = 'green' | 'orange' | 'red' | 'grey' | undefined;
type ExpenseRow = OpOutput<typeof marcheFoldersExpenses>['rows'][number];
type PaymentRow = NonNullable<OpOutput<typeof marcheFoldersInvoices>['payments']>[number];

const NONE = '—';
const day = (d: string | null) => (d ? <bdi dir="ltr">{dateText(d)}</bdi> : NONE);
const amount = (c: number | null) => (c === null ? NONE : money(c));
/** In the list only: whole dirhams, so that all the columns fit. The folder has the exact figures. */
const whole = (c: number | null) => (c === null ? NONE : dirhams(c));
const qtyText = (n: string | number) => formatNumber(Number(n), { maximumFractionDigits: 3 });
const pctText = (bp: number) => ltr(`${formatNumber(bp / 100, { maximumFractionDigits: 1 })} %`);
const Chip = ({ tone, children }: { tone?: Tone; children: ReactNode }) => (
  <span className="o-mp-chip" data-tone={tone}>
    {children}
  </span>
);
const STATUS_TONE: Record<FolderRow['status'], Tone> = { draft: 'grey', in_progress: undefined, completed: 'green', cancelled: 'red' };
const StatusChip = ({ status }: { status: FolderRow['status'] }) => <Chip tone={STATUS_TONE[status]}>{ft(`status.${status}`)}</Chip>;
const Result = ({ centimes, bp }: { centimes: number | null; bp: number | null }) =>
  centimes === null ? (
    <>{NONE}</>
  ) : (
    <span className="o-mp-folder__result" data-loss={centimes < 0 || undefined}>
      {dirhams(centimes)}
      {bp !== null && <span className="o-mp-hint">{pctText(bp)}</span>}
    </span>
  );

/** The page's frame: the trail on top, then its content. */
function Page({ crumbs, end, children, bar, list }: { crumbs: Crumb[]; end?: ReactNode; bar?: ReactNode; list?: boolean; children: ReactNode }) {
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} end={end} />
      {bar}
      <div className="o-content o-mp-folder" data-list={list || undefined}>{children}</div>
    </div>
  );
}

export function FoldersPage() {
  const [params] = useSearchParams();
  const id = params.get('id');
  return id ? <FolderPage key={id} id={id} /> : <FolderListPage />;
}

// ---- the list -----------------------------------------------------------------------------------------------

function FolderListPage() {
  const a = useAction();
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  const codes = usePermissions();
  const seesPayments = grants(codes, ['sales.view', 'payments.view']);
  const ask = listAsk(params, seesPayments);
  const q = useOp(marcheFoldersList, ask, { keepPrevious: true });
  const clients = useOp(marcheFoldersClients, {});
  const [creating, setCreating] = useState(false);
  // phone only: the filters wait behind their button, so the folders are the first thing on the screen
  const [unfolded, setUnfolded] = useState(() => FILTER_KEYS.some((k) => k !== 'q' && params.get(k)));
  const [, setNav] = useSearchParams();
  const set = (key: string, value: string | null) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value) next.set(key, value);
        else next.delete(key);
        if (key !== 'page') next.delete('page');
        return next;
      },
      { replace: true },
    );
  const [text, setText] = useState(params.get('q') ?? '');
  const paused = usePaused(text.trim(), 300);
  const inUrl = params.get('q') ?? '';
  useEffect(() => {
    if (paused !== inUrl) set('q', paused || null);
    // only a pause in the typing writes the address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);
  const filtered = FILTER_KEYS.some((k) => params.get(k));
  const clear = () => {
    setText('');
    setParams(new URLSearchParams(), { replace: true });
  };
  const caption = (name: string) => <span className="o-mp-folder__label">{ft(name)}</span>;
  const pick = (key: string, name: string, all: readonly string[], texts: (v: string) => string, none: string | null) => (
    <label className={none === null ? 'o-mp-folder__extra' : undefined}>
      {none === null ? ft(name) : caption(name)}
      <select className="o-field__input" value={params.get(key) ?? (none === null ? all[0] : '')} onChange={(e) => set(key, none === null && e.target.value === all[0] ? null : e.target.value || null)}>
        {none !== null && <option value="">{none}</option>}
        {all.map((v) => (
          <option key={v} value={v}>
            {texts(v)}
          </option>
        ))}
      </select>
    </label>
  );
  const d = q.data;
  const figures = (k: keyof FolderRow['figures']) => d?.rows.some((r) => r.figures[k] !== null) ?? false;
  const cols: Col<FolderRow>[] = [
    {
      key: 'title',
      strong: true,
      head: ft('list.folder'),
      cell: (r) => (
        <span className="o-mp-folder__name">
          <Link className="o-link" to={folderPath(r.id)}>
            <bdi>{r.title}</bdi>
          </Link>
          <span className="o-mp-hint">
            {r.code && <bdi dir="ltr">{r.code}</bdi>}
            {r.code && r.customerName && ' · '}
            {r.customerName && <bdi>{r.customerName}</bdi>}
          </span>
        </span>
      ),
    },
    { key: 'end', head: ft('list.end'), cell: (r) => day(r.endOn) },
    { key: 'value', head: ft('kpi.value'), num: true, strong: true, cell: (r) => whole(r.valueCentimes) },
    ...(figures('receivedCentimes') ? [{ key: 'received', head: ft('kpi.received'), num: true, cell: (r: FolderRow) => whole(r.figures.receivedCentimes) }] : []),
    ...(figures('costCentimes') ? [{ key: 'cost', head: ft('kpi.cost'), num: true, cell: (r: FolderRow) => whole(r.figures.costCentimes) }] : []),
    ...(figures('resultCentimes') ? [{ key: 'result', head: ft('kpi.result'), num: true, cell: (r: FolderRow) => <Result centimes={r.figures.resultCentimes} bp={r.figures.resultBp} /> }] : []),
    { key: 'made', head: ft('kpi.made'), num: true, cell: (r) => qtyText(r.figures.itemsMade) },
    {
      key: 'status',
      head: ft('list.status'),
      cell: (r) => (
        <span className="o-mp-folder__chips">
          <StatusChip status={r.status} />
          {r.late && <Chip tone="red">{ft('late')}</Chip>}
          {r.figures.payment === 'overdue' && <Chip tone="red">{ft('payment.overdue')}</Chip>}
        </span>
      ),
    },
  ];
  return (
    <Page
      list
      crumbs={[{ label: label(a.action.titleKey) }]}
      end={
        d?.canCreate ? (
          <button type="button" className="o-btn o-btn--primary" onClick={() => setCreating(true)}>
            {label(fk('form.new'))}
          </button>
        ) : undefined
      }
    >
      <div className="o-mp-folder__filters" data-folded={!unfolded || undefined}>
        <label className="o-mp-folder__search">
          {caption('search')}
          <input type="search" className="o-field__input" maxLength={100} placeholder={ft('list.searchHint')} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="button" className="o-btn o-btn--secondary o-mp-folder__unfold" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
          {ft('list.filters')}
        </button>
        {pick('etat', 'list.status', STATUSES, (v) => ft(`status.${v}`), ft('list.allStatuses'))}
        {seesPayments && pick('paiement', 'list.payment', PAYMENTS, (v) => ft(`payment.${v}`), ft('list.allPayments'))}
        <label>
          {caption('list.client')}
          <select className="o-field__input" value={ask.customerId ?? ''} onChange={(e) => set('client', e.target.value || null)}>
            <option value="">{ft('list.allClients')}</option>
            {(clients.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="o-mp-folder__extra">
          {ft('list.from')}
          <DateInput id="folders-from" value={ask.from ?? null} onChange={(v) => set('du', v)} />
        </label>
        <label className="o-mp-folder__extra">
          {ft('list.to')}
          <DateInput id="folders-to" value={ask.to ?? null} onChange={(v) => set('au', v)} />
        </label>
        {pick('tri', 'list.sort', SORTS, (v) => ft(`sort.${v}`), null)}
        <label className="o-mp-folder__check o-mp-folder__extra">
          <input type="checkbox" checked={ask.archived} onChange={(e) => set('archives', e.target.checked ? '1' : null)} />
          {ft('list.archived')}
        </label>
        {filtered && (
          <button type="button" className="o-btn o-btn--link" onClick={clear}>
            {ft('list.clear')}
          </button>
        )}
      </div>
      {q.isPending ? (
        <Loading rows={6} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : d!.total === 0 ? (
        filtered ? (
          <Empty title={ft('list.noneFound')} help={ft('list.noneFoundHelp')} action={{ label: ft('list.clear'), onClick: clear }} />
        ) : (
          <Empty title={ft(ask.archived ? 'list.noArchive' : 'list.none')} help={ask.archived ? undefined : ft('list.noneHelp')} {...(d!.canCreate && !ask.archived ? { action: { label: ft('form.new'), onClick: () => setCreating(true) } } : {})} />
        )
      ) : (
        <>
          <Tiles label={ft('list.totals')}>
            <Tile label={ft('list.count')} value={formatNumber(d!.total)} />
            <Tile label={ft('kpi.value')} value={dirhams(d!.totals.valueCentimes)} note={d!.totals.withoutValue > 0 ? ft('list.withoutValue', { count: d!.totals.withoutValue }) : undefined} />
            {d!.totals.billedCentimes !== null && <Tile label={ft('kpi.billed')} value={dirhams(d!.totals.billedCentimes)} />}
            {d!.totals.receivedCentimes !== null && <Tile label={ft('kpi.received')} value={dirhams(d!.totals.receivedCentimes)} />}
            {d!.totals.owedCentimes !== null && (
              <Tile label={ft('kpi.owed')} value={dirhams(d!.totals.owedCentimes)} {...(d!.totals.overdueCentimes ? { note: ft('kpi.overdue', { amount: dirhams(d!.totals.overdueCentimes) }), tone: 'red' as const } : {})} />
            )}
          </Tiles>
          <Table title={label(a.action.titleKey)} cols={cols} rows={d!.rows} id={(r) => r.id} first={PAGE_SIZE} />
          {figures('resultCentimes') && <p className="o-mp-hint">{ft('list.resultNote')}</p>}
          <Pager page={ask.offset / PAGE_SIZE + 1} pageSize={PAGE_SIZE} total={d!.total} onPage={(p) => set('page', p === 1 ? null : String(p))} />
        </>
      )}
      {creating && <FolderDialog folder={null} onClose={() => setCreating(false)} onSaved={(id) => (setCreating(false), setNav(new URLSearchParams({ id })))} />}
    </Page>
  );
}

// ---- a folder -----------------------------------------------------------------------------------------------

type Open =
  | { is: 'edit' }
  | { is: 'status'; status: 'completed' | 'cancelled' | 'in_progress' }
  | { is: 'expense' }
  | { is: 'confirm'; id: string }
  | { is: 'product'; product: FolderProduct | null }
  | { is: 'link'; kind: 'invoice' | 'cost' | 'run' }
  | { is: 'bill' }
  | { is: 'invoice'; from: InvoiceFolder }
  | { is: 'pickPaid' }
  | { is: 'pay'; invoice: FolderInvoice };

/** The usual "Confirmer la dépense" window, on the expense read afresh. */
function ConfirmExpense({ id, onClose }: { id: string; onClose: () => void }) {
  const label = useLabel();
  const q = useOp(expensesGet, { id });
  if (q.data) return <ExpenseConfirm e={q.data} onClose={onClose} />;
  return (
    <Dialog title={label(fk('expense.confirm'))} onClose={onClose} buttons={[{ label: label(fk('close')), onClick: onClose }]}>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Loading rows={3} />}
    </Dialog>
  );
}

function FolderPage({ id }: { id: string }) {
  const a = useAction();
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const codes = usePermissions();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Open | null>(null);
  const q = useOp(marcheFoldersGet, { folderId: id });
  const seesInvoices = grants(codes, ['sales.view']);
  const invoices = useOp(marcheFoldersInvoices, { folderId: id }, { enabled: seesInvoices });
  const root: Crumb = { label: label(a.action.titleKey), to: FOLDERS_PATH };
  if (q.isPending || q.isError) {
    return (
      <Page crumbs={[root, { label: NONE }]}>{q.isError ? <ErrorState back={FOLDERS_PATH} error={q.error} onRetry={() => void q.refetch()} /> : <Loading rows={8} />}</Page>
    );
  }
  const f = q.data;
  const tabs = FOLDER_TABS.filter((t) => (t === 'depenses' ? grants(codes, ['costs.view']) : t === 'factures' ? seesInvoices : true));
  const asked = folderTab(params.get('tab'));
  const tab = tabs.includes(asked) ? asked : 'resume';
  const go = (t: FolderTab) => setParams({ id, ...(t === 'resume' ? {} : { tab: t }) }, { replace: true });
  const close = () => setOpen(null);
  const start = () => void w.run(() => client.callOp(marcheFoldersSetStatus, { folderId: id, status: 'in_progress', reason: null }), () => {}, fk('status.done.in_progress'));
  const archive = (archived: boolean) => void w.run(() => client.callOp(marcheFoldersArchive, { folderId: id, archived }), () => {}, fk(archived ? 'archived' : 'unarchived'));
  const more: { key: string; text: string; on: () => void }[] = [
    ...(f.can.complete ? [{ key: 'completed', text: ft('status.do.completed'), on: () => setOpen({ is: 'status', status: 'completed' }) }] : []),
    ...(f.can.reopen ? [{ key: 'reopen', text: ft('status.do.in_progress'), on: () => setOpen({ is: 'status', status: 'in_progress' }) }] : []),
    ...(f.can.archive ? [{ key: 'archive', text: ft(f.archived ? 'unarchive' : 'archive'), on: () => archive(!f.archived) }] : []),
    ...(f.can.cancel ? [{ key: 'cancelled', text: ft('status.do.cancelled'), on: () => setOpen({ is: 'status', status: 'cancelled' }) }] : []),
  ];
  const left = f.status === 'in_progress' ? daysFromToday(f.endOn) : null;
  return (
    <Page
      crumbs={[root, { label: f.title }]}
      end={
        <div className="o-mp-buttons">
          {f.can.start && (
            <button type="button" className="o-btn o-btn--primary" disabled={w.busy} onClick={start}>
              {ft('status.start')}
            </button>
          )}
          {f.can.edit && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen({ is: 'edit' })}>
              {ft('form.edit')}
            </button>
          )}
          {more.length > 0 && (
            <Dropdown button={ft('more')} buttonClassName="o-btn o-btn--secondary" menuClassName="o-menu" align="end">
              {(shut) =>
                more.map((m) => (
                  <button key={m.key} type="button" role="menuitem" className="o-menu__item" onClick={() => (shut(), m.on())}>
                    {m.text}
                  </button>
                ))
              }
            </Dropdown>
          )}
        </div>
      }
      bar={
        <div className="o-mp-reco__toolbar">
          <div className="o-mp-reco__tabs" role="tablist" aria-label={ft('tabs.label')}>
            {tabs.map((t) => (
              <button key={t} type="button" role="tab" className="o-mp-reco__tab-btn" aria-selected={t === tab} onClick={() => go(t)}>
                {ft(`tabs.${t}`)}
              </button>
            ))}
          </div>
        </div>
      }
    >
      <div className="o-mp-folder__head">
        {f.code && <bdi dir="ltr">{f.code}</bdi>}
        {f.customerName && <bdi>{f.customerName}</bdi>}
        <StatusChip status={f.status} />
        {f.archived && <Chip tone="grey">{ft('isArchived')}</Chip>}
        {(f.startOn || f.endOn) && (
          <span>
            {f.startOn && f.endOn ? (
              <>
                {day(f.startOn)} {ft('until')} {day(f.endOn)}
              </>
            ) : (
              <>
                {ft(f.startOn ? 'startsOn' : 'endsOn')} {day(f.startOn ?? f.endOn)}
              </>
            )}
          </span>
        )}
        {left !== null && <Chip tone={left < 0 ? 'red' : left <= 15 ? 'orange' : 'grey'}>{left < 0 ? ft('daysLate', { count: -left }) : left === 0 ? ft('today') : ft('daysLeft', { count: left })}</Chip>}
      </div>
      <FolderRefusal error={w.error} />
      <div role="tabpanel" aria-label={ft(`tabs.${tab}`)}>
        {tab === 'resume' && <Overview f={f} go={go} tabs={tabs} />}
        {tab === 'depenses' && <Expenses f={f} open={setOpen} />}
        {tab === 'produits' && <Products f={f} open={setOpen} />}
        {tab === 'factures' && <Invoices f={f} q={invoices} open={setOpen} />}
        {tab === 'notes' && (
          <Suspense fallback={<Loading rows={3} />}>
            <Chatter record={{ recordType: 'marche_folder', recordId: id }} />
          </Suspense>
        )}
      </div>
      {open?.is === 'edit' && <FolderDialog folder={f} onClose={close} onSaved={close} />}
      {open?.is === 'status' && <StatusDialog folder={f} status={open.status} onClose={close} />}
      {open?.is === 'expense' && <ExpenseDialog folder={f} onClose={close} onAdded={(e) => setOpen(f.can.confirmExpense ? { is: 'confirm', id: e } : null)} />}
      {open?.is === 'confirm' && <ConfirmExpense id={open.id} onClose={close} />}
      {open?.is === 'product' && <ProductDialog folder={f} product={open.product} onClose={close} />}
      {open?.is === 'link' && <LinkDialog folder={f} kind={open.kind} onClose={close} />}
      {open?.is === 'bill' && <BillDialog folder={f} onClose={close} onNext={(from) => setOpen({ is: 'invoice', from })} />}
      {open?.is === 'invoice' && <NewInvoiceDialog folder={open.from} onClose={close} />}
      {open?.is === 'pickPaid' && <PickInvoiceDialog invoices={invoices.data?.invoices ?? []} onClose={close} onPick={(i) => setOpen({ is: 'pay', invoice: i })} />}
      {open?.is === 'pay' && (
        <RegisterPaymentDialog
          target={{ direction: 'in', partnerId: open.invoice.customerId, documentId: open.invoice.id, openCentimes: open.invoice.owedCentimes, partnerName: open.invoice.customerName, number: open.invoice.number }}
          onClose={close}
        />
      )}
    </Page>
  );
}

function Overview({ f, go, tabs }: { f: Folder; go: (t: FolderTab) => void; tabs: readonly FolderTab[] }) {
  const g = f.figures;
  const value = f.valueCentimes;
  const share = (c: number) => (value ? ft('kpi.ofValue', { pct: pctText(Math.round((c / value) * 10_000)) }) : undefined);
  const bars = [
    ...(value !== null ? [{ key: 'value', name: ft('kpi.value'), value, text: money(value) }] : []),
    ...(g.billedCentimes !== null ? [{ key: 'billed', name: ft('kpi.billed'), value: Math.max(0, g.billedCentimes), text: money(g.billedCentimes) }] : []),
    ...(g.receivedCentimes !== null ? [{ key: 'received', name: ft('kpi.received'), value: Math.max(0, g.receivedCentimes), text: money(g.receivedCentimes) }] : []),
  ];
  const kinds = (f.costKinds ?? []).filter((k) => k.centimes !== 0);
  return (
    <div className="o-mp-full">
      <Tiles label={ft('tabs.resume')}>
        <Tile label={ft('kpi.value')} value={amount(value)} note={value === null ? ft('kpi.noValue') : ft('ttc')} />
        {g.billedCentimes !== null && <Tile label={ft('kpi.billed')} value={money(g.billedCentimes)} note={g.draftCount ? ft('kpi.drafts', { count: g.draftCount, amount: money(g.draftCentimes ?? 0) }) : share(g.billedCentimes)} />}
        {g.receivedCentimes !== null && <Tile label={ft('kpi.received')} value={money(g.receivedCentimes)} note={share(g.receivedCentimes)} />}
        {g.owedCentimes !== null && (
          <Tile
            label={ft('kpi.owed')}
            value={money(g.owedCentimes)}
            {...(g.overdueCentimes ? { note: ft('kpi.overdue', { amount: money(g.overdueCentimes) }), tone: 'red' as const } : g.pendingCentimes ? { note: ft('kpi.pending', { amount: money(g.pendingCentimes) }) } : {})}
          />
        )}
        {g.costCentimes !== null && <Tile label={ft('kpi.cost')} value={money(g.costCentimes)} note={ft(g.basis)} />}
        {g.resultCentimes !== null && (
          <Tile label={ft('kpi.result')} value={money(g.resultCentimes)} note={g.resultBp === null ? ft('kpi.nothingReceived') : ft('kpi.margin', { pct: pctText(g.resultBp) })} {...(g.resultCentimes < 0 ? { tone: 'red' as const } : {})} />
        )}
        <Tile label={ft('kpi.made')} value={qtyText(g.itemsMade)} note={Number(g.itemsUnderWay) > 0 ? ft('kpi.underWay', { n: qtyText(g.itemsUnderWay) }) : undefined} />
      </Tiles>
      {g.resultCentimes !== null && g.receivedBasisCentimes !== null && g.costCentimes !== null && (
        <p className="o-mp-hint o-mp-folder__wide">{ft(`resultRule.${g.basis}`, { received: money(g.receivedBasisCentimes), cost: money(g.costCentimes), result: money(g.resultCentimes) })}</p>
      )}
      {bars.length > 1 && (
        <Card title={ft('progress')}>
          <Bars label={ft('progress')} bars={bars} />
        </Card>
      )}
      {f.costKinds && (
        <Card title={ft('byKind')}>
          {kinds.length === 0 ? <p className="o-mp-muted">{ft('expense.none')}</p> : <Bars label={ft('byKind')} bars={kinds.map((k) => ({ key: k.kind, name: ft(`kind.${k.kind}`), value: Math.max(0, k.centimes), text: money(k.centimes) }))} />}
          {tabs.includes('depenses') && (
            <button type="button" className="o-link o-mp-folder__see" onClick={() => go('depenses')}>
              {ft('seeExpenses')}
            </button>
          )}
        </Card>
      )}
      <Card title={ft('form.notes')}>{f.notes ? <p className="o-mp-folder__notes" dir="auto">{f.notes}</p> : <p className="o-mp-muted">{ft('noNotes')}</p>}</Card>
      {f.contractId && (
        <Card title={ft('contract.title')}>
          <p>{ft(f.contractCount > 1 ? 'contract.several' : 'contract.rule', { count: f.contractCount })}</p>
          <p className="o-mp-buttons">
            <Link className="o-link" to={`/a/marches/contrats/${f.contractId}`}>
              {ft('contract.open')}
            </Link>
            <Link className="o-link" to={`/a/marches/dossier?contract=${f.contractId}`}>
              {ft('contract.papers')}
            </Link>
          </p>
        </Card>
      )}
    </div>
  );
}

/** A tab's first button: solid, unless "Démarrer" in the page top is. */
const tabButton = (f: Folder) => `o-btn o-btn--${f.can.start ? 'secondary' : 'primary'}`;

/** The buttons above a tab's table. */
const Actions = ({ children }: { children: ReactNode }) => <div className="o-mp-buttons o-mp-folder__actions">{children}</div>;

/** "Retirer" in a row's menu: takes a record out of the folder. The refusal is shown once, above the table. */
function useUnlink(f: Folder) {
  const client = useApiClient();
  const w = useWrite();
  return {
    error: w.error,
    action: (kind: 'invoice' | 'expense' | 'supplier_invoice_line' | 'run', id: string) => ({
      label: ft('link.off'),
      disabled: w.busy,
      onSelect: () => void w.run(() => client.callOp(marcheFoldersFile, { folderId: f.id, kind, id, on: false }), () => {}, fk('link.offDone')),
    }),
  };
}

/** The row's actions behind "…"; nothing to do on a row, no button. */
const Menu = ({ name, actions }: { name: string; actions: Parameters<typeof RowActions>[0]['actions'] }) => (actions.length > 0 ? <RowActions name={name} actions={actions} /> : null);

function Expenses({ f, open }: { f: Folder; open: (o: Open) => void }) {
  const q = useOp(marcheFoldersExpenses, { folderId: f.id });
  const unlink = useUnlink(f);
  const [kind, setKind] = useState('');
  const [text, setText] = useState('');
  const [waiting, setWaiting] = useState(false);
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const kinds = [...new Set(d.rows.map((r) => r.kind))];
  const needle = text.trim().toLocaleLowerCase();
  const rows = d.rows.filter((r) => (!kind || r.kind === kind) && (!waiting || !r.counted) && (!needle || `${r.label ?? ''} ${r.supplierName ?? ''}`.toLocaleLowerCase().includes(needle)));
  const name = (r: ExpenseRow) => (r.source === 'cost_basis_switch' ? ft('expense.switch') : (r.label ?? r.supplierName ?? ft('noName')));
  const cols: Col<ExpenseRow>[] = [
    {
      key: 'label',
      strong: true,
      head: ft('expense.text'),
      cell: (r) => (
        <span className="o-mp-folder__name">
          <bdi>{name(r)}</bdi>
          {r.supplierName && r.label && (
            <span className="o-mp-hint">
              <bdi>{r.supplierName}</bdi>
            </span>
          )}
        </span>
      ),
    },
    { key: 'on', head: ft('expense.date'), cell: (r) => day(r.on) },
    { key: 'kind', head: ft('expense.kind'), cell: (r) => ft(`kind.${r.kind}`) },
    { key: 'state', head: ft('list.status'), cell: (r) => (r.counted ? <Chip tone="green">{ft('expense.counted')}</Chip> : <Chip tone="orange">{ft('expense.waiting')}</Chip>) },
    { key: 'amount', head: ft(d.basis === 'ht' ? 'expense.amountHt' : 'expense.amountTtc'), num: true, strong: true, cell: (r) => amount(r.centimes) },
    {
      key: 'do',
      head: ft('actions'),
      cell: (r) => (
        <Menu
          name={name(r)}
          actions={[
            ...(!r.counted && r.source === 'expense' && f.can.confirmExpense ? [{ label: ft('expense.confirm'), destructive: false, onSelect: () => open({ is: 'confirm', id: r.docId }) }] : []),
            ...(r.receipt ? [{ label: ft('expense.seeReceipt'), destructive: false, href: receiptUrl(`file:${r.receipt}`) ?? undefined }] : []),
            ...(r.source === 'supplier_invoice_line' ? [{ label: ft('expense.bill'), destructive: false, to: `/a/achats/factures/${r.docId}` }] : []),
            ...(f.can.linkCost && r.source !== 'cost_basis_switch' ? [unlink.action(r.source, r.id)] : []),
          ]}
        />
      ),
    },
  ];
  return (
    <>
      <Tiles label={ft('kpi.cost')}>
        <Tile label={ft('kpi.cost')} value={money(d.totalCentimes)} note={ft(d.basis)} />
        {d.stockCentimes !== 0 && <Tile label={ft('expense.stock')} value={money(d.stockCentimes)} note={ft('expense.auto')} />}
        {d.hoursCentimes !== 0 && <Tile label={ft('expense.hours')} value={money(d.hoursCentimes)} note={ft('expense.auto')} />}
      </Tiles>
      <Actions>
        {f.can.addExpense && (
          <button type="button" className={tabButton(f)} onClick={() => open({ is: 'expense' })}>
            {ft('expense.add')}
          </button>
        )}
        {f.can.linkCost && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => open({ is: 'link', kind: 'cost' })}>
            {ft('link.cost')}
          </button>
        )}
      </Actions>
      {d.rows.length === 0 ? (
        <Empty title={ft('expense.none')} help={ft('expense.noneHelp')} />
      ) : (
        <>
          <div className="o-mp-folder__filters">
            <label className="o-mp-folder__search">
              <span className="o-mp-folder__label">{ft('search')}</span>
              <input type="search" className="o-field__input" placeholder={ft('search')} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <label>
              <span className="o-mp-folder__label">{ft('expense.kind')}</span>
              <select className="o-field__input" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">{ft('expense.allKinds')}</option>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {ft(`kind.${k}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="o-mp-folder__check">
              <input type="checkbox" checked={waiting} onChange={(e) => setWaiting(e.target.checked)} />
              {ft('expense.onlyWaiting')}
            </label>
          </div>
          <FolderRefusal error={unlink.error} />
          {rows.length === 0 ? <Empty help={ft('list.noneFound')} /> : <Table title={ft('tabs.depenses')} cols={cols} rows={rows} id={(r) => `${r.source}:${r.id}`} first={50} />}
        </>
      )}
    </>
  );
}

const MADE_TONE: Record<FolderProduct['status'], Tone> = { in_production: 'orange', finished: 'green', delivered: 'green' };

function Products({ f, open }: { f: Folder; open: (o: Open) => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const costs = grants(usePermissions(), ['costs.view']);
  const [gone, setGone] = useState<FolderProduct | null>(null);
  const unlink = useUnlink(f);
  const q = useOp(marcheFoldersProducts, { folderId: f.id });
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const cols: Col<FolderProduct>[] = [
    {
      key: 'label',
      strong: true,
      head: ft('product.one'),
      cell: (p) => (
        <span className="o-mp-folder__name">
          <bdi>{p.label}</bdi>
          {(p.sku || p.notes) && (
            <span className="o-mp-hint">
              {p.sku && <bdi dir="ltr">{p.sku}</bdi>} {p.notes && <bdi>{p.notes}</bdi>}
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'qty',
      head: ft('product.qty'),
      num: true,
      cell: (p) => (
        <>
          {qtyText(p.qty)} {p.unit && <bdi>{p.unit}</bdi>}
        </>
      ),
    },
    { key: 'on', head: ft('product.on'), cell: (p) => day(p.on) },
    { key: 'status', head: ft('product.status'), cell: (p) => <Chip tone={MADE_TONE[p.status]}>{ft(`product.state.${p.status}`)}</Chip> },
    ...(costs ? [{ key: 'cost', head: ft('product.cost'), num: true, cell: (p: FolderProduct) => amount(p.unitCostCentimes) }] : []),
    { key: 'from', head: ft('product.from'), cell: (p) => ft(`product.source.${p.source}`) },
    {
      key: 'do',
      head: ft('actions'),
      cell: (p) => (
        <Menu
          name={p.label}
          actions={[
            ...(p.source === 'note' && f.can.addProduct
              ? [
                  { label: ft('form.edit'), destructive: false, onSelect: () => open({ is: 'product', product: p }) },
                  { label: ft('product.remove'), onSelect: () => setGone(p) },
                ]
              : []),
            ...(p.source === 'run' && f.can.linkRun ? [unlink.action('run', p.id)] : []),
          ]}
        />
      ),
    },
  ];
  return (
    <>
      <Tiles label={ft('kpi.made')}>
        <Tile label={ft('kpi.made')} value={qtyText(f.figures.itemsMade)} note={ft('kpi.madeNote')} />
        <Tile label={ft('product.state.in_production')} value={qtyText(f.figures.itemsUnderWay)} />
      </Tiles>
      <Actions>
        {f.can.addProduct && (
          <button type="button" className={tabButton(f)} onClick={() => open({ is: 'product', product: null })}>
            {ft('product.add')}
          </button>
        )}
        {f.can.linkRun && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => open({ is: 'link', kind: 'run' })}>
            {ft('link.run')}
          </button>
        )}
      </Actions>
      <FolderRefusal error={unlink.error} />
      {q.data.length === 0 ? <Empty title={ft('product.none')} help={ft('product.noneHelp')} /> : <Table title={ft('tabs.produits')} cols={cols} rows={q.data} id={(p) => `${p.source}:${p.id}`} first={50} />}
      {gone && (
        <Dialog
          title={label(fk('product.removeTitle'))}
          onClose={() => setGone(null)}
          buttons={[
            { label: label(fk('product.remove')), destructive: true, disabled: w.busy, onClick: () => void w.run(() => client.callOp(marcheFoldersProductRemove, { folderId: f.id, productId: gone.id }), () => setGone(null), fk('product.removed')) },
            { label: label('views:dialog.cancel'), onClick: () => setGone(null) },
          ]}
        >
          <p className="o-mp-dialog__text">{ft('product.removeBody', { name: gone.label })}</p>
          <FolderRefusal error={w.error} />
        </Dialog>
      )}
    </>
  );
}

const INVOICE_TONE: Record<FolderInvoice['state'], Tone> = { draft: 'grey', sent: undefined, partial: 'orange', paid: 'green', overdue: 'red', credited: 'grey' };
const PAY_TONE: Partial<Record<string, Tone>> = { cleared: 'green', bounced: 'red', cancelled: 'red' };

function Invoices({ f, q, open }: { f: Folder; q: ReturnType<typeof useOp<typeof marcheFoldersInvoices>>; open: (o: Open) => void }) {
  const { transport } = useSession();
  const toast = useToast();
  const unlink = useUnlink(f);
  const [printing, setPrinting] = useState<string | null>(null);
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { invoices, payments } = q.data;
  const seesPaid = payments !== null;
  const g = f.figures;
  const pdf = async (i: FolderInvoice) => {
    setPrinting(i.id);
    try {
      await openPdf(transport, 'invoice', i.id);
    } catch {
      toast.warning(ft('invoice.pdfFailed'));
    } finally {
      setPrinting(null);
    }
  };
  const name = (i: FolderInvoice) => i.number ?? ft('invoice.state.draft');
  const cols: Col<FolderInvoice>[] = [
    {
      key: 'number',
      strong: true,
      head: ft('invoice.number'),
      cell: (i) => (
        <span className="o-mp-folder__name">
          <Link className="o-link" to={`/a/ventes/factures/${i.id}`}>
            <bdi className="o-mp-folder__number" dir={i.number ? 'ltr' : undefined}>{name(i)}</bdi>
          </Link>
          {i.situationId ? (
            <span className="o-mp-hint">{ft('invoice.situation', { n: i.situationNumber ?? '' })}</span>
          ) : i.isDeposit ? (
            <span className="o-mp-hint">{ft('invoice.deposit')}</span>
          ) : null}
        </span>
      ),
    },
    { key: 'on', head: ft('invoice.on'), cell: (i) => day(i.on) },
    { key: 'due', head: ft('invoice.due'), cell: (i) => day(i.dueOn) },
    { key: 'state', head: ft('list.status'), cell: (i) => <Chip tone={INVOICE_TONE[i.state]}>{i.state === 'overdue' && i.overdueDays ? ft('invoice.overdueDays', { count: i.overdueDays }) : ft(`invoice.state.${i.state}`)}</Chip> },
    {
      key: 'ttc',
      strong: true,
      head: ft('invoice.ttc'),
      num: true,
      cell: (i) => (
        <span className="o-mp-folder__result">
          {money(i.ttcCentimes)}
          <span className="o-mp-hint">{ft('invoice.htLine', { amount: money(i.htCentimes) })}</span>
          <span className="o-mp-hint">{ft('invoice.vatLine', { amount: money(i.vatCentimes) })}</span>
          {i.creditedCentimes > 0 && <span className="o-mp-hint">{ft('invoice.credited', { amount: money(i.creditedCentimes) })}</span>}
        </span>
      ),
    },
    ...(seesPaid
      ? [
          { key: 'received', head: ft('kpi.received'), num: true, cell: (i: FolderInvoice) => amount(i.receivedCentimes) },
          { key: 'owed', head: ft('invoice.owed'), num: true, cell: (i: FolderInvoice) => amount(i.owedCentimes) },
        ]
      : []),
    {
      key: 'do',
      head: ft('actions'),
      cell: (i) => (
        <Menu
          name={name(i)}
          actions={[
            ...(f.can.pay && i.state !== 'draft' && (i.owedCentimes ?? 0) > 0 ? [{ label: ft('pay.do'), destructive: false, onSelect: () => open({ is: 'pay', invoice: i }) }] : []),
            ...(!i.opening ? [{ label: ft(printing === i.id ? 'invoice.pdfBusy' : 'invoice.pdf'), destructive: false, disabled: printing !== null, onSelect: () => void pdf(i) }] : []),
            ...(i.canUnlink && f.can.linkInvoice ? [unlink.action('invoice', i.id)] : []),
          ]}
        />
      ),
    },
  ];
  const paid: Col<PaymentRow>[] = [
    { key: 'on', head: ft('pay.on'), cell: (p) => day(p.on) },
    { key: 'invoice', head: ft('invoice.number'), cell: (p) => <bdi dir="ltr">{p.invoiceNumber ?? NONE}</bdi> },
    { key: 'method', head: ft('pay.method'), cell: (p) => i18n.t(`money.method.${p.method}` as never, { ns: 'compta' }) as string },
    { key: 'ref', head: ft('pay.reference'), cell: (p) => (p.reference ? <bdi dir="ltr">{p.reference}</bdi> : NONE) },
    { key: 'status', head: ft('list.status'), cell: (p) => <Chip tone={PAY_TONE[p.status] ?? 'grey'}>{i18n.t(`paiements.status.${p.status}` as never, { ns: 'compta' }) as string}</Chip> },
    { key: 'amount', head: ft('pay.amount'), num: true, strong: true, cell: (p) => money(p.centimes) },
  ];
  return (
    <>
      <Tiles label={ft('tabs.factures')}>
        {g.billedCentimes !== null && <Tile label={ft('kpi.billed')} value={money(g.billedCentimes)} />}
        {g.receivedCentimes !== null && <Tile label={ft('kpi.received')} value={money(g.receivedCentimes)} />}
        {g.owedCentimes !== null && <Tile label={ft('kpi.owed')} value={money(g.owedCentimes)} {...(g.overdueCentimes ? { note: ft('kpi.overdue', { amount: money(g.overdueCentimes) }), tone: 'red' as const } : {})} />}
      </Tiles>
      <Actions>
        {f.can.invoice && (
          <button type="button" className={tabButton(f)} onClick={() => open({ is: 'bill' })}>
            {ft('bill.title')}
          </button>
        )}
        {f.can.pay && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => open({ is: 'pickPaid' })}>
            {ft('pay.title')}
          </button>
        )}
        {f.can.linkInvoice && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => open({ is: 'link', kind: 'invoice' })}>
            {ft('link.invoice')}
          </button>
        )}
      </Actions>
      <h2 className="o-mp-folder__sub">{ft('invoice.title')}</h2>
      <FolderRefusal error={unlink.error} />
      {invoices.length === 0 ? <Empty title={ft('invoice.none')} help={ft('invoice.noneHelp')} /> : <Table title={ft('invoice.title')} cols={cols} rows={invoices} id={(i) => i.id} first={50} />}
      {payments && (
        <>
          <h2 className="o-mp-folder__sub">{ft('pay.list')}</h2>
          {payments.length === 0 ? <p className="o-mp-muted">{ft('pay.noneYet')}</p> : <Table title={ft('pay.list')} cols={paid} rows={payments} id={(p) => p.id} first={50} />}
        </>
      )}
    </>
  );
}
