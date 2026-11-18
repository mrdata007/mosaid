// Achats › order form dialogs of A3d (0099):
//  - "Créer une facture" (A-03, Odoo's billing on received quantities): bills.propose with purchaseOrderId. The
//    database makes the lines (received - already on the order's bills not rejected) and their amounts; the web
//    sends no line and no amount. The bill is made "sans pièce" (fileId null): the supplier's paper is attached in
//    Comptabilité, where the bill opens. One event id per order by the money rule (events.ts): kept after a
//    failure of unknown outcome (a second click or a reopened dialog sends the same id: the same bill), dropped
//    after a success.
//  - "Référence fournisseur" on a sent order: purchase_orders.set_supplier_ref (a draft takes it with its save).
import { billsPropose, purchaseOrdersSetSupplierRef } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { useToast } from '../../views/states/states';
import { refusalOf } from '../comptabilite/money';
import type { LabelKey } from '../registry';
import type { PurchaseOrder } from './commandes.form';
import { poNumber } from './commandes.list';
import { withEvent } from './events';

const k = (s: string) => `achats:form.${s}` as LabelKey;

/** Codes of these writes said in plain words; the rest falls back to the money refusals (compta). */
const OWN_CODES = ['empty_document', 'invalid_transition', 'invalid_event', 'not_found'] as const;
export function writeRefusalText(group: 'bill' | 'ref', e: unknown): string {
  const code = e instanceof ApiFailure ? e.code : '';
  if ((OWN_CODES as readonly string[]).includes(code)) return i18n.t(`form.${group}Errors.${code}` as 'form.billErrors.empty_document', { ns: 'achats' });
  return i18n.t(`money.refusal.${refusalOf(e)}` as 'money.refusal.other', { ns: 'compta' });
}

/** The bills.propose input of "Créer une facture": the order, its supplier, no line, no amount (the database's). */
export function billFromOrderInput(rec: PurchaseOrder, clientEventId: string) {
  return {
    clientEventId,
    purchaseOrderId: rec.id,
    fileId: null,
    kind: 'invoice' as const,
    header: { supplierId: rec.supplierId, supplierRef: null, invoiceDate: null, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
    lines: [],
  };
}

export function CreateBillDialog({ rec, onClose }: { rec: PurchaseOrder; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // invalid_event: the bill may already exist — no retry, the person reloads and checks (money rule)
  const [blocked, setBlocked] = useState(false);

  async function submit() {
    if (sending.current || blocked) return;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const { id } = await withEvent(`bill-from-po:${rec.id}`, (clientEventId) => client.callOp(billsPropose, billFromOrderInput(rec, clientEventId)));
      await queryClient.invalidateQueries();
      toast.success(label(k('bill.done')));
      onClose();
      navigate(`/a/comptabilite/factures-fournisseurs/${id}`);
    } catch (e) {
      setMessage(writeRefusalText('bill', e));
      if (e instanceof ApiFailure && e.code === 'invalid_event') setBlocked(true);
      if (e instanceof ApiFailure && (e.code === 'invalid_transition' || e.code === 'empty_document')) await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('bill.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('bill.confirm')), primary: true, disabled: busy || blocked, onClick: () => void submit() },
        { label: label(k('cancelConfirm.back')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{i18n.t('form.bill.body', { ns: 'achats', number: poNumber(rec), supplier: rec.supplierName })}</p>
      <p className="o-dialog__text">{label(k('bill.noFile'))}</p>
      {message && (
        <p className="o-money__refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

export function SupplierRefDialog({ rec, onClose }: { rec: PurchaseOrder; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [value, setValue] = useState(rec.supplierRef ?? '');
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    const ref = value.trim();
    if (ref.length > 100) return setMessage(label(k('refErrors.tooLong')));
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    try {
      // the same value again changes nothing: no event id needed (contract)
      await client.callOp(purchaseOrdersSetSupplierRef, { purchaseOrderId: rec.id, supplierRef: ref || null });
      await queryClient.invalidateQueries();
      toast.success(label(k('ref.done')));
      onClose();
    } catch (e) {
      setMessage(writeRefusalText('ref', e));
      if (e instanceof ApiFailure && e.code === 'invalid_transition') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('ref.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('ref.save')), primary: true, disabled: busy, onClick: () => void submit() },
        { label: label(k('cancelConfirm.back')), onClick: onClose },
      ]}
    >
      <div className="o-field">
        <label className="o-field__label" htmlFor={id}>
          {label(k('fields.supplierRef'))}
        </label>
        <div className="o-field__value">
          <input id={id} className="o-field__input" value={value} maxLength={100} onChange={(e) => setValue(e.target.value)} />
        </div>
      </div>
      {message && (
        <p className="o-money__refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}
