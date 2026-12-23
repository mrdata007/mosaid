// "Joindre la pièce" on a vendor bill entered without a file (0075, Ali 2026-11-18): the scan / photo is sent as
// raw bytes (POST /v1/files?id=<uuid>&kind=document; the id is made when the dialog opens, so a retry with the
// same bytes is the same file), then bills.attach_file. A bill's file is set ONCE: another file afterwards is
// refused (already_decided); a file already used by another document is refused (file_in_use). The Checker
// rule is unchanged by the file: a bill made without a file still needs its approval.
import { locationLabel } from '../inventaire/location-label';
import { billsAttachFile, billsConfirm, billsGet, billsList, billsUpdate, FILE_MAX_BYTES, FileUploadAnswer, ledgerDocumentOptionSet, locationsList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { request } from '../../api/client';
import { draftChanged, expectedOf, found, latestOf, saveDraft } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { FilePicker } from '../../views/form/FilePicker';
import { useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import type { FormAction } from '../../views/form/types';
import { BillCheckWaitingDetail, checkIsWaiting } from './bill-check-wait';
import type { Bill } from './fournisseurs';
import { MoneyEvent, RefusalLine, useMoneyWrite } from './money';
import { DuplicateBillDetail } from './bill-duplicate';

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
            <FilePicker id={inputId} accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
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

/** FW2: the bill's supplier, number and kind (a Bill) let a duplicate_document refusal name the bill already posted. */
type ConfirmRec = { id: string; revision?: string | undefined; lines?: Bill['lines']; kind?: Bill['kind']; supplierId?: string | null; supplierRef?: string | null; fileCheck?: Bill['fileCheck'] };

/**
 * Live test 2026-12-14: a bill entered without a file answered check_required here with only Confirmer / Annuler (a dead
 * end), while the Confirmer without a store offers « Demander la vérification » (confirmBillAction.errorDialogs). The
 * same follow-up is offered here: `requestCheck` is that same action (bills.request_check, purchases.manage), pressed
 * through the form (`onFollow`). A request already waiting gets its « Ouvrir la demande » link instead.
 */
export function ConfirmBillDialog({ rec, onClose, onFollow, requestCheck }: { rec: ConfirmRec; onClose: () => void; onFollow?: (next: FormAction<Bill>) => void; requestCheck?: FormAction<Bill> }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const [event] = useState(() => confirmEventOf(rec.id));
  const w = useMoneyWrite(event);
  const ids = useId();
  // C5: ask for a receiving store only when at least one item line has no matched receipt.
  // 1604: services alone put nothing in stock; the store is still asked on an invoice (a site's store sends their cost to the site).
  const toReceive = (rec.lines ?? []).filter((l) => l.itemId !== null && (l.receiptLineId ?? null) === null);
  const onlyServices = toReceive.length > 0 && toReceive.every((l) => l.isService);
  const bringsStock = !rec.lines || (toReceive.length > 0 && !(onlyServices && rec.kind === 'credit_note'));
  const sources = rec.lines
    ? [...new Set(rec.lines.filter((l) => l.itemId !== null && l.receiptLineId).map((l) => l.receiptSourceNumber).filter((s): s is string => Boolean(s)))]
    : [];
  const locations = useOp(locationsList, {}, { enabled: bringsStock });
  const stores = (locations.data ?? []).filter((l) => l.active && l.kind !== 'damaged');
  const [choice, setChoice] = useState(DEFAULT_STORE);
  const submit = () =>
    void w.run(
      (clientEventId) => client.callOp(billsConfirm, { clientEventId, billId: rec.id, receiveLocationId: bringsStock ? receiveLocationOf(choice) : null, ...expectedOf(rec) }),
      () => {
        if (confirmEvents.get(rec.id) === event) confirmEvents.delete(rec.id);
        onClose();
      },
      'compta:bills.confirmed' as LabelKey,
    );
  const needsCheck = w.refusal === 'check_required';
  const waiting = needsCheck && rec.fileCheck !== undefined && checkIsWaiting({ fileCheck: rec.fileCheck });
  const follow = needsCheck && !waiting && onFollow && requestCheck && grants(granted, requestCheck.needs ?? []) ? requestCheck : null;
  return (
    <Dialog
      title={label(c('title'))}
      onClose={onClose}
      centered
      buttons={[
        follow
          ? { label: label(follow.labelKey), primary: true, onClick: () => onFollow!(follow) }
          : { label: label(w.retryable ? ('compta:money.retry' as LabelKey) : c('confirm')), primary: true, disabled: w.busy || w.blocked || needsCheck, onClick: submit },
        { label: label('compta:money.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      {bringsStock ? (
        <>
          <p className="o-dialog__text">{label(c(onlyServices ? 'bodyServices' : 'body'))}</p>
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-s`}>
              {label(c('store'))}
            </label>
            <div className="o-field__value">
              <select id={`${ids}-s`} className="o-field__input" value={choice} disabled={w.busy} onChange={(e) => setChoice(e.target.value)}>
                <option value={DEFAULT_STORE}>{label(c('default'))}</option>
                {stores.map((l) => (
                  <option key={l.id} value={l.id}>
                    {locationLabel(l.name, l.isDefault)}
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
        </>
      ) : (
        <p className="o-dialog__text">
          {onlyServices
            ? label(c('creditServices'))
            : sources.length > 0
              ? i18n.t('bills.confirmStore.alreadyReceivedOn', { ns: 'compta', docs: sources.join(', ') })
              : label(c('alreadyReceived'))}
        </p>
      )}
      {w.busy && <p role="status">{label('compta:money.working' as LabelKey)}</p>}
      {w.refusal === 'invalid_transition' ? (
        <p className="o-money__refusal" role="alert">
          {label(c('changed'))}
        </p>
      ) : waiting ? null : (
        <RefusalLine refusal={w.refusal} />
      )}
      {waiting && rec.fileCheck && <BillCheckWaitingDetail rec={{ fileCheck: rec.fileCheck }} onClose={onClose} />}
      {/* FW2 (MOS-UX-007): the bill already posted with this number, and a link to it */}
      {w.refusal === 'duplicate_document' && rec.supplierId !== undefined && (
        <DuplicateBillDetail rec={{ id: rec.id, kind: rec.kind ?? 'invoice', supplierId: rec.supplierId, supplierRef: rec.supplierRef ?? null }} onClose={onClose} secondary />
      )}
    </Dialog>
  );
}


const linkKey = (s: string) => `compta:bills.returnLinks.${s}` as LabelKey;
const billLineLabel = (line: Bill['lines'][number]) => `${line.position}. ${line.description ?? ''}`;

export function SupplierReturnLinksDialog({ rec, onClose }: { rec: Bill; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const ids = useId();
  const original = useOp(billsGet, { billId: rec.correctsId ?? rec.id }, { enabled: !!rec.correctsId });
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LabelKey | null>(null);
  const saving = useRef(false);
  const changed = Object.keys(choices).length > 0;
  /** The links the server does not hold as this window shows them, and every one chosen here. */
  const linksInput = (held: Bill) => rec.lines.flatMap((line) => {
    const lineId = line.id;
    if (!lineId) return [];
    const shown = choices[lineId] ?? line.originalLineId ?? '';
    const now = held.lines.find((l) => l.id === lineId)?.originalLineId ?? '';
    return lineId in choices || shown !== now ? [{ lineId, originalLineId: shown || null }] : [];
  });
  const lines = original.data?.lines;

  async function save() {
    if (!changed || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      await saveDraft(rec, async () => found(await client.callOp(billsGet, { billId: rec.id, withRevision: true })),
        (held) => ({ billId: rec.id, header: {}, lines: null, originalLineLinks: linksInput(held) }), (input) => client.callOp(billsUpdate, input));
      await queryClient.invalidateQueries();
      onClose();
    } catch (e) {
      setError(draftChanged(e) ? 'compta:money.refusal.draft_changed' : linkKey('saveError'));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(linkKey('title'))}
      onClose={onClose}
      buttons={[
        { label: label(linkKey('save')), primary: true, disabled: busy || !lines || !changed, onClick: () => void save() },
        { label: label('compta:money.cancel'), onClick: onClose },
      ]}
    >
      {original.isPending && <p role="status">{label('compta:money.working')}</p>}
      {!original.isPending && !lines && <p role="alert">{label(linkKey('loadError'))}</p>}
      {lines && rec.lines.map((line) => {
        if (!line.id) return null;
        const id = line.id;
        const candidates = lines.filter((l) => l.id && l.itemId === line.itemId && l.vatRateBp === line.vatRateBp);
        return (
          <div key={id} className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-${id}`}>
              {billLineLabel(line)}
              {line.lineTotalCentimes !== null && <Money centimes={line.lineTotalCentimes} />}
            </label>
            <select
              id={`${ids}-${id}`}
              value={choices[id] ?? line.originalLineId ?? ''}
              disabled={busy || !candidates.length}
              onChange={(e) => setChoices({ ...choices, [id]: e.target.value })}
            >
              <option value="">{label(linkKey(candidates.length ? 'automatic' : 'noMatch'))}</option>
              {candidates.map((l) => <option key={l.id} value={l.id}>{billLineLabel(l)}</option>)}
            </select>
          </div>
        );
      })}
      {error && <p role="alert">{label(error)}</p>}
    </Dialog>
  );
}

/** The bill without what this window sets first, and without the state of its check: what must not have moved meanwhile. */
const besidesReason = ({ revision: _r, creditNoteReason: _c, fileCheck: _f, ...bill }: Bill) => JSON.stringify(bill);

export function SupplierCreditReasonDialog({ rec, onClose }: { rec: Bill; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const id = useId();
  const [reason, setReason] = useState<'return' | 'discount'>(rec.creditNoteReason ?? 'return');
  const [reference, setReference] = useState('');
  const [originalId, setOriginalId] = useState('');
  const w = useMoneyWrite();
  // 1608: the bill this window goes on from, and as it was just before its own write of the reason
  const copy = useRef(rec);
  const before = useRef<{ bill: Bill; reason: 'return' | 'discount' } | null>(null);
  const needsOriginal = reason === 'discount' && !rec.correctsId;
  const search = reference.trim();
  const originals = useOp(billsList, {
    filters: ['confirmed', 'invoices'], ...(rec.supplierId ? { supplierId: rec.supplierId } : {}), search: search ? { field: 'reference', text: search } : null,
    groupBy: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 30, groupKey: null,
  }, { enabled: needsOriginal && !!search && !!rec.supplierId });
  const options = (originals.data?.rows ?? []).filter((bill) => bill.supplierId === rec.supplierId && bill.kind === 'invoice');
  const canSave = !w.busy && !w.blocked && (!needsOriginal || options.some((bill) => bill.id === originalId));

  function save() {
    if (!canSave) return;
    void w.run(async (clientEventId) => {
      const readBill = async () => found(await client.callOp(billsGet, { billId: rec.id, withRevision: true }));
      // Two writes follow: a bill changed since is refused before the first, so nothing is left half saved.
      const now = await readBill();
      const own = before.current;
      // the reason alone moved, and to the one this window sent: its own write, whose answer was lost
      const mine = own && besidesReason(now) === besidesReason(own.bill) && [own.bill.creditNoteReason, own.reason].includes(now.creditNoteReason ?? null);
      if (now.revision !== copy.current.revision && mine) copy.current = now;
      else await latestOf(copy.current, async () => now);
      before.current = { bill: now, reason };
      // Set the treatment first. If saving the link fails, confirmation still refuses an
      // unlinked discount and cannot silently treat it as a return.
      await client.callOp(ledgerDocumentOptionSet, {
        clientEventId, targetType: 'supplier_invoice', targetId: rec.id, option: 'credit_note_reason', value: reason,
      });
      // the link may be there already: an earlier try whose answer was lost
      if (!needsOriginal || now.correctsId === originalId) return;
      // the reason is part of the revision: go on from the bill as that write left it, if nothing else moved
      const after = await readBill();
      if (besidesReason(after) !== besidesReason(now) || after.creditNoteReason !== reason) throw new ApiFailure(409, 'draft_changed');
      if (after.revision !== now.revision) copy.current = after;
      await saveDraft(copy.current, readBill, () => ({ billId: rec.id, header: { correctsId: originalId }, lines: null }), (input) => client.callOp(billsUpdate, input));
    }, onClose, linkKey('reasonSaved'));
  }

  return (
    <Dialog
      title={label(linkKey('reasonTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(linkKey('save')), primary: true, disabled: !canSave, onClick: save },
        { label: label('compta:money.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-field">
        <label className="o-field__label" htmlFor={id}>{label(linkKey('reasonTitle'))}</label>
        <select id={id} value={reason} disabled={w.busy || w.blocked}
          onChange={(event) => setReason(event.target.value === 'discount' ? 'discount' : 'return')}>
          <option value="return">{label(linkKey('reasonReturn'))}</option>
          <option value="discount">{label(linkKey('reasonDiscount'))}</option>
        </select>
      </div>
      {needsOriginal && (
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${id}-ref`}>{label(linkKey('originalReference'))}</label>
          <input id={`${id}-ref`} value={reference} disabled={w.busy}
            onChange={(event) => { setReference(event.target.value); setOriginalId(''); }} />
          <label className="o-field__label" htmlFor={`${id}-original`}>{label(linkKey('originalInvoice'))}</label>
          <select id={`${id}-original`} value={originalId} disabled={w.busy || !options.length}
            onChange={(event) => setOriginalId(event.target.value)}>
            <option value="">{label(linkKey('chooseOriginal'))}</option>
            {options.map((bill) => <option key={bill.id} value={bill.id}>{bill.supplierRef ?? bill.invoiceDate ?? bill.id}</option>)}
          </select>
          {search && rec.supplierId && originals.isPending && <p role="status">{label(linkKey('loadingOriginal'))}</p>}
          {search && (!rec.supplierId || (originals.isSuccess && !options.length)) && <p role="status">{label(linkKey('noOriginal'))}</p>}
          {originals.isError && <p role="alert">{label(linkKey('loadError'))} <button type="button" className="o-btn o-btn--link" onClick={() => void originals.refetch()}>{label(linkKey('retryOriginal'))}</button></p>}
        </div>
      )}
      <RefusalLine refusal={w.refusal} />
    </Dialog>
  );
}
