// The tabs of the tender form (M-MP-10; Verdict MP1 W10a): Résumé (J-n, the "prêt à déposer ?" list, the bid
// check), Lots, Dossier (papers per envelope with their state on the submission day), Bordereau des prix (lines HT
// only, the foot per lot = Total HT / TVA x % / Total TTC from tender_lines.list totals: the web adds nothing up,
// rule 4; the cost column and "Prix depuis l'estimation" only with canSeeCosts, rule 5; lines pasted from a
// spreadsheet, preview then all or nothing), Résultat (MP1b: the filing time as the server's Casablanca text
// submittedAtLocal, the portal receipt linked to the tender). Every write re-reads the record and its lists. A filed or
// closed tender is read-only (rule 9).
import { isolated, isolatedLabel } from '../../i18n/format';
import { withArabic } from '../../i18n';
import {
  driveDocumentsList,
  guaranteesGet,
  guaranteesList,
  productsList,
  tenderLinesDelete,
  tenderLinesImport,
  tenderLinesList,
  tenderLinesPriceFromEstimate,
  tenderLinesPriceFromCalc,
  tenderLinesSave,
  tenderLotsDelete,
  tenderLotsSave,
  tenderRequirementsApplyTemplate,
  tenderRequirementsAttach,
  tenderRequirementsDelete,
  tenderRequirementsList,
  tenderRequirementsSave,
  vatRates,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { useQueries } from '@tanstack/react-query';
import { Fragment, lazy, Suspense, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp, opKey } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { moneyInput, parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import { InfoHint } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { DocTypeField, docTypeName, docTypeOf, docTypeValue, type DocTypeValue } from '../documents/Inspector';
import { grants } from '../permissions';
import { isRetiredRate } from '../vat-rates-2026';
import { allReady, cautionsAsked, checkWordKey, deadlinePassed, importFields, isReadOnly, localText, parsePasted, parsePercentBp, parseWhole, rateText, readiness, readyKey, type CautionAsked, type Lines, type ReadyItem, type Tender } from './logic';
import { AddPublicResultButton, BidPriceCard } from './bid-price';
import { PvUpload } from './pv-upload';
import { RowActions } from './row-actions';
import { useCalcTenderPricing } from '../calculateur/bridge-rights';
import { DeadlineChip, mk, mt, Refusal, Row, useWrite } from './ui';
import { LOTS, TENDER } from './refusals';
import { tenderPaperLabel } from '../../i18n/seed-label';

const TenderCalc = lazy(() => withArabic(import('../calculateur/connections')).then(m => ({ default: m.TenderCalc })));

const ENVELOPES = ['administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere'] as const;
const editable = (rec: Tender) => rec.canManage && !isReadOnly(rec.stage);

// ---- the gate's reads (shared with the file dialog) -----------------------------------------------------

/** Lines, the provisoires and their check state: what "prêt à déposer ?" is drawn from (rule 6). */
export function useGate(rec: Tender) {
  const lines = useOp(tenderLinesList, { tenderId: rec.id });
  const gl = useOp(guaranteesList, { tenderId: rec.id, contractId: null, filters: [], groupBy: null, search: null, sort: { field: 'created', dir: 'desc' }, offset: 0, limit: 80, groupKey: null });
  const provisoires = (gl.data?.rows ?? []).filter((g) => g.kind === 'provisoire');
  const client = useApiClient();
  const gets = useQueries({ queries: provisoires.map((g) => ({ queryKey: opKey(guaranteesGet, { guaranteeId: g.id }), queryFn: () => client.callOp(guaranteesGet, { guaranteeId: g.id }) })) });
  const withCheck = provisoires.map((g, i) => ({ id: g.id, lotId: g.lotId, status: g.status, checkState: gets[i]?.data?.checkState ?? 'none', checkRedo: gets[i]?.data?.checkRedo ?? false }));
  const cautions: CautionAsked[] = cautionsAsked(rec, withCheck);
  const pending = lines.isPending || gl.isPending || gets.some((g) => g.isPending);
  const error = lines.error ?? gl.error ?? gets.find((g) => g.isError)?.error ?? null;
  const items = readiness(rec, lines.data ?? null, cautions);
  return { pending, error, items, cautions, lines: lines.data ?? null, retry: () => (void lines.refetch(), void gl.refetch()) };
}

/** The list itself: one line per gate item, green tick or the red / orange sentence (never a bare error code). */
export function ReadyList({ items }: { items: readonly ReadyItem[] }) {
  return (
    <ul className="o-mp-ready" aria-label={mt('ready.title')}>
      {items.map((i) => (
        <li key={i.id} className="o-mp-ready__item" data-ok={i.ok || undefined} data-tone={i.ok ? 'green' : i.orange ? 'orange' : 'red'}>
          <span className="o-mp-ready__mark" aria-hidden="true" />
          <span>{mt(readyKey(i), { count: i.n })}</span>
        </li>
      ))}
    </ul>
  );
}

// ---- Résumé ---------------------------------------------------------------------------------------------

export function SummaryPanel({ rec }: { rec: Tender }) {
  const label = useLabel();
  const gate = useGate(rec);
  const total = gate.lines?.totals.find((t) => t.isTotal);
  return (
    <div className="o-mp-tab">
      <div className="o-mp-summary">
        <div className="o-mp-summary__deadline">
          <span className="o-mp-muted">{label(mk('fields.deadline'))}</span>
          <strong dir="ltr">{localText(rec.submissionDeadlineLocal) || label(mk('summary.noDeadline'))}</strong>
          <DeadlineChip daysLeft={rec.daysLeft} chip={rec.deadlineChip} />
        </div>
        {total && total.priceLines > 0 && (
          <div className="o-mp-summary__bid">
            <span className="o-mp-muted">{label(mk('summary.bidTtc'))}</span>
            <strong>
              <Money centimes={total.ttcCentimes} />
            </strong>
          </div>
        )}
        <div className="o-mp-summary__check" data-state={rec.checkState} data-redo={(rec.checkState === 'none' && rec.checkRedo) || undefined}>
          <span className="o-mp-muted">{label(mk('summary.check'))}</span>
          <strong>{label(mk(checkWordKey(rec)))}</strong>
        </div>
        {rec.portalUrl && (
          <a className="o-mp-link" href={rec.portalUrl} target="_blank" rel="noreferrer noopener">
            {label(mk('card.notice'))}
          </a>
        )}
      </div>
      <BidPriceCard tenderId={rec.id} lots={rec.lots} />
      {!isReadOnly(rec.stage) && (
        <section className="o-mp-gate" aria-label={label(mk('ready.title'))}>
          <h3 className="o-mp-h3">{label(mk('ready.title'))}</h3>
          {deadlinePassed(rec) && (
            <p className="o-mp-warn" role="status">
              {label(mk('ready.passed'))}
            </p>
          )}
          {gate.pending ? <Loading rows={3} /> : gate.error ? <ErrorState error={gate.error} onRetry={gate.retry} /> : <ReadyList items={gate.items} />}
          {!gate.pending && !gate.error && allReady(gate.items) && <p className="o-mp-ok">{label(mk('ready.allOk'))}</p>}
        </section>
      )}
    </div>
  );
}

// ---- Lots -----------------------------------------------------------------------------------------------

type Lot = Tender['lots'][number];

export function LotsPanel({ rec }: { rec: Tender }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [editing, setEditing] = useState<Lot | 'new' | null>(null);
  const can = editable(rec);
  // S2-3: each lot's result once the tender is decided (gagné / perdu per lot)
  const withResult = rec.lots.some((l) => l.result !== null);
  // 0506: each lot's qualification and agréments as the notice stated them (columns only when one lot has them)
  const withQualification = rec.lots.some((l) => l.qualificationText !== null);
  const withAgrements = rec.lots.some((l) => l.agrements !== null);
  return (
    <div className="o-mp-tab">
      {rec.lots.length === 0 ? (
        <Empty help={label(mk('lots.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('tabs.lots'))}>
          <table className="o-mp-table" aria-label={label(mk('tabs.lots'))}>
            <thead>
              <tr>
                <th>{label(mk('lots.no'))}</th>
                <th>{label(mk('lots.object'))}</th>
                <th className="o-mp-num">{label(mk('fields.estimate'))}</th>
                <th className="o-mp-num">{label(mk('fields.caution'))}</th>
                {withQualification && <th>{label(mk('lots.qualification'))}</th>}
                {withAgrements && <th>{label(mk('lots.agrements'))}</th>}
                <th>{label(mk('lots.weBid'))}</th>
                {withResult && <th>{label(mk('lots.result'))}</th>}
                {can && <th className="o-mp-end" />}
              </tr>
            </thead>
            <tbody>
              {rec.lots.map((l) => (
                <tr key={l.id}>
                  <td dir="ltr">{l.lotNo}</td>
                  <td>{l.object}</td>
                  <td className="o-mp-num">{l.estimateCentimes !== null && <Money centimes={l.estimateCentimes} />}</td>
                  <td className="o-mp-num">{l.cautionCentimes !== null && <Money centimes={l.cautionCentimes} />}</td>
                  {withQualification && <td>{l.qualificationText}</td>}
                  {withAgrements && <td>{l.agrements}</td>}
                  <td>{label(mk(l.weBid ? 'lots.yes' : 'lots.no_'))}</td>
                  {withResult && (
                    <td>
                      {l.result && (
                        <span className="o-mp-pill" data-tone={l.result === 'gagne' ? 'green' : 'red'}>
                          {label(mk(`lots.result_${l.result}`))}
                        </span>
                      )}
                    </td>
                  )}
                  {can && (
                    <td className="o-mp-end">
                      <button type="button" className="o-btn o-btn--link" onClick={() => setEditing(l)}>
                        {label(mk('edit'))}
                      </button>
                      <RowActions name={l.object} actions={[{
                        label: label(mk('delete')), description: mt('deleteLotBody', { name: l.object }),
                        onSelect: () => void w.run(() => client.callOp(tenderLotsDelete, { lotId: l.id }), () => undefined, mk('deleted')),
                      }]} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Refusal error={w.error} keys={LOTS} />
      {can && (
        <div className="o-mp-buttons">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing('new')}>
            {label(mk('lots.add'))}
          </button>
        </div>
      )}
      <BidPriceCard tenderId={rec.id} lots={rec.lots} preferLot />
      {editing && <LotDialog rec={rec} lot={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function LotDialog({ rec, lot, onClose }: { rec: Tender; lot: Lot | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const next = Math.max(0, ...rec.lots.map((l) => l.lotNo)) + 1;
  const [no, setNo] = useState(String(lot?.lotNo ?? next));
  const [object, setObject] = useState(lot?.object ?? '');
  const [estimate, setEstimate] = useState(lot?.estimateCentimes != null ? moneyInput(lot.estimateCentimes) : '');
  const [caution, setCaution] = useState(lot?.cautionCentimes != null ? moneyInput(lot.cautionCentimes) : '');
  const [weBid, setWeBid] = useState(lot?.weBid ?? true);
  const [bad, setBad] = useState(false);
  const submit = () => {
    const e = estimate.trim() ? parseMoney(estimate) : null;
    const c = caution.trim() ? parseMoney(caution) : null;
    const n = parseWhole(no, 1, 999);
    if (!object.trim() || n === null || (estimate.trim() && e === null) || (caution.trim() && c === null)) {
      setBad(true);
      return;
    }
    void w.run(() => client.callOp(tenderLotsSave, { tenderId: rec.id, ...(lot ? { lotId: lot.id } : {}), lotNo: n, object: object.trim(), estimateCentimes: e, cautionCentimes: c, weBid }), onClose);
  };
  return (
    <Dialog
      title={label(mk(lot ? 'lots.edit' : 'lots.add'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('lots.no')}>{(id) => <input id={id} className="o-field__input" inputMode="numeric" value={no} onChange={(e) => (setNo(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={mk('lots.object')}>{(id) => <input id={id} className="o-field__input" value={object} onChange={(e) => (setObject(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={mk('fields.estimate')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={estimate} onChange={(e) => (setEstimate(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={mk('fields.caution')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={caution} onChange={(e) => (setCaution(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={mk('lots.weBid')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={weBid} onChange={(e) => setWeBid(e.target.checked)} />}</Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(mk('lots.invalid'))}
        </p>
      )}
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

// ---- Dossier (papers) -----------------------------------------------------------------------------------

type Paper = OpOutput<typeof tenderRequirementsList>['rows'][number];

export function PapersPanel({ rec }: { rec: Tender }) {
  const label = useLabel();
  const client = useApiClient();
  const q = useOp(tenderRequirementsList, { tenderId: rec.id });
  const w = useWrite();
  const [attach, setAttach] = useState<Paper | null>(null);
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  const can = editable(rec);
  const applyTemplate = () =>
    void w.run(
      async () => {
        const { added } = await client.callOp(tenderRequirementsApplyTemplate, { tenderId: rec.id });
        // S2-6: nothing added is said as such, never "Fait."
        if (added === 0) toast.warning(label(mk('papers.templateNone')));
        else toast.success(mt('papers.templateAdded', { count: added }));
      },
      () => undefined,
      null,
    );
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = q.data.rows;
  const save = (r: Paper, fields: OpInput<typeof tenderRequirementsSave>['fields']) => void w.run(() => client.callOp(tenderRequirementsSave, { tenderId: rec.id, requirementId: r.id, fields }), () => undefined);
  return (
    <div className="o-mp-tab">
      <p className="o-mp-papers__count">
        {mt('papers.count', { ready: q.data.ready, total: q.data.total })}
        {q.data.expired > 0 && <span className="o-mp-pill" data-tone="orange">{mt('papers.expired', { count: q.data.expired })}</span>}
        {q.data.missing > 0 && <span className="o-mp-pill" data-tone="red">{mt('papers.missing', { count: q.data.missing })}</span>}
      </p>
      {rows.length === 0 ? (
        <Empty help={label(mk('papers.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('tabs.papers'))}>
          <table className="o-mp-table" aria-label={label(mk('tabs.papers'))}>
            <thead>
              <tr>
                <th>{label(mk('papers.label'))}</th>
                <th>{label(mk('papers.lot'))}</th>
                <th>{label(mk('papers.askedFrom'))}</th>
                <th>{label(mk('papers.state'))}</th>
                <th>{label(mk('papers.document'))}</th>
                {can && <th className="o-mp-end" />}
              </tr>
            </thead>
            <tbody>
              {ENVELOPES.filter((e) => rows.some((r) => r.envelope === e)).map((env) => (
                <Fragment key={env}>
                  <tr className="o-mp-table__section">
                    <th colSpan={can ? 6 : 5}>{label(mk(`envelope.${env}`))}</th>
                  </tr>
                  {rows
                    .filter((r) => r.envelope === env)
                    .map((r) => (
                      <tr key={r.id} data-state={r.state}>
                        <td>{tenderPaperLabel(r.label)}</td>
                        <td dir="ltr">{r.lotNo ?? ''}</td>
                        <td>{label(mk(`askedFrom.${r.askedFrom}`))}</td>
                        <td>
                          <span className="o-mp-pill" data-tone={STATE_TONE[r.state]}>
                            {label(mk(`paperState.${r.state}`))}
                          </span>
                        </td>
                        <td>
                          {r.documentName ?? ''}
                          {r.documentExpiresOn && <span className="o-mp-muted"> {mt('papers.expiresOn', { date: r.documentExpiresOn.split('-').reverse().join('/') })}</span>}
                        </td>
                        {can && (
                          <td className="o-mp-end">
                            {r.docType === null && !r.notApplicable && (
                              <label className="o-mp-inline">
                                <input type="checkbox" className="o-check" checked={r.markedReady} onChange={(e) => save(r, { markedReady: e.target.checked })} />
                                {label(mk('papers.ready'))}
                              </label>
                            )}
                            <label className="o-mp-inline">
                              <input type="checkbox" className="o-check" checked={r.notApplicable} onChange={(e) => save(r, { notApplicable: e.target.checked })} />
                              {label(mk('papers.notApplicable'))}
                            </label>
                            <button type="button" className="o-btn o-btn--link" onClick={() => setAttach(r)}>
                              {label(mk(r.documentId ? 'papers.change' : 'papers.attach'))}
                            </button>
                            <RowActions name={tenderPaperLabel(r.label)} actions={[
                              ...(r.documentId ? [{
                                label: label(mk('papers.detach')), description: mt('detachPaperBody', { name: tenderPaperLabel(r.label) }),
                                onSelect: () => void w.run(() => client.callOp(tenderRequirementsAttach, { requirementId: r.id, documentId: null }), () => undefined),
                              }] : []),
                              {
                                label: label(mk('delete')), description: mt('deletePaperBody', { name: tenderPaperLabel(r.label) }),
                                onSelect: () => void w.run(() => client.callOp(tenderRequirementsDelete, { requirementId: r.id }), () => undefined, mk('deleted')),
                              },
                            ]} />
                          </td>
                        )}
                      </tr>
                    ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Refusal error={w.error} keys={TENDER} />
      {can && (
        <div className="o-mp-buttons">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {label(mk('papers.add'))}
          </button>
          <button type="button" className="o-btn o-btn--secondary" onClick={applyTemplate}>
            {label(mk('papers.template'))}
          </button>
        </div>
      )}
      {attach && <AttachDialog paper={attach} onClose={() => setAttach(null)} />}
      {adding && <PaperDialog rec={rec} onClose={() => setAdding(false)} />}
    </div>
  );
}

const STATE_TONE = { pret: 'green', expire: 'orange', manquant: 'red', sans_objet: 'grey' } as const;

/** Joindre: a Drive document the caller can read, of the paper's type when it has one (drive_documents.list). */
function AttachDialog({ paper, onClose }: { paper: Paper; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const w = useWrite();
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState('');
  const q = useOp(
    driveDocumentsList,
    {
      filters: [],
      groupBy: paper.docType ? 'doc_type' : null,
      groupKey: paper.docType ? { value: paper.docType } : null,
      search: text.trim() ? { field: 'name', text: text.trim() } : null,
      sort: { field: 'updated', dir: 'desc' },
      offset: 0,
      limit: 40,
      folderId: null,
      tagIds: [],
      linked: null,
      docType: null,
      anyVaultType: false,
    },
    { enabled: grants(granted, ['drive.view']) },
  );
  return (
    <Dialog
      title={label(mk('papers.attachTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('papers.attach')), primary: true, onClick: () => chosen && void w.run(() => client.callOp(tenderRequirementsAttach, { requirementId: paper.id, documentId: chosen }), onClose), disabled: w.busy || !chosen },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{tenderPaperLabel(paper.label)}</p>
      <Row labelKey={mk('papers.search')}>{(id) => <input id={id} className="o-field__input" value={text} onChange={(e) => setText(e.target.value)} />}</Row>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} />
      ) : q.data.rows.length === 0 ? (
        <Empty help={label(mk('papers.noDocument'))} />
      ) : (
        <ul className="o-mp-picklist" role="listbox" aria-label={label(mk('papers.document'))}>
          {q.data.rows.map((d) => (
            <li
              key={d.id}
              role="option"
              aria-selected={chosen === d.id}
              className="o-mp-picklist__item"
              data-chosen={chosen === d.id || undefined}
              tabIndex={0}
              onClick={() => setChosen(d.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setChosen(d.id);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  (e.currentTarget.parentElement?.firstElementChild as HTMLElement | null)?.focus();
                } else if (e.key === 'End') {
                  e.preventDefault();
                  (e.currentTarget.parentElement?.lastElementChild as HTMLElement | null)?.focus();
                }
              }}
            >
              <span>{d.name}</span>
              {d.expiresOn && <span className="o-mp-muted">{mt('papers.expiresOn', { date: d.expiresOn.split('-').reverse().join('/') })}</span>}
            </li>
          ))}
        </ul>
      )}
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

function PaperDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [text, setText] = useState('');
  const [envelope, setEnvelope] = useState<(typeof ENVELOPES)[number]>('administratif');
  const [askedFrom, setAskedFrom] = useState<'tous' | 'attributaire'>('tous');
  const [lot, setLot] = useState('');
  const [type, setType] = useState<DocTypeValue>(docTypeValue(null));
  const [missing, setMissing] = useState(false);
  const [badType, setBadType] = useState(false);
  const docType = docTypeOf(type);
  const pickType = (v: DocTypeValue) => {
    setType(v);
    setBadType(false);
    // a vault type names the paper when nothing is typed yet
    const code = docTypeOf(v);
    if (!text.trim() && code && code !== 'invalid' && v.pick === code) {
      setText(docTypeName(code));
      setMissing(false);
    }
  };
  const submit = () => {
    if (!text.trim() || docType === 'invalid') {
      setMissing(!text.trim());
      setBadType(docType === 'invalid');
      return;
    }
    void w.run(() => client.callOp(tenderRequirementsSave, { tenderId: rec.id, fields: { label: text.trim(), envelope, askedFrom, lotId: lot || null, docType } }), onClose);
  };
  return (
    <Dialog
      title={label(mk('papers.add'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('papers.docType')} info={label(mk('papers.docTypeHint'))}>
        {(id) => <DocTypeField id={id} value={type} onChange={pickType} className="o-field__input" />}
      </Row>
      {badType && (
        <p className="o-field__error" role="alert">
          {label('documents:paper.typeInvalid')}
        </p>
      )}
      <Row labelKey={mk('papers.label')}>{(id) => <input id={id} className="o-field__input" value={text} onChange={(e) => (setText(e.target.value), setMissing(false))} />}</Row>
      <Row labelKey={mk('papers.envelope')}>
        {(id) => (
          <select id={id} className="o-field__input" value={envelope} onChange={(e) => setEnvelope(e.target.value as typeof envelope)}>
            {ENVELOPES.map((x) => (
              <option key={x} value={x}>
                {label(mk(`envelope.${x}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={mk('papers.askedFrom')}>
        {(id) => (
          <select id={id} className="o-field__input" value={askedFrom} onChange={(e) => setAskedFrom(e.target.value as typeof askedFrom)}>
            <option value="tous">{label(mk('askedFrom.tous'))}</option>
            <option value="attributaire">{label(mk('askedFrom.attributaire'))}</option>
          </select>
        )}
      </Row>
      {rec.lots.length > 0 && (
        <Row labelKey={mk('papers.lot')}>
          {(id) => (
            <select id={id} className="o-field__input" value={lot} onChange={(e) => setLot(e.target.value)}>
              <option value="">{label(mk('papers.allLots'))}</option>
              {rec.lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {mt('lines.lot', { no: l.lotNo, object: l.object })}
                </option>
              ))}
            </select>
          )}
        </Row>
      )}
      {missing && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

// ---- Bordereau des prix ---------------------------------------------------------------------------------

type Line = Lines['lines'][number];

export function BordereauPanel({ rec }: { rec: Tender }) {
  const label = useLabel();
  const client = useApiClient();
  const q = useOp(tenderLinesList, { tenderId: rec.id });
  const w = useWrite();
  const [editing, setEditing] = useState<{ line: Line | null; kind: 'prix' | 'section' } | null>(null);
  const [pasting, setPasting] = useState(false);
  const can = editable(rec);
  if (q.isPending) return <Loading rows={5} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { lines, totals, canSeeCosts } = q.data;
  const groups: { lotId: string | null; title: string | null }[] = [
    ...rec.lots.filter((l) => lines.some((x) => x.lotId === l.id) || totals.some((t) => t.lotId === l.id && !t.isTotal)).map((l) => ({ lotId: l.id, title: mt('lines.lot', { no: l.lotNo, object: l.object }) })),
    ...(lines.some((x) => x.lotId === null) ? [{ lotId: null, title: rec.lots.length > 0 ? label(mk('lines.noLot')) : null }] : []),
  ];
  const cols = 6 + (canSeeCosts ? 1 : 0) + (can ? 1 : 0);
  const grand = totals.find((t) => t.isTotal);
  return (
    <div className="o-mp-tab">
      <p className="o-mp-muted">
        {label(mk('lines.htOnly'))}
        <InfoHint label={label(mk('lines.htOnly'))}>{label(mk('lines.htOnlyInfo'))}</InfoHint>
      </p>
      {can && canSeeCosts && lines.length > 0 && <Suspense fallback={null}><TenderCalc tenderId={rec.id} /></Suspense>}
      <BidPriceCard tenderId={rec.id} lots={rec.lots} />
      {lines.length === 0 ? (
        <Empty help={label(mk('lines.none'))} />
      ) : (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('tabs.lines'))}>
          <table className="o-mp-table o-mp-bpu" aria-label={label(mk('tabs.lines'))}>
            <thead>
              <tr>
                <th>{label(mk('lines.priceNo'))}</th>
                <th>{label(mk('lines.designation'))}</th>
                <th>{label(mk('lines.unit'))}</th>
                <th className="o-mp-num">{label(mk('lines.quantity'))}</th>
                <th className="o-mp-num">{label(mk('lines.unitPrice'))}</th>
                <th className="o-mp-num">{label(mk('lines.totalHt'))}</th>
                {canSeeCosts && <th className="o-mp-num">{label(mk('lines.cost'))}</th>}
                {can && <th className="o-mp-end" />}
              </tr>
            </thead>
            {groups.map((g) => {
              const foot = totals.find((t) => !t.isTotal && t.lotId === g.lotId);
              return (
                <tbody key={g.lotId ?? 'none'} aria-label={g.title ?? undefined}>
                  {g.title && (
                    <tr className="o-mp-table__section">
                      <th colSpan={cols}>{g.title}</th>
                    </tr>
                  )}
                  {lines
                    .filter((l) => l.lotId === g.lotId)
                    .map((l) =>
                      l.kind === 'section' ? (
                        <tr key={l.id} className="o-mp-bpu__section">
                          <td dir="ltr">{l.priceNo ?? ''}</td>
                          <td colSpan={5 + (canSeeCosts ? 1 : 0)}>{l.designation}</td>
                          {can && <LineButtons line={l} onEdit={() => setEditing({ line: l, kind: 'section' })} onDelete={() => void w.run(() => client.callOp(tenderLinesDelete, { lineId: l.id }), () => undefined, mk('deleted'))} />}
                        </tr>
                      ) : (
                        <tr key={l.id} data-unpriced={l.htCentimes === null || undefined}>
                          <td dir="ltr">{l.priceNo ?? ''}</td>
                          <td>{l.designation}</td>
                          <td>{l.unit ?? ''}</td>
                          <td className="o-mp-num" dir="ltr">
                            {l.quantity !== null ? qtyInput(l.quantity) : ''}
                          </td>
                          <td className="o-mp-num">{l.unitPriceCentimes !== null ? <Money centimes={l.unitPriceCentimes} /> : <span className="o-mp-flag">{label(mk('lines.unpriced'))}</span>}</td>
                          <td className="o-mp-num">{l.htCentimes !== null && <Money centimes={l.htCentimes} />}</td>
                          {canSeeCosts && <td className="o-mp-num o-mp-cost">{l.estimatedCostCentimes !== null && <Money centimes={l.estimatedCostCentimes} />}</td>}
                          {can && <LineButtons line={l} onEdit={() => setEditing({ line: l, kind: 'prix' })} onDelete={() => void w.run(() => client.callOp(tenderLinesDelete, { lineId: l.id }), () => undefined, mk('deleted'))} />}
                        </tr>
                      ),
                    )}
                  {foot && <Foot t={foot} cols={cols} canSeeCosts={canSeeCosts} />}
                </tbody>
              );
            })}
            {grand && groups.length > 1 && (
              <tbody aria-label={label(mk('lines.tenderTotal'))}>
                <tr className="o-mp-table__section">
                  <th colSpan={cols}>{label(mk('lines.tenderTotal'))}</th>
                </tr>
                <Foot t={grand} cols={cols} canSeeCosts={canSeeCosts} />
              </tbody>
            )}
          </table>
        </div>
      )}
      <Refusal error={w.error} keys={TENDER} />
      {can && (
        <div className="o-mp-buttons">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing({ line: null, kind: 'prix' })}>
            {label(mk('lines.add'))}
          </button>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing({ line: null, kind: 'section' })}>
            {label(mk('lines.addSection'))}
          </button>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setPasting(true)}>
            {label(mk('paste.open'))}
          </button>
        </div>
      )}
      {editing && <LineDialog rec={rec} line={editing.line} kind={editing.kind} canSeeCosts={canSeeCosts} onClose={() => setEditing(null)} />}
      {pasting && <PasteDialog rec={rec} onClose={() => setPasting(false)} />}
    </div>
  );
}

function LineButtons({ line, onEdit, onDelete }: { line: Line; onEdit: () => void; onDelete: () => void }) {
  const label = useLabel();
  return (
    <td className="o-mp-end">
      <button type="button" className="o-btn o-btn--link" aria-label={mt('lines.editOne', { name: line.designation })} onClick={onEdit}>
        {label(mk('edit'))}
      </button>
      <RowActions name={line.designation} actions={[{
        label: mt('lines.deleteOne', { name: line.designation }), description: mt('deleteLineBody', { name: line.designation }), onSelect: onDelete,
      }]} />
    </td>
  );
}

/** The foot of a lot (or the tender): Total HT, one TVA row per rate, Total TTC — the server's figures only. */
function Foot({ t, cols, canSeeCosts }: { t: Lines['totals'][number]; cols: number; canSeeCosts: boolean }) {
  const label = useLabel();
  const span = 5;
  const rest = cols - span - 1;
  const rowOf = (key: string, text: string, centimes: number, strong = false) => (
    <tr key={key} className="o-mp-foot" data-row={strong ? 'total' : undefined}>
      <td colSpan={span} className="o-mp-num">
        {text}
      </td>
      <td className="o-mp-num">
        <Money centimes={centimes} />
      </td>
      {rest > 0 && <td colSpan={rest} />}
    </tr>
  );
  return (
    <>
      {rowOf('ht', label(mk('lines.totalHt')), t.htCentimes)}
      {t.vatByRate.map((r) => rowOf(`vat-${r.rateBp}`, mt('lines.vatRate', { rate: rateText(r.rateBp) }), r.vatCentimes))}
      {rowOf('ttc', label(mk('lines.totalTtc')), t.ttcCentimes, true)}
      {canSeeCosts && t.costCentimes !== null && (
        <tr className="o-mp-foot o-mp-cost">
          <td colSpan={span} className="o-mp-num">
            {label(mk('lines.costTotal'))}
          </td>
          <td className="o-mp-num">
            <Money centimes={t.costCentimes} />
          </td>
          {rest > 0 && <td colSpan={rest}>{t.marginBp !== null && mt('lines.margin', { rate: rateText(t.marginBp) })}</td>}
        </tr>
      )}
    </>
  );
}

function useRateOptions(): { value: number; label: string }[] {
  const granted = usePermissions();
  const q = useOp(vatRates, {}, { enabled: grants(granted, ['sales.view']) });
  // VAT 2026: a bordereau line is priced now: only 0 / 10 / 20 % (the server refuses the rest: vat_rate_retired)
  return (q.data ?? []).filter((r) => r.active && !isRetiredRate(r.rateBp, null)).map((r) => ({ value: r.rateBp, label: r.label ? isolatedLabel(r.label) : isolated(rateText(r.rateBp)) }));
}

function LineDialog({ rec, line, kind, canSeeCosts, onClose }: { rec: Tender; line: Line | null; kind: 'prix' | 'section'; canSeeCosts: boolean; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const rates = useRateOptions();
  const products = useOp(productsList, {}, { enabled: canSeeCosts && kind === 'prix' });
  const [f, setF] = useState({
    lot: line?.lotId ?? (rec.lots.length === 1 ? rec.lots[0]!.id : ''),
    priceNo: line?.priceNo ?? '',
    designation: line?.designation ?? '',
    unit: line?.unit ?? '',
    quantity: line?.quantity ? qtyInput(line.quantity) : '',
    price: line?.unitPriceCentimes != null ? moneyInput(line.unitPriceCentimes) : '',
    rate: line?.vatRateBp != null ? String(line.vatRateBp) : '2000',
    product: line?.productId ?? '',
    // BTP-009: typed PER UNIT (the server makes the line's cost = quantity x unit cost)
    cost: line?.estimatedUnitCostCentimes != null ? moneyInput(line.estimatedUnitCostCentimes) : '',
    margin: '',
  });
  const [costTyped] = useState(() => f.cost);
  const [bad, setBad] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => (setF((x) => ({ ...x, [k]: e.target.value })), setBad(false));
  const submit = () => {
    const qty = f.quantity.trim() ? parseQty(f.quantity) : null;
    const price = f.price.trim() ? parseMoney(f.price) : null;
    const cost = f.cost.trim() ? parseMoney(f.cost) : null;
    const rate = parseWhole(f.rate, 0, 10_000);
    if (!f.designation.trim() || (f.quantity.trim() && (qty === null || qty <= 0)) || (f.price.trim() && price === null) || (f.cost.trim() && cost === null) || rate === null) {
      setBad(true);
      return;
    }
    const fields: OpInput<typeof tenderLinesSave>['fields'] =
      kind === 'section'
        ? { kind, designation: f.designation.trim(), priceNo: f.priceNo.trim() || null, lotId: f.lot || null }
        : {
            kind,
            lotId: f.lot || null,
            priceNo: f.priceNo.trim() || null,
            designation: f.designation.trim(),
            unit: f.unit.trim() || null,
            quantity: qty,
            unitPriceCentimes: price,
            vatRateBp: rate,
            // the unit cost only when it was changed: an older line keeps its total (shown per unit, rounded)
            ...(canSeeCosts ? { productId: f.product || null, ...(f.cost !== costTyped ? { estimatedUnitCostCentimes: cost } : {}) } : {}),
          };
    void w.run(() => client.callOp(tenderLinesSave, { tenderId: rec.id, ...(line ? { lineId: line.id } : {}), fields }), onClose);
  };
  // owner only (rule 5): from the cost history and a margin; never fetched, never drawn without canSeeCosts
  const calcPricing = useCalcTenderPricing();
  const priceFromCalc = calcPricing && line?.estimatedUnitCostCentimes != null;
  const estimate = (fromCalc: boolean) => {
    const m = parsePercentBp(f.margin);
    if (!line || m === null || m >= 10_000) {
      setBad(true);
      return;
    }
    void w.run(() => fromCalc ? client.callOp(tenderLinesPriceFromCalc, { lineId: line.id, marginBp: m }) : client.callOp(tenderLinesPriceFromEstimate, { lineId: line.id, marginBp: m }), onClose);
  };
  return (
    <Dialog
      title={label(mk(line ? 'lines.edit' : kind === 'section' ? 'lines.addSection' : 'lines.add'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {rec.lots.length > 0 && (
        <Row labelKey={mk('papers.lot')}>
          {(id) => (
            <select id={id} className="o-field__input" value={f.lot} onChange={set('lot')}>
              <option value="">{label(mk('lines.noLot'))}</option>
              {rec.lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {mt('lines.lot', { no: l.lotNo, object: l.object })}
                </option>
              ))}
            </select>
          )}
        </Row>
      )}
      <Row labelKey={mk('lines.priceNo')}>{(id) => <input id={id} className="o-field__input" value={f.priceNo} onChange={set('priceNo')} />}</Row>
      <Row labelKey={mk('lines.designation')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" value={f.designation} onChange={set('designation')} />}</Row>
      {kind === 'prix' && (
        <>
          <Row labelKey={mk('lines.unit')}>{(id) => <input id={id} className="o-field__input" value={f.unit} onChange={set('unit')} />}</Row>
          <Row labelKey={mk('lines.quantity')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={f.quantity} onChange={set('quantity')} />}</Row>
          <Row labelKey={mk('lines.unitPrice')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={f.price} onChange={set('price')} />}</Row>
          <Row labelKey={mk('lines.vat')}>
            {(id) =>
              rates.length > 0 ? (
                <select id={id} className="o-field__input" value={f.rate} onChange={set('rate')}>
                  {rates.map((r) => (
                    <option key={r.value} value={String(r.value)}>
                      {r.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input id={id} className="o-field__input" inputMode="numeric" value={f.rate} onChange={set('rate')} />
              )
            }
          </Row>
          {canSeeCosts && (
            <div className="o-mp-owner" aria-label={label(mk('lines.ownerOnly'))}>
              <Row labelKey={mk('lines.product')}>
                {(id) => (
                  <select id={id} className="o-field__input" value={f.product} onChange={set('product')}>
                    <option value="" />
                    {(products.data ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </Row>
              <Row labelKey={mk('lines.unitCost')} info={label(mk('lines.unitCostHint'))}>
                {(id) => <input id={id} className="o-field__input" inputMode="decimal" value={f.cost} onChange={set('cost')} />}
              </Row>
              {(line?.productId || priceFromCalc) && (
                <div className="o-mp-estimate">
                  <Row labelKey={mk('lines.marginPct')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={f.margin} onChange={set('margin')} />}</Row>
                  {line?.productId && <button type="button" className="o-btn o-btn--secondary" onClick={() => estimate(false)} disabled={w.busy}>
                    {label(mk('lines.fromEstimate'))}
                  </button>}
                  {priceFromCalc && <button type="button" className="o-btn o-btn--secondary" onClick={() => estimate(true)} disabled={w.busy}>
                    {label(mk('lines.fromCalcCost'))}
                  </button>}
                </div>
              )}
            </div>
          )}
        </>
      )}
      {bad && (
        <p className="o-field__error" role="alert">
          {label(mk('lines.invalid'))}
        </p>
      )}
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

/** Lines pasted from a spreadsheet: read here, shown as a preview, sent whole (tender_lines.import, all or nothing). */
function PasteDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const rates = useRateOptions();
  const [text, setText] = useState('');
  const [lot, setLot] = useState(rec.lots.length === 1 ? rec.lots[0]!.id : '');
  const [rate, setRate] = useState('2000');
  const read = text.trim() ? parsePasted(text, Number(rate)) : null;
  const okToSend = read !== null && read.errors.length === 0 && read.lines.length > 0;
  const send = () => {
    if (!read || !okToSend) return;
    void w.run(() => client.callOp(tenderLinesImport, { tenderId: rec.id, lotId: lot || null, lines: read.lines.map(importFields) }), onClose, mk('paste.done'));
  };
  return (
    <Dialog
      title={label(mk('paste.title'))}
      onClose={onClose}
      buttons={[
        { label: read && okToSend ? mt('paste.submit', { count: read.lines.length }) : label(mk('paste.submitNone')), primary: true, onClick: send, disabled: w.busy || !okToSend },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{label(mk('paste.help'))}</p>
      <Row labelKey={mk('paste.area')} info={label(mk('paste.info'))}>{(id) => <textarea id={id} className="o-field__input o-field__textarea o-mp-paste" value={text} onChange={(e) => setText(e.target.value)} />}</Row>
      {rec.lots.length > 0 && (
        <Row labelKey={mk('papers.lot')}>
          {(id) => (
            <select id={id} className="o-field__input" value={lot} onChange={(e) => setLot(e.target.value)}>
              <option value="">{label(mk('lines.noLot'))}</option>
              {rec.lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {mt('lines.lot', { no: l.lotNo, object: l.object })}
                </option>
              ))}
            </select>
          )}
        </Row>
      )}
      <Row labelKey={mk('paste.defaultRate')}>
        {(id) =>
          rates.length > 0 ? (
            <select id={id} className="o-field__input" value={rate} onChange={(e) => setRate(e.target.value)}>
              {rates.map((r) => (
                <option key={r.value} value={String(r.value)}>
                  {r.label}
                </option>
              ))}
            </select>
          ) : (
            <input id={id} className="o-field__input" inputMode="numeric" value={rate} onChange={(e) => setRate(e.target.value)} />
          )
        }
      </Row>
      {read && read.errors.length > 0 && (
        <ul className="o-mp-errors" role="alert">
          {read.errors.map((e) => (
            <li key={`${e.row}-${e.reason}`}>{mt(`paste.error.${e.reason}`, { row: e.row })}</li>
          ))}
        </ul>
      )}
      {read && read.lines.length > 0 && (
        <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('paste.preview'))}>
          <table className="o-mp-table o-mp-preview" aria-label={label(mk('paste.preview'))}>
            <thead>
              <tr>
                <th>{label(mk('lines.priceNo'))}</th>
                <th>{label(mk('lines.designation'))}</th>
                <th>{label(mk('lines.unit'))}</th>
                <th className="o-mp-num">{label(mk('lines.quantity'))}</th>
                <th className="o-mp-num">{label(mk('lines.unitPrice'))}</th>
                <th className="o-mp-num">{label(mk('lines.vat'))}</th>
              </tr>
            </thead>
            <tbody>
              {read.lines.map((l, i) => (
                <tr key={i} className={l.kind === 'section' ? 'o-mp-bpu__section' : undefined}>
                  <td dir="ltr">{l.priceNo ?? ''}</td>
                  <td>{l.designation}</td>
                  <td>{l.unit ?? ''}</td>
                  <td className="o-mp-num" dir="ltr">
                    {l.quantity !== null ? String(l.quantity).replace('.', ',') : ''}
                  </td>
                  <td className="o-mp-num">{l.unitPriceCentimes !== null && <Money centimes={l.unitPriceCentimes} />}</td>
                  <td className="o-mp-num">{l.vatRateBp !== null && l.kind === 'prix' ? isolated(rateText(l.vatRateBp)) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

// ---- Résultat -------------------------------------------------------------------------------------------

export function ResultPanel({ rec }: { rec: Tender }) {
  const label = useLabel();
  const row = (key: string, value: ReactNode) => (
    <div className="o-mp-result__row">
      <dt>{label(mk(key))}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <div className="o-mp-tab">
      <dl className="o-mp-result">
        {row('result.stage', label(mk(`stage.${rec.stage}`)))}
        {rec.submittedAtLocal && row('result.filedAt', <span dir="ltr">{localText(rec.submittedAtLocal)}</span>)}
        {rec.submittedRev !== null && row('result.filedRev', mt('result.rev', { rev: rec.submittedRev }))}
        {rec.submittedLateEntry && row('result.late', rec.submittedNote ?? '')}
        {rec.portalReceiptDocumentId && row('result.receipt', <Link to={`/a/documents/documents?doc=${rec.portalReceiptDocumentId}`}>{label(mk('result.openReceipt'))}</Link>)}
        {rec.winnerName && row('result.winner', rec.winnerName)}
        {rec.winningAmountCentimes !== null && row('result.amount', <Money centimes={rec.winningAmountCentimes} />)}
        {rec.ourRank !== null && row('result.rank', String(rec.ourRank))}
        {rec.lostReason && row('result.reason', rec.lostReason)}
        {rec.cancelReason && row('result.cancelReason', rec.cancelReason)}
      </dl>
      {rec.canManage && (
        <div className="o-mp-price__result-actions">
          <PvUpload tender={rec} />
          <AddPublicResultButton
            prefill={{
              nature: rec.nature,
              buyerName: rec.buyerName,
              object: rec.object,
              estimateCentimes: rec.estimateCentimes,
              reference: rec.reference,
              place: rec.place,
              lotNo: rec.lots.length === 1 ? rec.lots[0]!.lotNo : null,
            }}
          />
        </div>
      )}
    </div>
  );
}
