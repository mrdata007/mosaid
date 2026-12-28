// Marchés › Proposition IA (0141; the split view of the check view M-MP-12): the files the AI read on the left (links to
// Documents), the proposal on the right. Header fields each with "Garder" (ticked by default), the value in its own
// input (DH -> centimes, Casablanca date-time text never converted) and "lu sur le document : …" under it; lots, papers
// and price lines with a tick per row (the lines have no price column: the AI never prices); the checks computed in
// code (HT + TVA = TTC); the contract terms and risks read only. Flags: consigne_suspecte (red: the file seems to talk
// to the AI), tronque, champs_ecartes (with the dropped list). "Appliquer la sélection" sends only the ticked parts
// (ai_proposals.accept_reading, one event per content); "Rejeter" with an optional reason. Read only when the proposal
// is no longer 'propose', the tender is closed or the person cannot manage it. A go / no-go advice opens its card.
// Every text from the model is drawn as plain text (React escapes it): it comes from outside files.
import { aiProposalsAcceptReading, aiProposalsGet, aiProposalsReject, tendersGet, type AiTenderReading, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Dialog } from '../../views/dialog/Dialog';
import { formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { AdviceCard, AiRefusal, Outcome, statusTone } from './ai';
import { aiCanRun, aiModelLabel, buildSelection, HEADER_KIND, headerKeys, initialReview, knownFlags, selectionEmpty, type HeaderKey, type ReviewState } from './ai-logic';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { localText, type Tender } from './logic';
import { LocalInput, mk, mt, Row } from './ui';

const NO_ID = '00000000-0000-4000-8000-000000000000';
const TENDERS = '/a/marches/appels-offres';
type Proposal = OpOutput<typeof aiProposalsGet>;

/** /a/marches/ia?p=<proposal id> */
export function AiProposalPage() {
  const label = useLabel();
  const a = useAction();
  const [params] = useSearchParams();
  const id = params.get('p');
  const q = useOp(aiProposalsGet, { id: id ?? NO_ID }, { enabled: id !== null });
  const t = useOp(tendersGet, { tenderId: q.data?.tenderId ?? NO_ID }, { enabled: q.data !== undefined });
  const title = label(a.action.titleKey);
  const crumbs = [{ label: label(mk('menu.appels-offres')), to: TENDERS }, ...(t.data ? [{ label: t.data.reference, to: `${TENDERS}/${t.data.id}` }] : []), { label: title }];
  let body;
  if (id === null) body = <Empty help={label(mk('ai.review.notFound'))} />;
  else if (q.isPending || (q.data && t.isPending)) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState back={TENDERS} error={q.error} onRetry={() => void q.refetch()} />;
  else if (t.isError) body = <ErrorState error={t.error} onRetry={() => void t.refetch()} />;
  else if (!t.data) body = <Empty help={label(mk('ai.review.notFound'))} />;
  else body = <ProposalBody key={q.data.id} p={q.data} tender={t.data} />;
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'} data-back-beside="">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}

/** The flags of a proposal, most serious first. */
export function AiFlags({ flags, dropped }: { flags: readonly string[]; dropped: readonly string[] }) {
  const list = knownFlags(flags);
  if (list.length === 0) return null;
  return (
    <div className="o-mp-ai__flags">
      {list.map((f) => (
        <p key={f} className="o-mp-ai__flag" data-flag={f} role="alert">
          {mt(`ai.flags.${f}`, { list: dropped.map(key => Object.hasOwn(HEADER_KIND, key) ? mt(`ai.field.${key}`) : mt('unreadable')).join(', ') })}
        </p>
      ))}
    </div>
  );
}

function Meta({ p }: { p: Proposal }) {
  const label = useLabel();
  return (
    <div className="o-mp-ai__meta">
      <span className="o-mp-chip" data-tone={statusTone(p.status)}>
        {label(mk(`ai.status.${p.status}`))}
      </span>
      <span className="o-mp-muted">{label(mk(`ai.task.${p.task}`))}</span>
      <span className="o-mp-muted" dir="auto">
        {mt('ai.review.by', { date: localText(p.createdAtLocal), who: p.createdByName ?? mt('ai.review.someone') })}
      </span>
      {p.decidedAtLocal && (
        <span className="o-mp-muted">{mt('ai.review.decided', { status: mt(`ai.status.${p.status}`), date: localText(p.decidedAtLocal), who: p.decidedByName ?? mt('ai.review.someone') })}</span>
      )}
      {p.rejectReason && <span className="o-mp-muted">{mt('ai.review.reason', { reason: p.rejectReason })}</span>}
      <span className="o-mp-muted">{mt('ai.review.model', { model: aiModelLabel(p.model) })}</span>
    </div>
  );
}

function ProposalBody({ p, tender }: { p: Proposal; tender: Tender }) {
  const label = useLabel();
  const editable = p.status === 'propose' && aiCanRun(tender);
  return (
    <div className="o-mp-ai__page">
      <Meta p={p} />
      <AiFlags flags={p.flags} dropped={p.reading?.dropped ?? []} />
      {p.task === 'tender_read' && p.reading?.dropped.filter(key => Object.hasOwn(HEADER_KIND, key)).map(key => (
        Object.hasOwn(p.reading!.header, key)
          ? <a key={key} href={`#proposal-${key}`}>{mt(`ai.field.${key}`)}</a>
          : <a key={key} href="#proposal-documents">{[mt(`ai.field.${key}`), mt('reviewDropped')].join(' · ')}</a>
      ))}
      <Outcome status={p.status} errorCode={p.errorCode} />
      {p.task === 'tender_go' && p.advice && <AdviceCard p={p} />}
      {p.task === 'tender_read' && p.reading && (
        <div className="o-mp-ai__split">
          <aside id="proposal-documents" tabIndex={-1} className="o-mp-ai__docs" aria-label={label(mk('ai.review.documents'))}>
            <h3 className="o-mp-ai__h">{label(mk('ai.review.documents'))}</h3>
            {p.documents.length === 0 ? (
              <p className="o-mp-muted">{label(mk('ai.review.noDocuments'))}</p>
            ) : (
              <ul className="o-mp-ai__doclist">
                {p.documents.map((d) => (
                  <li key={d.id}>
                    <Link to={tender.driveFolderId ? `/a/documents/documents?ws=${tender.driveFolderId}&doc=${d.id}` : `/a/documents/documents?doc=${d.id}`} target="_blank" rel="noreferrer noopener">
                      {d.name ?? d.id}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </aside>
          <ReadingReview p={p} reading={p.reading} tender={tender} editable={editable} />
        </div>
      )}
      <Link className="o-mp-ai__back" to={`${TENDERS}/${tender.id}`}>
        {label(mk('ai.review.back'))}
      </Link>
    </div>
  );
}

function Section({ titleKey, children }: { titleKey: string; children: ReactNode }) {
  const label = useLabel();
  return (
    <section className="o-mp-ai__section" aria-label={label(mk(titleKey))}>
      <h3 className="o-mp-ai__h">{label(mk(titleKey))}</h3>
      {children}
    </section>
  );
}

/** A tick per row (lots, papers, lines). */
function Tick({ on, n, disabled, onChange }: { on: boolean; n: number; disabled: boolean; onChange: () => void }) {
  return <input type="checkbox" checked={on} disabled={disabled} aria-label={mt('ai.review.keepRow', { n })} onChange={onChange} />;
}

export function ReadingReview({ p, reading, tender, editable }: { p: Proposal; reading: AiTenderReading; tender: Tender; editable: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [s, setS] = useState<ReviewState>(() => initialReview(reading, p.flags));
  const [bad, setBad] = useState<HeaderKey[]>([]);
  const [empty, setEmpty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [rejecting, setRejecting] = useState(false);
  const sending = useRef(false);
  const keys = headerKeys(reading);
  const ro = !editable || busy;

  const setHeader = (k: HeaderKey, v: Partial<{ on: boolean; text: string }>) => {
    setS((x) => ({ ...x, header: { ...x.header, [k]: { ...x.header[k]!, ...v } } }));
    setBad((b) => b.filter((y) => y !== k));
    setEmpty(false);
  };
  const flip = (part: 'lots' | 'papers' | 'lines', i: number) => {
    setS((x) => ({ ...x, [part]: x[part].map((v, j) => (j === i ? !v : v)) }));
    setEmpty(false);
  };

  const apply = async () => {
    if (sending.current) return;
    const { selection, bad: wrong } = buildSelection(reading, s);
    setBad(wrong);
    if (wrong.length > 0) return;
    if (selectionEmpty(selection)) {
      setEmpty(true);
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await withTenderEvent(contentKey('ai.accept', p.id, selection), (clientEventId) => client.callOp(aiProposalsAcceptReading, { clientEventId, proposalId: p.id, selection }), CONTENT_EVENT_MS);
      await queryClient.invalidateQueries();
      toast.success(label(mk('ai.review.applied')));
      void navigate(`${TENDERS}/${tender.id}`);
    } catch (e) {
      setError(e);
      await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="o-mp-ai__review">
      {!editable && <p className="o-mp-muted">{label(mk('ai.review.readOnly'))}</p>}
      <Section titleKey="ai.review.header">
        {keys.length === 0 ? (
          <p className="o-mp-muted">{label(mk('ai.review.none'))}</p>
        ) : (
          keys.map((k) => {
            const h = s.header[k]!;
            const printed = reading.printed[k];
            return (
              <div key={k} id={`proposal-${k}`} className="o-mp-ai__hrow" data-off={!h.on || undefined}>
                <input type="checkbox" className="o-mp-ai__keep" checked={h.on} disabled={ro} aria-label={`${label(mk('ai.review.keep'))} ${label(mk(`ai.field.${k}`))}`} onChange={() => setHeader(k, { on: !h.on })} />
                <div className="o-mp-ai__hfield">
                  <Row labelKey={mk(`ai.field.${k}`)}>{(id) => <HeaderInput id={id} k={k} value={h.text} disabled={ro || !h.on} invalid={bad.includes(k)} onChange={(text) => setHeader(k, { text })} />}</Row>
                  {reading.dropped.includes(k) && <p className="o-field__error">{mt('reviewDropped')}</p>}
                  {bad.includes(k) && (
                    <p className="o-field__error" role="alert">
                      {label(mk('ai.review.invalid'))}
                    </p>
                  )}
                  {printed && <p className="o-mp-hint">{mt('ai.review.printed', { text: printed })}</p>}
                </div>
              </div>
            );
          })
        )}
      </Section>

      <Section titleKey="ai.review.lots">
        {reading.lots.length === 0 ? (
          <p className="o-mp-muted">{label(mk('ai.review.none'))}</p>
        ) : (
          <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('ai.review.lots'))}>
            <table className="o-mp-table" aria-label={label(mk('ai.review.lots'))}>
              <thead>
                <tr>
                  <th className="o-mp-end">{label(mk('ai.review.keep'))}</th>
                  <th>{label(mk('ai.review.cols.lotNo'))}</th>
                  <th>{label(mk('ai.review.cols.object'))}</th>
                  <th className="o-mp-num">{label(mk('ai.review.cols.estimate'))}</th>
                  <th className="o-mp-num">{label(mk('ai.review.cols.caution'))}</th>
                </tr>
              </thead>
              <tbody>
                {reading.lots.map((l, i) => (
                  <tr key={i} data-off={!s.lots[i] || undefined}>
                    <td className="o-mp-end">
                      <Tick on={s.lots[i]!} n={i + 1} disabled={ro} onChange={() => flip('lots', i)} />
                    </td>
                    <td dir="ltr">{l.lot_no}</td>
                    <td>{l.object}</td>
                    <td className="o-mp-num">{l.estimate_centimes !== undefined && <Money centimes={l.estimate_centimes} />}</td>
                    <td className="o-mp-num">{l.caution_centimes !== undefined && <Money centimes={l.caution_centimes} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section titleKey="ai.review.papers">
        {reading.papers.length === 0 ? (
          <p className="o-mp-muted">{label(mk('ai.review.none'))}</p>
        ) : (
          <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('ai.review.papers'))}>
            <table className="o-mp-table" aria-label={label(mk('ai.review.papers'))}>
              <thead>
                <tr>
                  <th className="o-mp-end">{label(mk('ai.review.keep'))}</th>
                  <th>{label(mk('ai.review.cols.envelope'))}</th>
                  <th>{label(mk('ai.review.cols.label'))}</th>
                  <th>{label(mk('ai.review.cols.askedFrom'))}</th>
                </tr>
              </thead>
              <tbody>
                {reading.papers.map((x, i) => (
                  <tr key={i} data-off={!s.papers[i] || undefined}>
                    <td className="o-mp-end">
                      <Tick on={s.papers[i]!} n={i + 1} disabled={ro} onChange={() => flip('papers', i)} />
                    </td>
                    <td>{label(mk(`envelope.${x.envelope}`))}</td>
                    <td>{x.label}</td>
                    <td>{label(mk(`askedFrom.${x.asked_from}`))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section titleKey="ai.review.lines">
        {reading.lines.length === 0 ? (
          <p className="o-mp-muted">{label(mk('ai.review.none'))}</p>
        ) : (
          <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('ai.review.lines'))}>
            <table className="o-mp-table" aria-label={label(mk('ai.review.lines'))}>
              <thead>
                <tr>
                  <th className="o-mp-end">{label(mk('ai.review.keep'))}</th>
                  <th>{label(mk('ai.review.cols.lotNo'))}</th>
                  <th>{label(mk('ai.review.cols.kind'))}</th>
                  <th>{label(mk('ai.review.cols.priceNo'))}</th>
                  <th>{label(mk('ai.review.cols.designation'))}</th>
                  <th>{label(mk('ai.review.cols.unit'))}</th>
                  <th className="o-mp-num">{label(mk('ai.review.cols.quantity'))}</th>
                </tr>
              </thead>
              <tbody>
                {reading.lines.map((l, i) => (
                  <tr key={i} data-off={!s.lines[i] || undefined} className={l.kind === 'section' ? 'o-mp-bpu__section' : undefined}>
                    <td className="o-mp-end">
                      <Tick on={s.lines[i]!} n={i + 1} disabled={ro} onChange={() => flip('lines', i)} />
                    </td>
                    <td dir="ltr">{l.lot_no ?? ''}</td>
                    <td>{label(mk(`ai.review.lineKind.${l.kind}`))}</td>
                    <td dir="ltr">{l.price_no ?? ''}</td>
                    <td>{l.designation}</td>
                    <td>{l.unit ?? ''}</td>
                    <td className="o-mp-num">{l.quantity !== undefined ? formatQty(l.quantity) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {reading.checks.length > 0 && (
        <Section titleKey="ai.review.checks">
          <ul className="o-mp-ai__checks">
            {reading.checks.map((c) => (
              <li key={c.id} data-result={c.result}>
                <span>{mt(`ai.review.check.${c.id}`, { defaultValue: c.id })}</span>
                <span className="o-mp-chip" data-tone={c.result === 'pass' ? 'green' : c.result === 'fail' ? 'red' : 'grey'}>
                  {label(mk(`ai.review.checkResult.${c.result}`))}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {Object.keys(reading.terms).length > 0 && (
        <Section titleKey="ai.review.terms">
          <dl className="o-mp-ai__terms">
            {Object.entries(reading.terms).map(([k, v]) => (
              <div key={k}>
                <dt>{mt(`ai.term.${k}`, { defaultValue: k })}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {reading.risks.length > 0 && (
        <Section titleKey="ai.review.risks">
          <ul className="o-mp-ai__risks">
            {reading.risks.map((r, i) => (
              <li key={i}>{r.text}</li>
            ))}
          </ul>
        </Section>
      )}

      {empty && (
        <p className="o-mp-refusal" role="alert">
          {label(mk('ai.review.nothing'))}
        </p>
      )}
      <AiRefusal error={error} keys={{ duplicate_document: 'errors.ai_lines_exist' }} />
      {editable && (
        <div className="o-mp-buttons">
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void apply()}>
            {label(mk('ai.review.apply'))}
          </button>
          <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => setRejecting(true)}>
            {label(mk('ai.review.reject'))}
          </button>
        </div>
      )}
      {rejecting && <RejectDialog proposalId={p.id} tenderId={tender.id} onClose={() => setRejecting(false)} />}
    </div>
  );
}

function HeaderInput({ id, k, value, disabled, invalid, onChange }: { id: string; k: HeaderKey; value: string; disabled: boolean; invalid: boolean; onChange: (v: string) => void }) {
  const kind = HEADER_KIND[k];
  if (kind === 'local') return disabled ? <input id={id} className="o-field__input" dir="ltr" disabled value={value} readOnly /> : <LocalInput id={id} value={value} invalid={invalid} onChange={onChange} />;
  if (kind === 'long') return <textarea id={id} className="o-field__input o-field__textarea" disabled={disabled} aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value)} />;
  return (
    <span className="o-mp-ai__input">
      <input id={id} className="o-field__input" dir={kind === 'text' ? 'auto' : 'ltr'} inputMode={kind === 'money' ? 'decimal' : kind === 'days' ? 'numeric' : undefined} disabled={disabled} aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value)} />
      {kind === 'money' && <span className="o-mp-muted">{mt('fields.dh')}</span>}
    </span>
  );
}

function RejectDialog({ proposalId, tenderId, onClose }: { proposalId: string; tenderId: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(aiProposalsReject, { proposalId, reason: reason.trim() || null });
      await queryClient.invalidateQueries();
      toast.success(label(mk('ai.review.rejected')));
      onClose();
      void navigate(`${TENDERS}/${tenderId}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={label(mk('ai.review.rejectTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('ai.review.reject')), destructive: true, onClick: () => void submit(), disabled: busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('ai.review.rejectReason')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Row>
      <AiRefusal error={error} />
    </Dialog>
  );
}
