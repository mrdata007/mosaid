import {
  FileUploadAnswer,
  instrumentBooksGet,
  instrumentsRejectionReasons,
  isIssuedPaper,
  issuedBankLineCandidates,
  issuedGet,
  issuedLinkBankLine,
  issuedList,
  issuedUnlinkBankLine,
  PrintHistory,
  PrintJobId,
  type InstrumentRejectionReasonCode,
  type PrinterStatus,
  z,
} from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { badDateIn } from '../../lib/bad-date';
import { useLabel, usePermissions } from '../../shell/context';
import { DateInput } from '../../views/form/DateInput';
import { FilePicker } from '../../views/form/FilePicker';
import { ErrorState } from '../../views/states/states';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { todayIso } from './money';


const labelKey = (name: string) => ('compta:issuedCheque.' + name) as LabelKey;
const prefix = '/v1/instrument-print/';
const Answered = z.strictObject({ ok: z.literal(true) });
type Profile = z.output<typeof PrinterStatus>;
type Failure = 'spoiled' | 'lost' | 'nothing_out';

// Keep outstanding receipts across register remounts within the same tab and sign-in.
const printReceipts = new WeakMap<object, Map<string, string>>();
const receiptKey = (paperId: string, number: string) => paperId + '.' + number;

export function LiveChequePrint({ bookId, kind, profile }: { bookId: string; kind: 'cheque' | 'lcn'; profile: Profile | null }) {
  const label = useLabel(), perms = usePermissions(), session = useSession(), client = useApiClient(), queries = useQueryClient();
  const controlId = useId();
  const [open, setOpen] = useState(false), [selected, setSelected] = useState('');
  const papers = useOp(issuedList, {}, { enabled: open });
  const book = useOp(instrumentBooksGet, { id: bookId }, { enabled: open && !!bookId });
  const choices = papers.data?.filter(isIssuedPaper).filter(p => p.bookId === bookId) ?? [];
  const paper = choices.find(p => p.id === selected) ?? choices[0];
  const history = useQuery({ queryKey: ['issued.print-history', paper?.id], enabled: open && !!paper, retry: false,
    queryFn: () => client.route(() => session.transport.post(prefix + 'history', { id: paper!.id }), PrintHistory) });
  const current = history.data?.find(j => j.current);
  const receipts = session.identity ? printReceipts.get(session.identity) : undefined;
  const receipt = paper && current ? receipts?.get(receiptKey(paper.id, current.number)) : undefined;
  const isGiven = paper?.state === 'given';
  const detail = useOp(issuedGet, { id: paper?.id ?? '' }, { enabled: open && !!paper && (paper.outcome === 'rejected' || isGiven) });
  const canBankView = perms.has('bank.view');
  const canBankReconcile = perms.has('cheques.issue') && perms.has('bank.reconcile') && perms.has('cash.manage');
  const linkedLineId = detail.data?.bankLink?.lineId ?? paper?.bankLineId ?? null;
  const linkedDebitDate = detail.data?.bankLink?.effectiveDebitDate ?? paper?.bankDebitDate ?? null;
  const canSearchBankLines = open && canBankView && isGiven && !linkedLineId && (paper?.outcome === null || paper?.outcome === 'cashed');
  const bankCandidates = useOp(issuedBankLineCandidates, { id: paper?.id ?? '' }, { enabled: canSearchBankLines });
  const [selectedBankLine, setSelectedBankLine] = useState('');
  const [unlinking, setUnlinking] = useState(false), [unlinkReason, setUnlinkReason] = useState('');
  const nextFree = book.data?.leaves.find(l => l.state === 'free')?.number;
  const [replacePrinted, setReplacePrinted] = useState(false), [reportPrinted, setReportPrinted] = useState(false);
  const recoveryBlocked = current?.state === 'recovery_blocked'
    || book.data?.leaves.some(leaf => leaf.issuedInstrumentId === paper?.id && leaf.state === 'recovery_blocked');
  const retired = current?.state === 'spoiled' || current?.state === 'lost';
  const replacing = retired || (current?.state === 'printed' && replacePrinted);
  const number = replacing || !paper?.leafNumber ? nextFree : paper.leafNumber;
  const [checked, setChecked] = useState('');
  const [reason, setReason] = useState(''), [failure, setFailure] = useState<Failure>('spoiled');
  const [reasonCode, setReasonCode] = useState<z.infer<typeof InstrumentRejectionReasonCode> | ''>('');
  const [photo, setPhoto] = useState<{ id: string; file: File } | null>(null);
  const [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [pdf, setPdf] = useState<{ url: string; paperId: string; number: string } | null>(null);
  const [outcome,setOutcome] = useState<'cashed'|'rejected'|'cancelled'>('cashed');
  const [noticeOn, setNoticeOn] = useState(''), [outcomeDay, setOutcomeDay] = useState(todayIso);
  const rejected = paper?.outcome === 'rejected';
  const effectiveOutcome = rejected ? 'rejected' : outcome;
  const recordedReason = rejected ? detail.data?.rejectReason : null;
  const rejectionReasons = useOp(
    instrumentsRejectionReasons,
    { kind },
    { enabled: open && effectiveOutcome === 'rejected' && !recordedReason, retry: false },
  );
  const isAr = i18n.language.startsWith('ar');
  const event = useRef({ key:'', id:'' });
  function eventFor(key: string) {
    if (event.current.key !== key) event.current = { key, id:crypto.randomUUID() };
    return event.current.id;
  }
  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf.url); }, [pdf]);
  function reset() {
    setChecked(''); setReason(''); setReasonCode(''); setReplacePrinted(false); setReportPrinted(false);
    setPhoto(null); setPdf(null); setError(null); setNoticeOn(''); setOutcome('cashed'); setOutcomeDay(todayIso());
    setSelectedBankLine(''); setUnlinking(false); setUnlinkReason('');
  }
  async function run(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(null);
    try { await work(); } catch (e) { setError(e); }
    finally {
      // A response can get lost after COMMIT. Read the register even when the client saw a network error.
      await Promise.all([
        history.refetch(), book.refetch(), papers.refetch(),
        ...(rejected || isGiven ? [detail.refetch()] : []),
        ...(canSearchBankLines ? [bankCandidates.refetch()] : []),
      ]);
      running.current = false; setBusy(false);
    }
  }
  async function livePrint() {
    if (!session.identity || !paper || !number || checked !== number || !profile?.id || !profile.calibrated) return;
    const item = { paperId: paper.id, number, ...(replacing && current ? { previousJobId:current.jobId, reprintReason:reason.trim() } : {}) };
    const blob = await withStepUp(session, () => client.route(() => session.transport.post(prefix + 'live',
      { profileId:profile.id, papers:[item] }), z.instanceof(Blob)));
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
    const outstanding = printReceipts.get(session.identity) ?? new Map<string, string>();
    outstanding.set(receiptKey(paper.id, number), hash);
    printReceipts.set(session.identity, outstanding);
    setPdf({ url:URL.createObjectURL(blob), paperId:paper.id, number });
    setChecked(''); setReason(''); setReplacePrinted(false);
  }
  async function answer(ok: boolean) {
    if (!paper || !current || (ok && !receipt)) return;
    let photoFileId: string | undefined;
    if (!ok && photo) {
      const upload = session.transport.upload?.bind(session.transport);
      if (!upload) throw new Error('invalid_file');
      await client.route(() => upload('/v1/files?id=' + photo.id + '&kind=document',photo.file),FileUploadAnswer);
      photoFileId=photo.id;
    }
    const payload = ok ? { jobId:current.jobId, answer:'ok',receivedHash:receipt } :
      { jobId:current.jobId, answer:failure, reason:reason.trim(), photoFileId };
    await withStepUp(session, () => client.route(() => session.transport.post(prefix+'answer',payload),Answered));
    receipts?.delete(receiptKey(paper.id, current.number));
    reset();
  }
  async function give(handwritten: boolean) {
    if (!paper || !number) return;
    await withStepUp(session, () => client.route(() => session.transport.post(prefix+'give',
      { clientEventId:eventFor(JSON.stringify([paper.id,number,handwritten])), paperId:paper.id, number, handwritten }),PrintJobId));
    reset(); await queries.invalidateQueries({queryKey:['issued.list']});
  }
  async function settle() {
    if (!paper) return;
    const rejectFields = effectiveOutcome === 'rejected'
      ? {
          ...(recordedReason
            ? {
                ...(detail.data?.rejectReasonCode ? { reasonCode: detail.data.rejectReasonCode } : {}),
                reason: recordedReason,
              }
            : {
                ...(reasonCode ? { reasonCode } : {}),
                ...(reason.trim() ? { reason: reason.trim() } : {}),
              }),
          ...(noticeOn && { noticeReceivedOn: noticeOn }),
        }
      : {};
    const payload = { paperId: paper.id, outcome: effectiveOutcome, on: paper.outcomeOn ?? outcomeDay, ...rejectFields };
    await withStepUp(session, () => client.route(() => session.transport.post(prefix+'outcome',
      {...payload,clientEventId:eventFor(JSON.stringify(payload))}),PrintJobId));
    reset();
  }
  async function linkBankLine() {
    if (!paper || !selectedBankLine) return;
    const clientEventId = eventFor(JSON.stringify(['link', paper.id, selectedBankLine]));
    await withStepUp(session, () => client.callOp(issuedLinkBankLine, { clientEventId, paperId: paper.id, lineId: selectedBankLine }));
    reset();
    await queries.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('issued.') || String(q.queryKey[0]).startsWith('bank_statements.') });
  }
  async function unlinkBankLine() {
    if (!paper || !unlinkReason.trim()) return;
    const clientEventId = eventFor(JSON.stringify(['unlink', paper.id, unlinkReason.trim()]));
    await withStepUp(session, () => client.callOp(issuedUnlinkBankLine, { clientEventId, paperId: paper.id, reason: unlinkReason.trim() }));
    reset();
    await queries.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('issued.') || String(q.queryKey[0]).startsWith('bank_statements.') });
  }
  const numberConfirmed = !!number && checked === number;
  const canPrint = !!paper && !recoveryBlocked && (paper.state === 'prepared' || paper.state === 'printed') && (!current || replacing);
  const refusal = error instanceof ApiFailure ? ({
    over_allocated:'billChanged', net_settlement_mismatch:'settlementChanged', reprint_reason_required:'reprintReason',
    instrument_unavailable:'numberChanged', invalid_transition:'stateChanged', period_locked:'periodLocked',
    document_linked:'vatDeclared', instrument_bounced:'bouncedSince', invalid_date:'bankLinkDateInvalid',
    profile_uncalibrated:kind === 'lcn' ? 'genericLcn' : 'genericCheque',
  } as Record<string,string>)[error.code] : undefined;
  return <details className="o-money__row" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary id={controlId}>{label(labelKey('liveRegister'))}</summary>
    {open && <fieldset className="o-money o-cheque-live" aria-labelledby={controlId} disabled={busy}>
      {papers.error && <ErrorState error={papers.error} />}
      {book.error && <ErrorState error={book.error} />}
      {history.error && <ErrorState error={history.error} />}
      {choices.length ? <label className="o-field">{label(labelKey('savedPaper'))}
        <select className="o-field__input" value={paper?.id} onChange={e => { reset(); setSelected(e.target.value); }}>
          {choices.map(p => <option key={p.id} value={p.id}>{[p.leafNumber,p.payeeName,formatDateValue(p.issueDate)].filter(Boolean).join(' · ')}</option>)}
        </select></label> : !papers.isPending && <p>{label(labelKey('noPapers'))}</p>}
      {paper && history.data && book.data && <>
        <p><Money centimes={paper.amountCentimes}/></p>
        {(paper.outcome || paper.state==='cancelled') && <p role="status">{label(labelKey(paper.outcome ?? 'cancelled'))}</p>}
        {detail.data?.rejectReason && <p>{detail.data.rejectReason}</p>}
        {detail.data?.noticeReceivedOn && <p>{label(labelKey('noticeOn'))} <bdi>{formatDateValue(detail.data.noticeReceivedOn)}</bdi></p>}
        {recoveryBlocked && <p role="status">{label(labelKey('recoveredPaperBlocked'))}</p>}
        {canPrint && <>
          {(!profile || !profile.calibrated) && <p role="status">{label(labelKey(kind === 'lcn' ? 'genericLcn' : 'genericCheque'))}</p>}
          {number ? <label><input type="checkbox" checked={numberConfirmed}
            onChange={e => setChecked(e.target.checked ? number : '')}/> {label(labelKey('confirmNumber'))} <bdi>{number}</bdi></label> :
            <p role="alert">{label(labelKey('noLeaf'))}</p>}
          {replacing && <label className="o-field">{label(labelKey('reprintReason'))}
            <textarea className="o-field__input" maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/></label>}
          <button type="button" disabled={!numberConfirmed || !profile?.calibrated || (replacing && !reason.trim())}
            onClick={() => void run(livePrint)}>{label(labelKey(replacing ? 'reprint' : 'livePrint'))}</button>
          {!current && <button type="button" disabled={!numberConfirmed} onClick={() => void run(() => give(true))}>{label(labelKey('handwritten'))}</button>}
        </>}
        {current?.state === 'printing' && <>
          {pdf?.paperId === paper.id && pdf.number === current.number && <>
            <iframe title={label(labelKey('actualSize'))} src={pdf.url} className="o-cheque-live__pdf"
              onLoad={e => { try { e.currentTarget.contentWindow?.print(); } catch { /* A PDF viewer can require a tap. */ } }}/>
            <a href={pdf.url} target="_blank" rel="noreferrer">{label(labelKey('actualSize'))}</a>
          </>}
          {receipt ? <button type="button" onClick={() => void run(() => answer(true))}>{label(labelKey('printOk'))}</button> :
            <p role="alert">{label(labelKey('lostDownload'))}</p>}
        </>}
        {(current?.state === 'printing' || (current?.state === 'printed' && reportPrinted)) && <>
          <label className="o-field">{label(labelKey('printFailure'))}
            <select className="o-field__input" value={failure} onChange={e => setFailure(e.target.value as Failure)}>
              {(['spoiled','lost','nothing_out'] as const).filter(code => code!=='nothing_out' || current.state==='printing')
                .map(code => <option key={code} value={code}>{label(labelKey(code))}</option>)}
            </select></label>
          <label className="o-field">{label(labelKey('reason'))}<textarea className="o-field__input" maxLength={500}
            value={reason} onChange={e => setReason(e.target.value)}/></label>
          <div className="o-field"><label htmlFor={controlId + '-photo'}>{label(labelKey('photo'))}</label>
            <FilePicker id={controlId + '-photo'} accept="image/jpeg,image/png,image/webp" fileName={photo?.file.name ?? null}
              onChange={e => { const file=e.target.files?.[0]; setPhoto(file ? {id:crypto.randomUUID(),file} : null); }}/></div>
          <button type="button" disabled={!reason.trim()} onClick={() => void run(() => answer(false))}>{label(labelKey('retire'))}</button>
        </>}
        {current?.state === 'printed' && !replacing && !reportPrinted && <>
          <button type="button" onClick={() => void run(() => give(false))}>{label(labelKey('give'))}</button>
          <button type="button" onClick={() => { setReplacePrinted(true); setReason(''); setChecked(''); }}>{label(labelKey('replacePrinted'))}</button>
          <button type="button" onClick={() => { setReportPrinted(true); setFailure('spoiled'); setReason(''); }}>{label(labelKey('reportLeaf'))}</button>
        </>}
        {paper.state === 'given' && (!paper.outcome || (rejected && detail.data && !detail.data.noticeReceivedOn)) && <>
          {!rejected && <label className="o-field">{label(labelKey('outcome'))}<select value={outcome} className="o-field__input"
            onChange={e => setOutcome(e.target.value as typeof outcome)}>
            {(['cashed','rejected','cancelled'] as const).map(code => <option key={code} value={code}>{label(labelKey(code))}</option>)}
          </select></label>}
          {!rejected && <div className="o-field"><label htmlFor={`${controlId}-outcomeDay`}>{label(labelKey('outcomeDay'))}</label><DateInput id={`${controlId}-outcomeDay`} value={outcomeDay || null}
            onChange={v => setOutcomeDay(v ?? '')} formatHint /></div>}
          {effectiveOutcome === 'rejected' && !recordedReason && <>
            {rejectionReasons.data && rejectionReasons.data.length > 0 && (
              <label className="o-field">{label(labelKey('rejectReasonSelect'))}
                <select
                  className="o-field__input"
                  value={reasonCode}
                  onChange={e => setReasonCode(e.target.value as z.infer<typeof InstrumentRejectionReasonCode> | '')}
                >
                  <option value="">{label(labelKey('rejectReasonChoose'))}</option>
                  {rejectionReasons.data.map(r => (
                    <option key={r.code} value={r.code}>{isAr ? r.labelAr : r.labelFr}</option>
                  ))}
                </select>
              </label>
            )}
            {(reasonCode !== '' || !rejectionReasons.data?.length) && (
              <label className="o-field">
                {label(labelKey(reasonCode === 'autre' ? 'rejectReasonDetail' : 'reason'))}
                <textarea className="o-field__input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)}/>
              </label>
            )}
          </>}
          {effectiveOutcome === 'rejected' && <div className="o-field"><label htmlFor={`${controlId}-noticeOn`}>{label(labelKey('noticeOn'))}</label><DateInput id={`${controlId}-noticeOn`}
            value={noticeOn || null} onChange={v => setNoticeOn(v ?? '')} formatHint /></div>}
          <button
            type="button"
            disabled={
              !outcomeDay ||
              (effectiveOutcome === 'rejected' &&
                (recordedReason
                  ? !noticeOn
                  : reasonCode
                    ? reasonCode === 'autre' && !reason.trim()
                    : !reason.trim()))
            }
            onClick={(e) => { if (!badDateIn(e.currentTarget.closest('fieldset'))) void run(settle); }}
          >{label(labelKey('saveOutcome'))}</button>
        </>}
        {isGiven && (linkedLineId || canSearchBankLines) && (
          <section className="o-money__row" aria-label={label(labelKey('bankLinkTitle'))}>
            {linkedLineId ? (
              <>
                <p role="status">{label(labelKey('bankLinkedOn'))} <bdi>{linkedDebitDate && formatDateValue(linkedDebitDate)}</bdi></p>
                {canBankReconcile && !unlinking && (
                  <button type="button" className="o-btn o-btn--secondary" onClick={() => setUnlinking(true)}>
                    {label(labelKey('unlinkBankLine'))}
                  </button>
                )}
                {canBankReconcile && unlinking && (
                  <>
                    <label className="o-field">
                      {label(labelKey('unlinkReason'))}
                      <textarea className="o-field__input" maxLength={500} value={unlinkReason} onChange={e => setUnlinkReason(e.target.value)} />
                    </label>
                    <button type="button" className="o-btn o-btn--primary" disabled={!unlinkReason.trim()} onClick={() => void run(unlinkBankLine)}>
                      {label(labelKey('confirmUnlink'))}
                    </button>
                  </>
                )}
              </>
            ) : bankCandidates.isError ? (
              <ErrorState error={bankCandidates.error} />
            ) : bankCandidates.data && bankCandidates.data.length > 0 ? (
              <>
                <label className="o-field">
                  {label(labelKey('bankLinkCandidates'))}
                  <select className="o-field__input" value={selectedBankLine} onChange={e => setSelectedBankLine(e.target.value)}>
                    <option value="">{label(labelKey('chooseBankLine'))}</option>
                    {bankCandidates.data.map(c => (
                      <option key={c.lineId} value={c.lineId}>
                        {[formatDateValue(c.date), c.label, c.referenceHit ? label(labelKey('refMatch')) : null].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </select>
                </label>
                {canBankReconcile && (
                  <button type="button" className="o-btn o-btn--primary" disabled={!selectedBankLine} onClick={() => void run(linkBankLine)}>
                    {label(labelKey('linkBankLine'))}
                  </button>
                )}
              </>
            ) : !bankCandidates.isPending ? (
              <p role="status">{label(labelKey('noBankLineCandidates'))}</p>
            ) : null}
          </section>
        )}
        {current?.state === 'lost' && <p role="alert">{label(labelKey('opposition'))}</p>}
        {history.data.length > 0 && <ul>{history.data.map(job => <li key={job.jobId}>
          <bdi className="o-cheque-live__number">{job.number}</bdi>
          {[label(labelKey(job.state)),job.reason,job.reprintReason].filter(Boolean).join(' · ')}</li>)}</ul>}
      </>}
      {refusal ? <p role="alert">{label(labelKey(refusal))}</p> : error != null && <ErrorState error={error}/>}

    </fieldset>}
  </details>;
}
