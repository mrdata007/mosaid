// The office's Pointage screens (attendance.approve; plan-construction M-CH-21 / M-CH-22, C-6 / C-7):
//   M-PT-10 Feuilles à valider: attendance.list (signed sheets by default), ?s=<sheet> opens one (sheet_get):
//           Valider (sheet_validate) / Refuser with a reason (sheet_reject); on a validated sheet "Corriger" a day
//           (C4: attendance.day_correct with a reason and the PIN, correct.tsx; corrections listed with their mark). The signer cannot validate his own
//           sheet (403 said in plain words: four eyes; the owner may). A sheet with a worker still proposed waits.
//   M-PT-11 Nouveaux journaliers: workers.proposals; Accepter (workers.accept: CIN read from the ID card, needs
//           employees.edit; day rate only with wages.edit) / Refuser with a reason; "Voir la carte" opens the ID
//           card photo through drive_documents.get (the server decides who may read the RH folder).
//   M-PT-12 État du mois: attendance.month per worker (days, half-days, overtime, sites, red "Sans n° CNSS"),
//           gross only with wages.view (the server's figure, never computed here); attendance.without_cnss;
//           Exporter (CSV) = attendance.export.
// The decisions carry no clientEventId: the sheet's / proposal's state is the key (one decision each), so after an
// answer whose outcome is unknown the SAME decision goes again; invalid_transition / already_decided = it was
// written (by this click or someone else): the list is read again.
import { attendanceExport, attendanceList, attendanceMonth, attendanceSheetGet, attendanceSheetReject, attendanceSheetValidate, attendanceWithoutCnss, driveDocumentsGet, payrollRunsList, workersAccept, workersDeleteIdNumber, workersProposals, workersReject, WORKER_TRADES, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { InfoHint } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { photoUrl } from '../ventes/produits.values';
import { tradeLabel } from '../../i18n/trade-label';
import { withEvent } from './events';
import { useSites } from './rollcall';
import { DayCorrectDialog } from './correct';
import {
  correctable,
  dayLabel,
  dayTotal,
  formatDays,
  formatMinutes,
  monthLabel,
  monthParam,
  normalizeIdRef,
  normalizeSiteCin,
  officeRows,
  parseMonth,
  refusalOf,
  rollCallRows,
  shiftMonth,
  type DayRow,
  type Refusal,
  wallClock,
} from './logic';
import { FacePhoto, RefusalLine, SheetBadge } from './ui';
import './pointage.css';

const rowKey = (open: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    open();
  }
};

function useCrumbs(sub: string | null, drop: string[]): Crumb[] {
  const a = useAction();
  const label = useLabel();
  const [params] = useSearchParams();
  const title = label(a.action.titleKey);
  if (!sub) return [{ label: title }];
  const back = new URLSearchParams(params);
  for (const k of drop) back.delete(k);
  const q = back.toString();
  return [{ label: title, to: `/a/${a.app.id}/${a.actionId}${q ? `?${q}` : ''}` }, { label: sub }];
}

/** A decision with no event id (see the header): busy guard, refusal, reload when it may have been written. */
function useDecision(selfMeans: boolean) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  async function run(write: () => Promise<unknown>, done: string, onDone: () => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      await queryClient.invalidateQueries();
      toast.success(done);
      onDone();
    } catch (e) {
      const r = refusalOf(e, selfMeans);
      setRefusal(r);
      if (r === 'invalid_transition' || r === 'already_decided' || r === 'other') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, refusal, run, clear: () => setRefusal(null) };
}

/** A reason dialog (refuse a sheet / a worker): 1 to 1000 characters. */
/** Keep (default) or delete for good the CIN typed on the site (Ali 2026-11-18: their choice, deletion is forever). */
function CinChoice({ del, onChange }: { del: boolean; onChange: (del: boolean) => void }) {
  const { t } = useTranslation('pointage');
  const name = useId();
  return (
    <fieldset className="o-pt-cin-choice">
      <legend className="o-field__label">{t('office.cinChoice')}</legend>
      <label className="o-pt-radio">
        <input type="radio" name={name} checked={!del} onChange={() => onChange(false)} />
        {t('office.keepCin')}
      </label>
      <label className="o-pt-radio">
        <input type="radio" name={name} checked={del} onChange={() => onChange(true)} />
        {t('office.deleteCin')}
      </label>
      <p className="o-pt-warning" data-on={del || undefined}>
        {t('office.deleteCinForever')}
      </p>
    </fieldset>
  );
}

function ReasonDialog({ title, help, busy, refusal, onSend, onClose, cinChoice = false }: { title: string; help: string; busy: boolean; refusal: Refusal | null; onSend: (note: string, deleteCin: boolean) => void; onClose: () => void; cinChoice?: boolean }) {
  const { t } = useTranslation('pointage');
  const id = useId();
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const [deleteCin, setDeleteCin] = useState(false);
  const send = () => {
    if (!note.trim()) return setMissing(true);
    onSend(note.trim(), deleteCin);
  };
  return (
    <Dialog title={title} onClose={onClose} buttons={[{ label: t('office.refuse'), primary: !deleteCin, destructive: deleteCin, disabled: busy, onClick: send }, { label: t('add.cancel'), onClick: onClose }]}>
      <div className="o-field o-pt-reason">
        <label className="o-field__label" htmlFor={id}>
          {t('office.reason')}
        </label>
        <div className="o-field__value">
          <textarea id={id} className="o-field__input o-pt-input" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          <span className="o-pt-muted">{help}</span>
          {missing && (
            <span className="o-pt-field-error" role="alert">
              {t('office.reasonRequired')}
            </span>
          )}
        </div>
      </div>
      {cinChoice && <CinChoice del={deleteCin} onChange={setDeleteCin} />}
      <RefusalLine refusal={refusal} />
    </Dialog>
  );
}

/** Delete for good the CIN of an already refused proposal: one plain warning, then the delete op. */
function DeleteCinDialog({ p, onClose }: { p: { id: string; displayName: string }; onClose: () => void }) {
  const { t } = useTranslation('pointage');
  const client = useApiClient();
  const d = useDecision(true);
  return (
    <Dialog
      title={t('office.deleteCinTitle', { name: p.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('office.deleteCinConfirm'), primary: true, destructive: true, disabled: d.busy, onClick: () => void d.run(() => client.callOp(workersDeleteIdNumber, { proposalId: p.id }), t('office.cinDeleted'), onClose) },
        { label: t('add.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-pt-warning" data-on>
        {t('office.deleteCinForever')}
      </p>
      <RefusalLine refusal={d.refusal} />
    </Dialog>
  );
}

// ---- M-PT-10 Feuilles à valider ----

const SHEET_FILTERS = ['signe', 'rejete', 'valide', 'brouillon', 'all'] as const;
type SheetFilter = (typeof SHEET_FILTERS)[number];
type SheetListRow = OpOutput<typeof attendanceList>[number];

function SheetDetail({ row }: { row: { id: string; projectId: string; projectName: string; workDate: string } }) {
  const { t, i18n } = useTranslation('pointage');
  const client = useApiClient();
  const q = useOp(attendanceSheetGet, { projectId: row.projectId, workDate: row.workDate });
  const d = useDecision(true);
  const [rejecting, setRejecting] = useState(false);
  // the server's four-eyes rule covers validating only (0080): once it refused, Valider stays off; Refuser stays
  const [mine, setMine] = useState(false);
  if (d.refusal === 'self' && !mine) setMine(true);
  // C4: a day of a validated sheet corrected (attendance.day_correct, PIN)
  const [correcting, setCorrecting] = useState<DayRow | null>(null);
  const crumbs = useCrumbs(`${row.projectName} · ${dayLabel(row.workDate, i18n.language)}`, ['s', 'p', 'd']);

  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (!q.data?.sheet) body = <Empty title={t('office.sheetGone')} />;
  else {
    const sheet = q.data.sheet;
    const days = rollCallRows(q.data.days);
    const rows = officeRows(q.data.days);
    const canCorrect = sheet.status === 'valide';
    const waiting = days.filter((x) => x.proposalStatus === 'propose').length;
    body = (
      <div className="o-pt-detail">
        <header className="o-pt-detail__head">
          <div>
            <h2 className="o-pt-roll__site">{row.projectName}</h2>
            <p className="o-pt-muted">
              {formatDateValue(row.workDate)}
              {sheet.signedByName && ` · ${sheet.signedAtLocal ? t('office.signedByAt', { name: sheet.signedByName, at: wallClock(sheet.signedAtLocal) }) : t('office.signedBy', { name: sheet.signedByName })}`}
            </p>
          </div>
          <SheetBadge status={sheet.status} />
        </header>
        {sheet.status === 'rejete' && sheet.rejectNote && <p className="o-pt-note" data-tone="danger">{t('office.rejectedWith', { note: sheet.rejectNote })}</p>}
        {waiting > 0 && <p className="o-pt-note" data-tone="info">{t('office.waitingWorkers', { count: waiting })}</p>}
        <div className="o-list__scroll">
          <table className="o-list o-pt-days">
            <thead>
              <tr>
                <th className="o-list__head">{t('col.worker')}</th>
                <th className="o-list__head">{t('col.state')}</th>
                <th className="o-list__head">{t('col.overtime')}</th>
                {canCorrect && <th className="o-list__head" aria-label={t('correct.column')} />}
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id} className="o-list__row">
                  <td className="o-list__cell" data-label={t('col.worker')}>
                    <span className="o-pt-who">
                      <FacePhoto path={x.facePhotoPath} name={x.displayName} size="sm" />
                      {x.displayName}
                      {x.proposalStatus === 'propose' && (
                        <span className="o-pt-chip" data-tone="info">
                          {t('office.toDecide')}
                        </span>
                      )}
                      {x.proposalStatus === 'refuse' && (
                        <span className="o-pt-chip" data-tone="danger">
                          {t('office.refusedWorker')}
                        </span>
                      )}
                      {x.entry === 'correction' && (
                        <span className="o-pt-chip" data-tone="info" title={x.reason ?? undefined}>
                          {t('correct.chip')}
                        </span>
                      )}
                      {x.reversed && (
                        <span className="o-pt-chip" data-tone="danger" title={x.reason ?? undefined}>
                          {t('correct.reversed')}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="o-list__cell" data-label={t('col.state')}>
                    <span className="o-pt-daystate" data-s={x.state}>
                      <span className="o-pt-state__dot" aria-hidden="true" />
                      {t(`state.${x.state}`)}
                    </span>
                  </td>
                  <td className="o-list__cell" data-label={t('col.overtime')}>{x.overtimeMinutes > 0 ? <bdi dir="ltr">{formatMinutes(x.overtimeMinutes)}</bdi> : ''}</td>
                  {canCorrect && (
                    <td className="o-list__cell">
                      {correctable(x) && (
                        <button type="button" className="o-btn o-btn--link" aria-label={t('correct.one', { name: x.displayName })} onClick={() => setCorrecting(x)}>
                          {t('correct.action')}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="o-pt-muted" role="status">
          {t('office.headCount', { count: sheet.headCount ?? days.filter((x) => x.state !== 'absent').length })}
        </p>
        {sheet.status === 'signe' && (
          <div className="o-pt-detail__buttons">
            <button type="button" className="o-btn o-btn--primary o-pt-big" disabled={d.busy || mine} onClick={() => void d.run(() => client.callOp(attendanceSheetValidate, { sheetId: sheet.id }), t('office.validated'), () => undefined)}>
              {t('office.validate')}
            </button>
            <button
              type="button"
              className="o-btn o-btn--secondary o-pt-big"
              disabled={d.busy}
              onClick={() => {
                d.clear();
                setRejecting(true);
              }}
            >
              {t('office.refuse')}
            </button>
          </div>
        )}
        {!rejecting && <RefusalLine refusal={d.refusal ?? (mine && sheet.status === 'signe' ? 'self' : null)} />}
      </div>
    );
  }

  return (
    <div className="o-form-view o-pt" data-bureau="attendance">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content">{body}</div>
      {correcting && <DayCorrectDialog day={correcting} onClose={() => setCorrecting(null)} />}
      {rejecting && q.data?.sheet && (
        <ReasonDialog
          title={t('office.refuseSheet')}
          help={t('office.refuseSheetHelp')}
          busy={d.busy}
          refusal={d.refusal}
          onClose={() => setRejecting(false)}
          onSend={(note) => void d.run(() => client.callOp(attendanceSheetReject, { sheetId: q.data!.sheet!.id, note }), t('office.rejected'), () => setRejecting(false))}
        />
      )}
    </div>
  );
}

export function SheetsPage() {
  const { t, i18n } = useTranslation('pointage');
  const [params, setParams] = useSearchParams();
  const raw = params.get('st');
  const filter: SheetFilter = SHEET_FILTERS.includes(raw as SheetFilter) ? (raw as SheetFilter) : 'signe';
  const q = useOp(attendanceList, { projectId: null, statuses: filter === 'all' ? [] : [filter], from: null, to: null, limit: 200 }, { keepPrevious: true });
  const crumbs = useCrumbs(null, []);
  const open = params.get('s');
  const openP = params.get('p');
  const openD = params.get('d');
  if (open && openP && openD) {
    const known = q.data?.find((r) => r.id === open);
    return <SheetDetail key={open} row={{ id: open, projectId: openP, workDate: openD, projectName: known?.projectName ?? '' }} />;
  }
  const openRow = (r: SheetListRow) => {
    const p = new URLSearchParams(params);
    p.set('s', r.id);
    p.set('p', r.projectId);
    p.set('d', r.workDate);
    setParams(p);
  };
  const setFilter = (f: SheetFilter) => {
    const p = new URLSearchParams(params);
    if (f === 'signe') p.delete('st');
    else p.set('st', f);
    setParams(p, { replace: true });
  };

  let body;
  if (q.isPending) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={t(filter === 'signe' ? 'office.noneToValidate' : 'office.noSheets')} help={filter === 'signe' ? t('office.noneToValidateHelp') : undefined} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list o-pt-sheets">
          <thead>
            <tr>
              <th className="o-list__head">{t('col.day')}</th>
              <th className="o-list__head">{t('col.site')}</th>
              <th className="o-list__head o-pt-num">{t('col.present')}</th>
              <th className="o-list__head o-pt-num">{t('col.half')}</th>
              <th className="o-list__head">{t('col.signedBy')}</th>
              <th className="o-list__head">{t('col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="o-list__row o-pt-click" tabIndex={0} data-sheet={r.id} onClick={() => openRow(r)} onKeyDown={rowKey(() => openRow(r))}>
                <td className="o-list__cell" data-label={t('col.day')}>
                  <bdi>{dayLabel(r.workDate, i18n.language)}</bdi>
                </td>
                <td className="o-list__cell" data-label={t('col.site')}>
                  {r.projectName}
                  {r.pendingProposals > 0 && (
                    <span className="o-pt-chip" data-tone="info">
                      {t('office.newWorkers', { count: r.pendingProposals })}
                    </span>
                  )}
                </td>
                <td className="o-list__cell o-pt-num" data-label={t('col.present')}>{r.present}</td>
                <td className="o-list__cell o-pt-num" data-label={t('col.half')}>{r.halfDay}</td>
                <td className="o-list__cell" data-label={t('col.signedBy')}>{r.signedByName}</td>
                <td className="o-list__cell" data-label={t('col.status')}>
                  <SheetBadge status={r.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <div className="o-list-view o-pt" data-bureau="attendance">
      <ControlPanel
        start={<Breadcrumbs crumbs={crumbs} />}
        middle={
          <div className="o-pt-tabs" role="group" aria-label={t('office.filter')}>
            {SHEET_FILTERS.map((f) => (
              <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {t(`office.filters.${f}`)}
              </button>
            ))}
          </div>
        }
        end={
          q.data && (
            <span className="o-pt-muted" role="status">
              {t('office.sheetCount', { count: q.data.length })}
            </span>
          )
        }
      />
      <div className="o-content">{body}</div>
    </div>
  );
}

// ---- M-PT-11 Nouveaux journaliers ----

type ProposalRow = OpOutput<typeof workersProposals>[number];
const PROPOSAL_FILTERS = ['propose', 'accepte', 'refuse'] as const;
type ProposalFilter = (typeof PROPOSAL_FILTERS)[number];

/** The ID card photo of a proposal, read through the Drive (RH folder rules of the server); only on demand. */
function IdCardDialog({ documentId, name, onClose }: { documentId: string; name: string; onClose: () => void }) {
  const { t } = useTranslation('pointage');
  const q = useOp(driveDocumentsGet, { id: documentId });
  const [broken, setBroken] = useState(false);
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (!q.data || broken) body = <Empty title={t('office.cardClosed')} help={t('office.cardClosedHelp')} />;
  else body = <img className="o-pt-card" src={photoUrl(`file:${q.data.fileId}`) ?? ''} alt={t('office.cardAlt', { name })} onError={() => setBroken(true)} />;
  return (
    <Dialog title={t('office.cardTitle', { name })} onClose={onClose} buttons={[{ label: t('office.close'), primary: true, onClick: onClose }]}>
      {body}
    </Dialog>
  );
}

function AcceptDialog({ p, onClose }: { p: ProposalRow; onClose: () => void }) {
  const { t } = useTranslation('pointage');
  const client = useApiClient();
  const granted = usePermissions();
  const wagesEdit = granted.has('wages.edit');
  const ids = useId();
  const d = useDecision(true);
  const [name, setName] = useState(p.displayName);
  const [cin, setCin] = useState(p.idNumber ?? '');
  const [cnss, setCnss] = useState('');
  const [trade, setTrade] = useState(p.trade);
  const [kind, setKind] = useState<'journalier' | 'tacheron' | 'permanent'>('journalier');
  const [rate, setRate] = useState('');
  const [error, setError] = useState<'name' | 'cin' | 'cnss' | 'rate' | null>(null);
  const send = () => {
    const rateCentimes = wagesEdit && rate.trim() ? parseMoney(rate) : null;
    // the CIN as the contract takes it on accept (CinRef); the CNSS: letters / digits
    const cinRef = normalizeSiteCin(cin);
    const cnssRef = cnss.trim() ? normalizeIdRef(cnss) : null;
    const e = !name.trim() ? 'name' : !cinRef ? 'cin' : cnss.trim() && !cnssRef ? 'cnss' : wagesEdit && rate.trim() && rateCentimes === null ? 'rate' : null;
    setError(e);
    if (e || !cinRef) return;
    void d.run(
      () =>
        client.callOp(workersAccept, {
          proposalId: p.id,
          displayName: name.trim(),
          idNumber: cinRef,
          cnssNumber: cnssRef,
          trade: trade.trim(),
          workerKind: kind,
          payBasis: 'jour',
          // the day rate only with wages.edit (else the server refuses the whole accept)
          ...(wagesEdit && rateCentimes !== null ? { dayRateCentimes: rateCentimes } : {}),
        }),
      t('office.accepted', { name: name.trim() }),
      onClose,
    );
  };
  const err = (k: typeof error) =>
    k && error === k ? (
      <span className="o-pt-field-error" role="alert">
        {t(`office.acceptErrors.${k as 'name'}`)}
      </span>
    ) : null;
  const field = (k: string, labelText: string, input: ReactNode, e: typeof error = null) => (
    <div className="o-field">
      <label className="o-field__label" htmlFor={`${ids}-${k}`}>
        {labelText}
      </label>
      <div className="o-field__value">
        {input}
        {err(e)}
      </div>
    </div>
  );
  return (
    <Dialog title={t('office.acceptTitle', { name: p.displayName })} onClose={onClose} buttons={[{ label: t('office.accept'), primary: true, disabled: d.busy, onClick: send }, { label: t('add.cancel'), onClick: onClose }]}>
      <div className="o-pt-add">
        <p className="o-pt-add__help">{t('office.acceptHelp')}</p>
        {field('name', t('add.name'), <input id={`${ids}-name`} className="o-field__input o-pt-input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />, 'name')}
        {field('cin', t('add.cin'), <input id={`${ids}-cin`} className="o-field__input o-pt-input" maxLength={30} value={cin} onChange={(e) => setCin(e.target.value)} />, 'cin')}
        {field('cnss', t('office.cnss'), <input id={`${ids}-cnss`} className="o-field__input o-pt-input" maxLength={30} value={cnss} onChange={(e) => setCnss(e.target.value)} />, 'cnss')}
        {field(
          'trade',
          t('add.trade'),
          <select id={`${ids}-trade`} className="o-field__input o-pt-input" value={trade} onChange={(e) => setTrade(e.target.value)}>
            <option value="">{t('add.noTrade')}</option>
            {[...new Set([...(p.trade && !(WORKER_TRADES as readonly string[]).includes(p.trade) ? [p.trade] : []), ...WORKER_TRADES])].map((w) => (
              <option key={w} value={w}>
                {tradeLabel(w)}
              </option>
            ))}
          </select>,
        )}
        {field(
          'kind',
          t('office.kind'),
          <select id={`${ids}-kind`} className="o-field__input o-pt-input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {(['journalier', 'tacheron', 'permanent'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`kind.${k}`)}
              </option>
            ))}
          </select>,
        )}
        {wagesEdit && field('rate', t('office.rate'), <input id={`${ids}-rate`} className="o-field__input o-pt-input" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />, 'rate')}
        <RefusalLine refusal={d.refusal} />
      </div>
    </Dialog>
  );
}

export function ProposalsPage() {
  const { t } = useTranslation('pointage');
  const client = useApiClient();
  const granted = usePermissions();
  const [params, setParams] = useSearchParams();
  const raw = params.get('st');
  const filter: ProposalFilter = PROPOSAL_FILTERS.includes(raw as ProposalFilter) ? (raw as ProposalFilter) : 'propose';
  const q = useOp(workersProposals, { projectId: null, statuses: [filter] }, { keepPrevious: true });
  const crumbs = useCrumbs(null, []);
  const [accepting, setAccepting] = useState<ProposalRow | null>(null);
  const [rejecting, setRejecting] = useState<ProposalRow | null>(null);
  const [deletingCin, setDeletingCin] = useState<ProposalRow | null>(null);
  const [card, setCard] = useState<ProposalRow | null>(null);
  const reject = useDecision(true);
  const canAccept = granted.has('employees.edit');
  const setFilter = (f: ProposalFilter) => {
    const p = new URLSearchParams(params);
    if (f === 'propose') p.delete('st');
    else p.set('st', f);
    setParams(p, { replace: true });
  };

  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={t(filter === 'propose' ? 'office.noProposals' : 'office.noProposalsHere')} help={filter === 'propose' ? t('office.noProposalsHelp') : undefined} />;
  else
    body = (
      <ul className="o-pt-proposals">
        {q.data.map((p) => {
          const cin = p.idNumber ? `•••• ${p.idNumber.slice(-4)}` : '';
          const note = p.note;
          return (
            <li key={p.id} className="o-pt-proposal" data-proposal={p.id}>
              <FacePhoto path={p.facePhotoPath} name={p.displayName} size="lg" />
              <div className="o-pt-proposal__text">
                <h3 className="o-pt-face__name">{p.displayName}</h3>
                <p className="o-pt-face__trade">{[tradeLabel(p.trade), p.projectName].filter(Boolean).join(' · ')}</p>
                {cin && <p className="o-pt-muted">{t('office.cinTyped', { cin })}</p>}
                {note && <p className="o-pt-muted">{note}</p>}
                <p className="o-pt-muted">{p.proposedAtLocal ? t('office.proposedByAt', { name: p.proposedByName ?? '', at: wallClock(p.proposedAtLocal) }) : t('office.proposedBy', { name: p.proposedByName ?? '' })}</p>
                {p.decisionNote && <p className="o-pt-muted">{t('office.decisionNote', { note: p.decisionNote })}</p>}
                {p.selfDecided && (
                  <span className="o-pt-chip" data-tone="warning">
                    {t('office.selfDecided')}
                  </span>
                )}
              </div>
              <div className="o-pt-proposal__buttons">
                {p.idDocumentId && (
                  <button type="button" className="o-btn o-btn--secondary" onClick={() => setCard(p)}>
                    {t('office.seeCard')}
                  </button>
                )}
                {p.status === 'propose' && canAccept && (
                  <button type="button" className="o-btn o-btn--primary o-pt-big" onClick={() => setAccepting(p)}>
                    {t('office.accept')}
                  </button>
                )}
                {p.status === 'propose' && (
                  <button
                    type="button"
                    className="o-btn o-btn--secondary o-pt-big"
                    onClick={() => {
                      reject.clear();
                      setRejecting(p);
                    }}
                  >
                    {t('office.refuse')}
                  </button>
                )}
                {p.status === 'refuse' && p.idNumber !== null && (
                  <button type="button" className="o-btn o-btn--secondary" onClick={() => setDeletingCin(p)}>
                    {t('office.deleteCin')}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    );

  return (
    <div className="o-list-view o-pt" data-bureau="attendance">
      <ControlPanel
        start={<Breadcrumbs crumbs={crumbs} />}
        middle={
          <select className="o-field__input o-pt-filter" aria-label={t('office.filter')} value={filter} onChange={(e) => setFilter(e.target.value as ProposalFilter)}>
            {PROPOSAL_FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`office.proposalFilters.${f}`)}
              </option>
            ))}
          </select>
        }
      />
      <div className="o-content">{body}</div>
      {accepting && <AcceptDialog p={accepting} onClose={() => setAccepting(null)} />}
      {rejecting && (
        <ReasonDialog
          title={t('office.refuseWorker', { name: rejecting.displayName })}
          help={t('office.refuseWorkerHelp')}
          busy={reject.busy}
          refusal={reject.refusal}
          onClose={() => setRejecting(null)}
          cinChoice
          onSend={(note, deleteCin) =>
            void reject.run(
              // one event per proposal and content (money.tsx rule): a retry after a network failure sends the same id
              () => {
                const input = { proposalId: rejecting.id, note, deleteIdNumber: deleteCin };
                return withEvent(`reject|${JSON.stringify(input)}`, (clientEventId) => client.callOp(workersReject, { ...input, clientEventId }), true);
              },
              t('office.refusedDone'),
              () => setRejecting(null),
            )
          }
        />
      )}
      {deletingCin && <DeleteCinDialog p={deletingCin} onClose={() => setDeletingCin(null)} />}
      {card?.idDocumentId && <IdCardDialog documentId={card.idDocumentId} name={card.displayName} onClose={() => setCard(null)} />}
    </div>
  );
}

// ---- M-PT-12 État du mois ----

/** Saves the server's CSV as a file (UTF-8 with a BOM, so a spreadsheet reads the accents). */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv.startsWith('﻿') ? csv : `﻿${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function MonthPage() {
  const { t, i18n } = useTranslation('pointage');
  const client = useApiClient();
  const granted = usePermissions();
  const wages = granted.has('wages.view');
  const employees = granted.has('employees.view');
  const [params, setParams] = useSearchParams();
  const ym = parseMonth(params.get('m'));
  const current = parseMonth(null);
  const siteParam = params.get('site');
  const { sites } = useSites();
  const projectId = sites.some((s) => s.id === siteParam) ? siteParam : null;
  const q = useOp(attendanceMonth, { year: ym.year, month: ym.month, projectId }, { keepPrevious: true });
  const noCnss = useOp(attendanceWithoutCnss, { year: ym.year, month: ym.month });
  // Pointage -> Paie: the payroll month of the same period (only for people who may open Paie). The run of that
  // month when there is one, else the month list where it is opened.
  const payroll = granted.has('payroll.view');
  const runs = useOp(payrollRunsList, {}, { enabled: payroll });
  const run = runs.data?.find((r) => r.year === ym.year && r.month === ym.month && r.kind === 'principal' && r.status !== 'annule');
  const payrollTo = run ? `/a/paie/mois?run=${run.id}` : '/a/paie/mois';
  const crumbs = useCrumbs(null, []);
  const [exporting, setExporting] = useState(false);
  const [exportRefusal, setExportRefusal] = useState<Refusal | null>(null);
  const atCurrent = ym.year === current.year && ym.month === current.month;
  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };
  const doExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportRefusal(null);
    try {
      const out = await client.callOp(attendanceExport, { year: ym.year, month: ym.month });
      downloadCsv(out.filename, out.csv);
    } catch (e) {
      setExportRefusal(refusalOf(e));
    } finally {
      setExporting(false);
    }
  };

  let body;
  if (q.isPending) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <><Empty title={t('month.empty')} help={t('month.emptyHelp')} />
    <Link to="/a/pointage/a-valider" className="o-btn o-btn--primary">{t('seePending')}</Link>
    <p className="o-pt-muted">{t('emptyExport')}</p></>;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list o-pt-month">
          <thead>
            <tr>
              <th className="o-list__head">{t('col.worker')}</th>
              {employees && <th className="o-list__head">{t('col.cin')}</th>}
              {employees && <th className="o-list__head">{t('col.cnss')}</th>}
              <th className="o-list__head o-pt-num">{t('col.days')}</th>
              <th className="o-list__head o-pt-num">{t('col.half')}</th>
              <th className="o-list__head o-pt-num">{t('col.total')}</th>
              <th className="o-list__head o-pt-num">{t('col.overtime')}</th>
              <th className="o-list__head">{t('col.sites')}</th>
              {wages && <th className="o-list__head o-pt-num">{t('col.gross')}</th>}
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.employeeId} className="o-list__row" data-worker={r.employeeId}>
                <td className="o-list__cell" data-label={t('col.worker')}>
                  <span className="o-pt-month__who">
                    <span className="o-pt-face__name">{r.displayName}</span>
                    <span className="o-pt-muted">{[tradeLabel(r.trade), t(`kind.${r.workerKind}`)].filter(Boolean).join(' · ')}</span>
                  </span>
                </td>
                {employees && (
                  <td className="o-list__cell" data-label={t('col.cin')}>
                    {r.idNumber ?? ''}
                    {r.identityStatus === 'waiting' && (
                      <span className="o-pt-chip" data-tone="info">
                        {t('month.identityWaiting')}
                      </span>
                    )}
                    {r.identityStatus === 'rejected' && (
                      <span className="o-pt-chip" data-tone="danger">
                        {t('month.identityRejected')}
                      </span>
                    )}
                  </td>
                )}
                {employees && (
                  <td className="o-list__cell" data-label={t('col.cnss')}>
                    {r.cnssNumber ?? (
                      <span className="o-pt-chip" data-tone="danger">
                        {t('month.noCnss')}
                      </span>
                    )}
                  </td>
                )}
                <td className="o-list__cell o-pt-num" data-label={t('col.days')}>{r.fullDays}</td>
                <td className="o-list__cell o-pt-num" data-label={t('col.half')}>{r.halfDays}</td>
                <td className="o-list__cell o-pt-num o-pt-strong" data-label={t('col.total')}>{formatDays(dayTotal(r.fullDays, r.halfDays))}</td>
                <td className="o-list__cell o-pt-num" data-label={t('col.overtime')}>{r.overtimeMinutes > 0 ? <bdi dir="ltr">{formatMinutes(r.overtimeMinutes)}</bdi> : ''}</td>
                <td className="o-list__cell" data-label={t('col.sites')}>
                  <ul className="o-pt-sites">
                    {r.sites.map((s) => (
                      <li key={s.projectId}>{s.halfDays > 0 ? t('month.siteDaysHalf', { name: s.name, days: s.fullDays, half: s.halfDays }) : t('month.siteDays', { name: s.name, days: s.fullDays })}</li>
                    ))}
                  </ul>
                </td>
                {wages && <td className="o-list__cell o-pt-num" data-label={t('col.gross')}>{r.grossCentimes !== null ? <Money centimes={r.grossCentimes} /> : ''}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  const missing = noCnss.data?.length ?? 0;
  return (
    <div className="o-list-view o-pt" data-bureau="attendance">
      <ControlPanel
        start={<Breadcrumbs crumbs={crumbs} />}
        middle={
          <div className="o-pt-pick" role="group" aria-label={t('month.pick')}>
            <button type="button" className="o-btn o-btn--secondary" aria-label={t('month.prev')} onClick={() => set('m', monthParam(shiftMonth(ym, -1)))}>
              {t('month.prevShort')}
            </button>
            <span className="o-pt-month__label" aria-live="polite">
              {monthLabel(ym, i18n.language)}
            </span>
            <button type="button" className="o-btn o-btn--secondary" aria-label={t('month.next')} disabled={atCurrent} onClick={() => set('m', monthParam(shiftMonth(ym, 1)))}>
              {t('month.nextShort')}
            </button>
            {sites.length > 1 && (
              <select className="o-field__input o-pt-filter" aria-label={t('roll.site')} value={projectId ?? ''} onChange={(e) => set('site', e.target.value || null)}>
                <option value="">{t('month.allSites')}</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        }
        end={
          <button type="button" className={q.data?.length ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'} disabled={exporting} onClick={() => void doExport()}>
            {t('month.export')}
          </button>
        }
      />
      <div className="o-content">
        {missing > 0 && (
          <p className="o-pt-note" data-tone="danger" role="status">
            {t('month.noCnssBanner', { count: missing, names: noCnss.data!.map((r) => r.displayName).join(', ') })}
          </p>
        )}
        <RefusalLine refusal={exportRefusal} />
        {body}
        {payroll && (
          <p className="o-pt-month__next">
            <Link className={q.data?.length ? 'o-btn o-btn--secondary' : 'o-link'} to={payrollTo}>
              {t('month.toPayroll')}
            </Link>
          </p>
        )}
        <p className="o-pt-muted o-pt-month__foot">
          {wages ? t('month.footWages') : t('month.foot')}
          <InfoHint label={t('month.footLabel')}>{wages ? t('month.footWagesInfo') : t('month.footInfo')}</InfoHint>
        </p>
      </div>
    </div>
  );
}
