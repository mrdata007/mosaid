// GW2c — Odoo's orange credit alert above the quote / order sheet (V-46; measured `.alert.alert-warning`):
// warning only, Confirmer stays allowed (V-50). With payments.view: customers.credit_check with the document's
// TTC (an order is excluded from the open orders, its own amount being the extra); without it:
// customers.credit_colour and the sentence only, never an amount. Only while the document is open.
import { customersCreditCheck, customersCreditColour } from '@erp/contract';
import { useOp } from '../../../api/query';
import { usePermissions } from '../../../shell/context';
import { alertApplies, alertLines, colourOnlyLines } from './credit';
import './credit.css';

interface Doc {
  id: string;
  customerId: string;
  customerName: string;
  status: string;
  ttcCentimes: number;
}

function AlertBox({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="o-credit-alert" role="alert">
      {lines.map((l) => (
        <div key={l}>{l}</div>
      ))}
    </div>
  );
}

function WithFigures({ doc, kind }: { doc: Doc; kind: 'quote' | 'order' }) {
  const q = useOp(customersCreditCheck, { customerId: doc.customerId, extraCentimes: Math.max(doc.ttcCentimes, 0), excludeOrderId: kind === 'order' ? doc.id : null });
  // loading / refused: nothing (the alert is a hint; the document stays usable)
  return q.data ? <AlertBox lines={alertLines(doc.customerName, q.data)} /> : null;
}

function ColourOnly({ doc }: { doc: Doc }) {
  const q = useOp(customersCreditColour, { customerId: doc.customerId });
  return q.data ? <AlertBox lines={colourOnlyLines(doc.customerName, q.data.colour)} /> : null;
}

function CreditAlert({ doc, kind }: { doc: Doc; kind: 'quote' | 'order' }) {
  const granted = usePermissions();
  if (!alertApplies({ kind, status: doc.status })) return null;
  if (granted.has('payments.view')) return <WithFigures doc={doc} kind={kind} />;
  if (granted.has('sales.view')) return <ColourOnly doc={doc} />;
  return null;
}

/** FormDef.notice of the quote form. */
export function QuoteCreditAlert({ rec }: { rec: Doc }) {
  return <CreditAlert doc={rec} kind="quote" />;
}

/** FormDef.notice of the order form. */
export function OrderCreditAlert({ rec }: { rec: Doc }) {
  return <CreditAlert doc={rec} kind="order" />;
}
