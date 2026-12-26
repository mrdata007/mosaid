// Marchés › Analyse. Vue d'ensemble, Marché public, Acheteurs et concurrents, Contrats: analyse-full.tsx (1626).
// The other three (plan 2026-11-19 marches-recommendations §3.5 M-MP-60, slice R4; replaces the replica-only stub).
// Gagné / perdu (marches_reco.patterns: sentences built here from key + counts, a table per cut, "trop peu
// pour un taux" when the server sends no rate, the reasons notices are hidden), Prix (marches_reco.price_position:
// "votre prix est en médiane 8 % au-dessus du moins-disant (6 dossiers)", the compared rows, the "non comparables"
// count, our % and the winner's % of the estimate), Anciens résultats (history_list / save / import / delete; the
// paste import follows the bordereau one: read here, previewed, sent whole). Readers: tenders.view (Q3). Writes:
// tenders.manage only (buttons hidden otherwise). Amounts TTC unless the row says HT (Q4). No date maths.
import {
  ANALYSE_MONTHS,
  marchesRecoHistoryDelete,
  marchesRecoHistoryImport,
  marchesRecoHistoryList,
  marchesRecoHistorySave,
  marchesRecoPatterns,
  marchesRecoPricePosition,
  type OpInput,
} from '@erp/contract';
import { useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Dialog } from '../../views/dialog/Dialog';
import { Dropdown } from '../../views/Dropdown';
import { dateText } from '../../views/form/parse';
import { Pager } from '../../views/Pager';
import { InfoLabel } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { grants } from '../permissions';
import {
  CUTS,
  cutName,
  gapText,
  historyDraft,
  historyFields,
  parseHistoryPaste,
  PERIOD_TABS,
  periodOf,
  pctText,
  PRICE_CUTS,
  priceSentence,
  round1,
  tabOf,
  TABS,
  topSentences,
  type CutKind,
  type HistoryDraft,
  type HistoryError,
  type HistoryRow,
  type PatternCut,
  type PriceCut,
} from './analyse-logic';
import { BuyersTab, ContractsTab, MarketTab, OverviewTab } from './analyse-full';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { AddPublicResultDialog } from './bid-price';
import { PvUpload } from './pv-upload';
import { RowActions } from './row-actions';
import { mk, mt, Refusal, Row, useWrite } from './ui';

const SEP = ' · ';

const ak = (s: string) => mk(`analyse.${s}`);
const PAGE_SIZE = 80;
/** The paste preview shows the first rows; the rest is counted ("et 12 autres"), all are sent. */
const PREVIEW_MAX = 50;
const NATURES = ['travaux', 'fournitures', 'services'] as const;
const PROCEDURES = ['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre'] as const;
const BUYER_TYPES = ['etat', 'collectivite', 'etablissement_public', 'autre'] as const;

/** "1 404 000,00 DH TTC" / "… HT". */
const amount = (c: number | null, basis: 'ht' | 'ttc' = 'ttc') => (c === null ? '' : `${formatMoney(c)} ${mt(`analyse.price.basis.${basis}`)}`);

// ---- Gagné / perdu ------------------------------------------------------------------------------------------

function CutTable({ kind, cuts }: { kind: CutKind; cuts: PatternCut[] }) {
  const label = useLabel();
  if (cuts.length === 0) return null;
  const title = label(ak(`cut.${kind}`));
  return (
    <section className="o-mp-analyse__cut" aria-label={title}>
      <h3 className="o-mp-analyse__cut-title">{title}</h3>
      <div className="o-list__scroll mo-tfit" data-sticky-first="" tabIndex={0} role="region" aria-label={title}>
        <table className="o-list o-mp-analyse__table o-mp-cuttable" role="table" aria-label={title}>
          <thead>
            <tr>
              <th className="o-list__head">{label(ak('col.key'))}</th>
              <th className="o-list__head o-mp-num">{label(ak('col.decided'))}</th>
              <th className="o-list__head o-mp-num">{label(ak('col.won'))}</th>
              <th className="o-list__head o-mp-num">{label(ak('col.lost'))}</th>
              <th className="o-list__head o-mp-num">{label(ak('col.rate'))}</th>
            </tr>
          </thead>
          <tbody>
            {cuts.map((c) => (
              <tr key={c.key} className="o-list__row" role="row" data-rate={c.ratePct === null ? undefined : ''} style={c.ratePct === null ? undefined : ({ '--mo-rate': `${c.ratePct}%` } as CSSProperties)}>
                <td className="o-list__cell" role="cell">{cutName(kind, c.key)}</td>
                <td className="o-list__cell o-mp-num" role="cell" data-label={label(ak('col.decided'))}>{c.decided}</td>
                <td className="o-list__cell o-mp-num" role="cell" data-label={label(ak('col.won'))}>{c.won}</td>
                <td className="o-list__cell o-mp-num" role="cell" data-label={label(ak('col.lost'))}>{c.lost}</td>
                <td className="o-list__cell o-mp-num" role="cell" data-label={label(ak('col.rate'))} data-few={c.ratePct === null || undefined}>
                  {c.ratePct === null ? label(ak('rate.few')) : mt('analyse.rate.pct', { pct: c.ratePct })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ResultsTab() {
  const label = useLabel();
  const q = useOp(marchesRecoPatterns, {});
  if (q.isPending) return <Loading rows={5} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  if (p.total === 0) return <Empty title={label(ak('rate.none'))} />;
  return (
    <div className="o-mp-analyse__tab">
      <section className="o-mp-analyse__summary" aria-label={label(ak('tabs.resultats'))}>
        <p className="o-mp-analyse__total">{mt('analyse.rate.total', { count: p.won, total: p.total })}</p>
        <ul className="o-mp-analyse__sentences">
          {topSentences(p, 1).map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </section>
      {CUTS.map((k) => (
        <CutTable key={k} kind={k} cuts={p[k]} />
      ))}
      <section className="o-mp-analyse__cut" aria-label={label(ak('dismiss.title'))}>
        <h3 className="o-mp-analyse__cut-title">{label(ak('dismiss.title'))}</h3>
        {p.dismissReasons.length === 0 ? (
          <p className="o-mp-muted">{label(ak('dismiss.none'))}</p>
        ) : (
          <ul className="o-mp-analyse__sentences">
            {p.dismissReasons.map((d) => (
              <li key={d.reason}>{mt('analyse.dismiss.count', { reason: mt(`reco.dismissReason.${d.reason}`), count: d.count })}</li>
            ))}
          </ul>
        )}
      </section>
      <p className="o-mp-reco__standing">
        <InfoLabel text={label(ak('standingLabel'))} info={label(ak('standing'))} />
      </p>
    </div>
  );
}

// ---- Prix ---------------------------------------------------------------------------------------------------

/** One cut: per group with a median its name, the gap big and a short bar (the full sentence is kept for screen
 * readers); the groups with too few files are folded. */
function PriceGroup({ kind, cuts, scale }: { kind: (typeof PRICE_CUTS)[number]; cuts: PriceCut[]; scale: number }) {
  const label = useLabel();
  const few = cuts.filter((c) => c.medianGapPct === null);
  return (
    <div className="o-mp-analyse__price-cut">
      <h3 className="o-mp-analyse__cut-title">{label(ak(`cut.${kind}`))}</h3>
      <ul className="o-mp-analyse__gaps">
        {cuts.map((c) => {
          if (c.medianGapPct === null) return null;
          const m = round1(c.medianGapPct);
          const side = m > 0 ? 'above' : m < 0 ? 'below' : 'level';
          return (
            <li key={c.key} data-median={side}>
              <span className="o-sr-only">{priceSentence(kind, c)}</span>
              <span className="o-mp-analyse__gap" aria-hidden="true">
                <span className="o-mp-analyse__gap-name">{cutName(kind, c.key)}</span>
                <strong className="o-mp-analyse__gap-pct" dir="ltr">
                  {gapText(m)}
                </strong>
                <span className="o-mp-analyse__gap-bar">
                  <span style={{ inlineSize: `${(Math.abs(m) / scale) * 100}%` }} />
                </span>
                <span className="o-mp-analyse__gap-note">
                  {side === 'above' ? '▲' : side === 'below' ? '▼' : '='} {mt(`analyse.price.short.${side}`)}{SEP}{mt('analyse.price.files', { n: c.n })}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {few.length > 0 && (
        <details className="o-mp-analyse__few">
          <summary>{mt('analyse.price.fewFold', { n: few.length })}</summary>
          <ul className="o-mp-analyse__sentences">
            {few.map((c) => (
              <li key={c.key}>{priceSentence(kind, c)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function PriceTab() {
  const label = useLabel();
  const q = useOp(marchesRecoPricePosition, {});
  if (q.isPending) return <Loading rows={5} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  if (p.rows.length === 0 && p.notComparable === 0) return <Empty title={label(ak('price.none'))} />;
  // one scale for every bar of the tab; 10 % at least, so a small gap stays a small bar
  const scale = Math.max(10, ...PRICE_CUTS.flatMap((k) => p[k].map((c) => Math.abs(round1(c.medianGapPct ?? 0)))));
  return (
    <div className="o-mp-analyse__tab">
      <section className="o-mp-analyse__summary" aria-label={label(ak('tabs.prix'))}>
        {PRICE_CUTS.map((k) => (p[k].length === 0 ? null : <PriceGroup key={k} kind={k} cuts={p[k]} scale={scale} />))}
        {p.oursPctOfEstimate !== null && p.winnerPctOfEstimate !== null && <p>{mt('analyse.price.estimate', { ours: pctText(p.oursPctOfEstimate), winner: pctText(p.winnerPctOfEstimate) })}</p>}
        {p.notComparable > 0 && <p className="o-mp-muted">{mt('analyse.price.notComparable', { count: p.notComparable })}</p>}
      </section>
      {p.rows.length > 0 && (
        <section className="o-mp-analyse__cut" aria-label={label(ak('price.rows'))}>
          <h3 className="o-mp-analyse__cut-title">{label(ak('price.rows'))}</h3>
          <p className="o-mp-muted">{label(ak('price.ttc'))}</p>
          <div className="o-list__scroll mo-tfit" data-sticky-first="" tabIndex={0} role="region" aria-label={label(ak('price.rows'))}>
            <table className="o-list o-mp-analyse__table" aria-label={label(ak('price.rows'))}>
              <thead>
                <tr>
                  <th className="o-list__head">{label(ak('price.col.date'))}</th>
                  <th className="o-list__head">{label(ak('price.col.object'))}</th>
                  <th className="o-list__head o-mp-num">{label(ak('price.col.ours'))}</th>
                  <th className="o-list__head o-mp-num">{label(ak('price.col.winner'))}</th>
                  <th className="o-list__head o-mp-num">{label(ak('price.col.gap'))}</th>
                </tr>
              </thead>
              <tbody>
                {p.rows.map((r) => (
                  <tr key={`${r.source}-${r.id}`} className="o-list__row">
                    <td className="o-list__cell" dir="ltr">
                      {dateText(r.decidedOn)}
                    </td>
                    <td className="o-list__cell">{r.object}</td>
                    <td className="o-list__cell o-mp-num">{amount(r.ourAmountCentimes, r.amountsBasis)}</td>
                    <td className="o-list__cell o-mp-num">{amount(r.winningAmountCentimes, r.amountsBasis)}</td>
                    <td className="o-list__cell o-mp-num" dir="ltr">
                      {gapText(r.gapPct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <p className="o-mp-reco__standing">
        <InfoLabel text={label(ak('standingLabel'))} info={label(ak('standing'))} />
      </p>
    </div>
  );
}

// ---- Anciens résultats --------------------------------------------------------------------------------------

function HistoryDialog({ row, onClose }: { row: HistoryRow | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [d, setD] = useState<HistoryDraft>(() => historyDraft(row));
  const [errors, setErrors] = useState<HistoryError[]>([]);
  const set = <K extends keyof HistoryDraft>(k: K, v: HistoryDraft[K]) => (setD((x) => ({ ...x, [k]: v })), setErrors([]));
  const submit = () => {
    const r = historyFields(d);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    const entryId = row?.id ?? null;
    // one clientEventId per content while its outcome is unknown: a retry after a lost answer replays it
    void w.run(() => withTenderEvent(contentKey('reco.history', entryId ?? 'new', r.fields), (clientEventId) => client.callOp(marchesRecoHistorySave, { clientEventId, entryId, fields: r.fields }), CONTENT_EVENT_MS), onClose, ak('history.saved'));
  };
  const text = (k: 'decidedOn' | 'reference' | 'buyerName' | 'place' | 'object' | 'estimate' | 'ours' | 'winner' | 'rank' | 'note', field: string, ltr = false) => (
    <Row labelKey={ak(`history.field.${field}`)}>
      {(id) => <input id={id} className="o-field__input" dir={ltr ? 'ltr' : undefined} aria-invalid={errors.includes(k as HistoryError) || undefined} value={d[k]} onChange={(e) => set(k, e.target.value)} />}
    </Row>
  );
  const select = (k: 'result' | 'nature' | 'procedure' | 'buyerType' | 'basis', field: string, values: readonly string[], word: (v: string) => string, empty = false) => (
    <Row labelKey={ak(`history.field.${field}`)}>
      {(id) => (
        <select id={id} className="o-field__input" value={d[k]} onChange={(e) => set(k, e.target.value as never)}>
          {empty && <option value="">{label(ak('history.field.none'))}</option>}
          {values.map((v) => (
            <option key={v} value={v}>
              {word(v)}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
  return (
    <Dialog
      title={label(ak(row ? 'history.dialogEdit' : 'history.dialogNew'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('qualifications.save')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      {text('decidedOn', 'decidedOn', true)}
      {select('result', 'result', ['gagne', 'perdu'], (v) => mt(`analyse.history.result.${v}`))}
      {select('nature', 'nature', NATURES, (v) => mt(`nature.${v}`))}
      {text('buyerName', 'buyerName')}
      {select('buyerType', 'buyerType', BUYER_TYPES, (v) => mt(`analyse.key.buyerType.${v}`), true)}
      {text('object', 'object')}
      {text('estimate', 'estimate', true)}
      {text('ours', 'ours', true)}
      {text('winner', 'winner', true)}
      {select('basis', 'basis', ['ttc', 'ht'], (v) => mt(`analyse.price.basis.${v}`))}
      {text('rank', 'rank', true)}
      {select('procedure', 'procedure', PROCEDURES, (v) => mt(`procedure.${v}`), true)}
      {text('reference', 'reference')}
      {text('place', 'place')}
      {text('note', 'note')}
      {errors.length > 0 && (
        <ul className="o-field__error o-mp-profile__errors" role="alert">
          {errors.map((e) => (
            <li key={e}>{mt(`analyse.history.error.${e}`)}</li>
          ))}
        </ul>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** Old results pasted from a spreadsheet: read here, shown as a preview, sent whole (history_import, all or nothing). */
function HistoryPasteDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [text, setText] = useState('');
  const read = text.trim() ? parseHistoryPaste(text) : null;
  const okToSend = read !== null && read.errors.length === 0 && read.rows.length > 0;
  const send = () => {
    if (!read || !okToSend) return;
    void w.run(() => withTenderEvent(contentKey('reco.history_import', 'paste', read.rows), (clientEventId) => client.callOp(marchesRecoHistoryImport, { clientEventId, rows: read.rows }), CONTENT_EVENT_MS), onClose, ak('paste.done'));
  };
  return (
    <Dialog
      title={label(ak('paste.title'))}
      onClose={onClose}
      buttons={[
        { label: read && okToSend ? mt('analyse.paste.submit', { count: read.rows.length }) : label(ak('paste.submitNone')), primary: true, onClick: send, disabled: w.busy || !okToSend },
        { label: label('views:dialog.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{label(ak('paste.help'))}</p>
      <Row labelKey={ak('paste.area')} info={label(ak('paste.info'))}>{(id) => <textarea id={id} className="o-field__input o-field__textarea o-mp-paste" value={text} onChange={(e) => setText(e.target.value)} />}</Row>
      {read && read.errors.length > 0 && (
        <ul className="o-mp-errors" role="alert">
          {read.errors.map((e) => (
            <li key={`${e.row}-${e.reason}`}>{mt(`analyse.paste.error.${e.reason}`, { row: e.row })}</li>
          ))}
        </ul>
      )}
      {read && read.rows.length > 0 && (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(ak('paste.preview'))}>
          <table className="o-mp-table o-mp-preview" aria-label={label(ak('paste.preview'))}>
            <thead>
              <tr>
                <th>{label(ak('history.col.date'))}</th>
                <th>{label(ak('history.col.result'))}</th>
                <th>{label(ak('history.col.buyer'))}</th>
                <th>{label(ak('history.col.object'))}</th>
                <th>{label(ak('history.col.ours'))}</th>
                <th>{label(ak('history.col.winner'))}</th>
              </tr>
            </thead>
            <tbody>
              {read.rows.slice(0, PREVIEW_MAX).map((r, i) => (
                <tr key={i}>
                  <td dir="ltr">{dateText(r.decidedOn)}</td>
                  <td>{mt(`analyse.history.result.${r.result}`)}</td>
                  <td>{r.buyerName}</td>
                  <td>{r.object}</td>
                  <td>{amount(r.ourAmountCentimes ?? null, r.amountsBasis)}</td>
                  <td>{amount(r.winningAmountCentimes ?? null, r.amountsBasis)}</td>
                </tr>
              ))}
              {read.rows.length > PREVIEW_MAX && (
                <tr className="o-mp-analyse__more">
                  <td colSpan={6}>{mt('analyse.paste.more', { count: read.rows.length - PREVIEW_MAX })}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

function HistoryTab({ canManage }: { canManage: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [page, setPage] = useState(1);
  const input: OpInput<typeof marchesRecoHistoryList> = { filters: [], groupBy: null, search: null, sort: { field: 'decided', dir: 'desc' }, offset: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE };
  const q = useOp(marchesRecoHistoryList, input, { keepPrevious: true });
  const [editing, setEditing] = useState<HistoryRow | 'new' | null>(null);
  const [pasting, setPasting] = useState(false);
  const [publicResult, setPublicResult] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<HistoryRow | null>(null);
  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.total === 0) body = <Empty title={label(ak('history.empty'))} />;
  else
    body = (
      <div className="o-list__scroll mo-tfit" data-sticky-first="" tabIndex={0} role="region" aria-label={label(ak('tabs.anciens'))}>
        <table className="o-list o-mp-analyse__table o-mp-history" role="table" aria-label={label(ak('tabs.anciens'))}>
          <thead>
            <tr>
              <th className="o-list__head">{label(ak('history.col.date'))}</th>
              <th className="o-list__head">{label(ak('history.col.result'))}</th>
              <th className="o-list__head">{label(ak('history.col.nature'))}</th>
              <th className="o-list__head">{label(ak('history.col.buyer'))}</th>
              <th className="o-list__head">{label(ak('history.col.object'))}</th>
              <th className="o-list__head o-mp-num">{label(ak('history.col.ours'))}</th>
              <th className="o-list__head o-mp-num">{label(ak('history.col.winner'))}</th>
              {canManage && <th className="o-list__head" aria-label={label(mk('qualifications.actions'))} />}
            </tr>
          </thead>
          <tbody>
            {q.data.rows.map((r) => (
              <tr key={r.id} className="o-list__row" role="row">
                <td className="o-list__cell" role="cell" data-col="date" dir="ltr">
                  {dateText(r.decidedOn)}
                </td>
                <td className="o-list__cell" role="cell" data-col="result">
                  <span className="o-mp-chip" data-tone={r.result === 'gagne' ? 'green' : 'grey'}>
                    {mt(`analyse.history.result.${r.result}`)}
                  </span>
                </td>
                <td className="o-list__cell" role="cell" data-col="nature">{mt(`nature.${r.nature}`)}</td>
                <td className="o-list__cell" role="cell" data-col="buyer">{r.buyerName}</td>
                <td className="o-list__cell" role="cell" data-col="object">{r.object}</td>
                <td className="o-list__cell o-mp-num" role="cell" data-col="ours" data-label={label(ak('history.col.ours'))}>{amount(r.ourAmountCentimes, r.amountsBasis)}</td>
                <td className="o-list__cell o-mp-num" role="cell" data-col="winner" data-label={label(ak('history.col.winner'))}>{amount(r.winningAmountCentimes, r.amountsBasis)}</td>
                {canManage && (
                  <td className="o-list__cell o-mp-rowbtns" role="cell" data-col="actions">
                    {r.result !== 'public' && (
                      <button type="button" className="o-btn o-btn--link" aria-label={mt('analyse.history.edit', { name: r.object })} onClick={() => setEditing(r)}>
                        {label(mk('edit'))}
                      </button>
                    )}
                    <RowActions name={r.object} actions={[{ label: mt('analyse.history.delete', { name: r.object }), onSelect: () => setDeleting(r) }]} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <div className="o-mp-analyse__tab">
      <div className="o-mp-analyse__bar">
        {canManage ? (
          <>
            <Dropdown button={label(ak('history.addMenu'))} buttonClassName="o-btn o-btn--primary" menuClassName="o-menu">
              {(close) =>
                (
                  [
                    [label(ak('history.add')), () => setEditing('new')],
                    [label(ak('history.paste')), () => setPasting(true)],
                    [label(ak('history.addPublic')), () => setPublicResult(true)],
                    [label(mk('pv.upload')), () => setUploading(true)],
                  ] as const
                ).map(([text, open]) => (
                  <button key={text} type="button" role="menuitem" className="o-menu__item" onClick={() => (close(), open())}>
                    {text}
                  </button>
                ))
              }
            </Dropdown>
            {uploading && <PvUpload standalone startOpen />}
          </>
        ) : (
          <p className="o-mp-muted">{label(ak('history.readOnly'))}</p>
        )}
        {q.data && q.data.total > PAGE_SIZE && <Pager page={page} pageSize={PAGE_SIZE} total={q.data.total} onPage={setPage} />}
      </div>
      {body}
      {editing && <HistoryDialog row={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {pasting && <HistoryPasteDialog onClose={() => setPasting(false)} />}
      {publicResult && <AddPublicResultDialog onClose={() => setPublicResult(false)} onSaved={() => setPublicResult(false)} />}
      {deleting && (
        <Dialog
          title={label(ak('history.deleteTitle'))}
          onClose={() => setDeleting(null)}
          buttons={[
            { label: label(mk('delete')), destructive: true, disabled: w.busy, onClick: () => void w.run(() => client.callOp(marchesRecoHistoryDelete, { entryId: deleting.id }), () => setDeleting(null), ak('history.deleted')) },
            { label: label('views:dialog.cancel' as LabelKey), onClick: () => setDeleting(null) },
          ]}
        >
          <p className="o-mp-dialog__text">{mt('analyse.history.deleteBody', { name: deleting.object })}</p>
          <Refusal error={w.error} />
        </Dialog>
      )}
    </div>
  );
}

// ---- M-MP-60 page -------------------------------------------------------------------------------------------

export function AnalysePage() {
  const label = useLabel();
  const a = useAction();
  const codes = usePermissions();
  const canManage = grants(codes, ['tenders.manage']);
  const seesContracts = grants(codes, ['contracts.view']);
  const [params, setParams] = useSearchParams();
  const asked = tabOf(params.get('tab'));
  const tab = asked === 'contrats' && !seesContracts ? 'ensemble' : asked;
  const period = periodOf(params);
  // the period and the nature stay chosen from one tab to the next
  const set = (key: string, value: string | null) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  return (
    <div className="o-list-view o-mp-page o-mp-analyse" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-mp-reco__toolbar">
        <div className="o-mp-reco__tabs" role="tablist" aria-label={label(ak('tabs.label'))}>
          {TABS.filter((t) => t !== 'contrats' || seesContracts).map((t) => (
            <button key={t} type="button" role="tab" className="o-mp-reco__tab-btn" aria-selected={t === tab} onClick={() => set('tab', t === 'ensemble' ? null : t)}>
              {label(ak(`tabs.${t}`))}
            </button>
          ))}
        </div>
      </div>
      <div className="o-content o-mp-analyse__content" role="tabpanel" aria-label={label(ak(`tabs.${tab}`))}>
        {PERIOD_TABS.includes(tab) && (
          <div className="o-mp-full__filters">
            <label>
              {label(ak('full.period'))}
              <select className="o-field__input" value={period.months} onChange={(e) => set('mois', e.target.value === '12' ? null : e.target.value)}>
                {ANALYSE_MONTHS.map((m) => (
                  <option key={m} value={m}>
                    {mt(`analyse.full.months.m${m}`)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {label(ak('history.col.nature'))}
              <select className="o-field__input" value={period.nature ?? ''} onChange={(e) => set('nature', e.target.value || null)}>
                <option value="">{label(ak('full.allNatures'))}</option>
                {NATURES.map((n) => (
                  <option key={n} value={n}>
                    {mt(`nature.${n}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {tab === 'ensemble' && <OverviewTab period={period} />}
        {tab === 'marche' && <MarketTab period={period} />}
        {tab === 'acheteurs' && <BuyersTab period={period} />}
        {tab === 'contrats' && <ContractsTab />}
        {tab === 'resultats' && <ResultsTab />}
        {tab === 'prix' && <PriceTab />}
        {tab === 'anciens' && <HistoryTab canManage={canManage} />}
      </div>
    </div>
  );
}
