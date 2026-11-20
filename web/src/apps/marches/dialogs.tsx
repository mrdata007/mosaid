// "Marquer déposé" (tenders.mark_submitted, tenders.submit + fresh PIN asked by the API client) and the lost dialog
// (M-MP-11; pattern of the CRM lost dialog). Before the button can be pressed the dialog shows the "prêt à déposer ?"
// list from the reads (rule 6), so tender_not_ready / check_required never arrive as a bare error. After the deadline
// (the server's grey chip on an open bid) the dialog becomes "Dépôt déjà fait sur le portail ?" (rule 7, Verdict MP1
// F5): the filing time as Casablanca wall-clock TEXT, a note of 10 to 500 characters and the portal receipt are all
// required; the receipt goes into the tender's Drive folder first (drive_documents.create, its own event + file id)
// and is LINKED to the tender (MP1b, 0103 _drive_check_link takes 'tender'). On a filing in time the receipt is
// optional (same upload, same link) when the person may upload.
import { driveDocumentsCreate, tendersMarkLost, tendersMarkSubmitted } from '@erp/contract';
import { useRef, useState } from 'react';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseMoney } from '../../views/form/parse';
import { Loading, ErrorState } from '../../views/states/states';
import { uploadKey, uploadThen } from '../documents/events';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { grants } from '../permissions';
import { allReady, deadlinePassed, localText, noteOk, parseLocalText, parseWhole, type Tender } from './logic';
import { ReadyList, useGate } from './panels';
import { LocalInput, mk, mt, Refusal, Row, useWrite } from './ui';

export function FileDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const session = useSession();
  const granted = usePermissions();
  const gate = useGate(rec);
  const w = useWrite();
  const late = deadlinePassed(rec);
  const [at, setAt] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [bad, setBad] = useState<{ at?: true; note?: true; file?: true }>({});
  const receiptId = useRef<string | null>(null);
  const ready = !gate.pending && !gate.error && allReady(gate.items);
  const canUpload = grants(granted, ['drive.upload']) && rec.driveFolderId !== null;

  const submit = () => {
    const local = parseLocalText(at);
    const b: typeof bad = {};
    if (local === 'invalid' || (late && local === null)) b.at = true;
    if (late ? !noteOk(note) : note.trim().length > 500) b.note = true;
    if (late && !file && !receiptId.current) b.file = true;
    setBad(b);
    if (Object.keys(b).length > 0 || !ready) return;
    void w.run(async () => {
      if (!receiptId.current && file && canUpload) {
        const folderId = rec.driveFolderId!;
        const out = await uploadThen(session.transport, uploadKey(`receipt:${rec.id}`, file), file, (fileId, eventId) =>
          client.callOp(driveDocumentsCreate, { clientEventId: eventId, folderId, name: file.name.slice(0, 200) || 'recu.pdf', fileId, linked: { recordType: 'tender', recordId: rec.id }, docType: null, issuedOn: null, expiresOn: null }),
        );
        receiptId.current = out.id;
      }
      const content = { tenderId: rec.id, submittedAtLocal: local === 'invalid' ? null : local, note: note.trim() || null, receiptDocumentId: receiptId.current };
      await withTenderEvent(contentKey('submit', rec.id, content), (clientEventId) => client.callOp(tendersMarkSubmitted, { clientEventId, ...content }), CONTENT_EVENT_MS);
    }, onClose, mk('file.done'));
  };

  return (
    <Dialog
      title={label(mk(late ? 'file.lateTitle' : 'file.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk(late ? 'file.lateSubmit' : 'file.submit')), primary: true, onClick: submit, disabled: w.busy || !ready || (late && !canUpload) },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{late ? mt('file.lateBody', { deadline: localText(rec.submissionDeadlineLocal) }) : label(mk('file.body'))}</p>
      <section aria-label={label(mk('ready.title'))}>
        <h3 className="o-mp-h3">{label(mk('ready.title'))}</h3>
        {gate.pending ? <Loading rows={3} /> : gate.error ? <ErrorState error={gate.error} onRetry={gate.retry} /> : <ReadyList items={gate.items} />}
        {!gate.pending && !gate.error && !ready && <p className="o-mp-warn">{label(mk('file.notReady'))}</p>}
      </section>
      <Row labelKey={mk(late ? 'file.atLate' : 'file.at')} hint={mk(late ? 'file.atLateHint' : 'file.atHint')}>
        {(id) => <LocalInput id={id} value={at} invalid={bad.at} onChange={(v) => (setAt(v), setBad((x) => ({ ...x, at: undefined })))} />}
      </Row>
      {bad.at && (
        <p className="o-field__error" role="alert">
          {label(mk(late ? 'file.atRequired' : 'fields.localInvalid'))}
        </p>
      )}
      <Row labelKey={mk(late ? 'file.noteLate' : 'file.note')}>
        {(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={500} value={note} aria-invalid={bad.note || undefined} onChange={(e) => (setNote(e.target.value), setBad((x) => ({ ...x, note: undefined })))} />}
      </Row>
      {late && <p className="o-mp-hint">{mt('file.noteCount', { n: note.trim().length })}</p>}
      {bad.note && (
        <p className="o-field__error" role="alert">
          {label(mk('file.noteRule'))}
        </p>
      )}
      {(late || canUpload) && (
        <>
          <Row labelKey={mk(late ? 'file.receipt' : 'file.receiptOptional')}>
            {(id) => <input id={id} type="file" className="o-field__input" accept="application/pdf,image/*" aria-invalid={bad.file || undefined} disabled={!canUpload} onChange={(e) => (setFile(e.target.files?.[0] ?? null), (receiptId.current = null), setBad((x) => ({ ...x, file: undefined })))} />}
          </Row>
          {late && !canUpload && <p className="o-mp-warn">{label(mk('file.noUpload'))}</p>}
          {bad.file && (
            <p className="o-field__error" role="alert">
              {label(mk('file.receiptRequired'))}
            </p>
          )}
        </>
      )}
      <p className="o-mp-hint">{label(mk('file.pin'))}</p>
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** M-MP-11 Perdu: winner, winning price, our rank, reason (all optional); the provisoires go to release. */
export function LostDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [winner, setWinner] = useState('');
  const [amount, setAmount] = useState('');
  const [rank, setRank] = useState('');
  const [reason, setReason] = useState('');
  const [bad, setBad] = useState(false);
  const submit = () => {
    const a = amount.trim() ? parseMoney(amount) : null;
    const r = rank.trim() ? parseWhole(rank, 1, 1000) : null;
    if ((amount.trim() && a === null) || (rank.trim() && r === null)) {
      setBad(true);
      return;
    }
    void w.run(() => client.callOp(tendersMarkLost, { tenderId: rec.id, winnerName: winner.trim() || null, winningAmountCentimes: a, ourRank: r, reason: reason.trim() || null }), onClose);
  };
  return (
    <Dialog
      title={label(mk('lost.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('actions.lost')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{label(mk('lost.body'))}</p>
      <Row labelKey={mk('lost.winner')}>{(id) => <input id={id} className="o-field__input" maxLength={200} value={winner} onChange={(e) => setWinner(e.target.value)} />}</Row>
      <Row labelKey={mk('lost.amount')} hint={mk('lost.amountHint')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={amount} onChange={(e) => (setAmount(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={mk('lost.rank')}>{(id) => <input id={id} className="o-field__input" inputMode="numeric" value={rank} onChange={(e) => (setRank(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={mk('lost.reason')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(mk('lost.invalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}
