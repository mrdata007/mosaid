// "Joindre la pièce" on a vendor bill entered without a file (0075, Ali 2026-11-18): the scan / photo is sent as
// raw bytes (POST /v1/files?id=<uuid>&kind=document; the id is made when the dialog opens, so a retry with the
// same bytes is the same file), then bills.attach_file. A bill's file is set ONCE: another file afterwards is
// refused (already_decided); a file already used by another document is refused (file_in_use). The Checker
// rule is unchanged by the file: a bill made without a file still needs its approval.
import { billsAttachFile, billsConfirm, FILE_MAX_BYTES, FileUploadAnswer, locationsList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { MoneyEvent, RefusalLine, useMoneyWrite } from './money';

const k = (s: string) => `compta:attach.${s}` as LabelKey;

export const ATTACH_REFUSALS = ['file_in_use', 'already_decided', 'invalid_file', 'too_large', 'network', 'forbidden', 'unsupported', 'other'] as const;
export type AttachRefusal = (typeof ATTACH_REFUSALS)[number];

export function attachRefusalOf(e: unknown): AttachRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  return (ATTACH_REFUSALS as readonly string[]).includes(e.code) ? (e.code as AttachRefusal) : 'other';
}

export function AttachFileDialog({ rec, onClose }: { rec: { id: string }; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const inputId = useId();
  // made when the dialog opens: the same file sent again is the same upload (contract files.ts)
  const [fileId] = useState(() => crypto.randomUUID());
  const [file, setFile] = useState<File | null>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<AttachRefusal | null>(null);

  async function send() {
    if (!file || sending.current) return;
    if (file.size > FILE_MAX_BYTES) {
      setRefusal('too_large');
      return;
    }
    const upload = session.transport.upload?.bind(session.transport);
    if (!upload) {
      setRefusal('unsupported');
      return;
    }
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await request(() => upload(`/v1/files?id=${fileId}&kind=document`, file), FileUploadAnswer, false);
      await client.callOp(billsAttachFile, { billId: rec.id, fileId });
      await queryClient.invalidateQueries();
      toast.success(label(k('done')));
      onClose();
    } catch (e) {
      setRefusal(attachRefusalOf(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('title'))}
      onClose={onClose}
      buttons={[
        { label: label(refusal === 'network' ? 'compta:money.retry' : k('confirm')), primary: true, disabled: busy || !file, onClick: () => void send() },
        { label: label('compta:money.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('body'))}</p>
        <div className="o-field">
          <label className="o-field__label" htmlFor={inputId}>
            {label(k('file'))}
          </label>
          <div className="o-field__value">
            <input id={inputId} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
        </div>
        {busy && <p role="status">{label('compta:money.working')}</p>}
        {refusal && (
          <p className="o-money__refusal" role="alert">
            {label(k(`refusal.${refusal}`))}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---- "Confirmer" on a bill that brings items (audit N7, REVIEW STOP: stock) ------------------------------------------
// bills.confirm takes the goods into the store named here (receiveLocationId; null = the default depot, as before).
// The event id is the money rule's (money.tsx): kept after a network failure, renewed after a refusal that wrote nothing,
// so another store may be chosen after a refusal. The PIN is asked by the API client.

const c = (s: string) => `compta:bills.confirmStore.${s}` as LabelKey;
const DEFAULT_STORE = '';

/** The receiving place as bills.confirm takes it: the default depot (nothing chosen) is null. */
export const receiveLocationOf = (choice: string): string | null => (choice === DEFAULT_STORE ? null : choice);

/** One bills.confirm event per bill: closing and reopening the dialog after a lost answer sends the same id (the database answers the first result). */
const confirmEvents = new Map<string, MoneyEvent>();
function confirmEventOf(billId: string): MoneyEvent {
  let e = confirmEvents.get(billId);
  if (!e) confirmEvents.set(billId, (e = new MoneyEvent()));
  return e;
}

export function ConfirmBillDialog({ rec, onClose }: { rec: { id: string }; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite(confirmEventOf(rec.id));
  const ids = useId();
  const locations = useOp(locationsList, {});
  const stores = (locations.data ?? []).filter((l) => l.active && l.kind !== 'damaged');
  const [choice, setChoice] = useState(DEFAULT_STORE);
  const submit = () =>
    void w.run((clientEventId) => client.callOp(billsConfirm, { clientEventId, billId: rec.id, receiveLocationId: receiveLocationOf(choice) }), onClose, 'compta:bills.confirmed' as LabelKey);
  return (
    <Dialog
      title={label(c('title'))}
      onClose={onClose}
      centered
      buttons={[
        { label: label(w.retryable ? ('compta:money.retry' as LabelKey) : c('confirm')), primary: true, disabled: w.busy || w.blocked, onClick: submit },
        { label: label('compta:money.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(c('body'))}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${ids}-s`}>
          {label(c('store'))}
        </label>
        <div className="o-field__value">
          <select id={`${ids}-s`} className="o-field__input" value={choice} disabled={w.busy} onChange={(e) => setChoice(e.target.value)}>
            <option value={DEFAULT_STORE}>{label(c('default'))}</option>
            {stores.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {locations.isError && (
        <p className="o-money__refusal" role="alert">
          {label(c('storesFailed'))}
        </p>
      )}
      {w.busy && <p role="status">{label('compta:money.working' as LabelKey)}</p>}
      {w.refusal === 'invalid_transition' ? (
        <p className="o-money__refusal" role="alert">
          {label(c('changed'))}
        </p>
      ) : (
        <RefusalLine refusal={w.refusal} />
      )}
    </Dialog>
  );
}
