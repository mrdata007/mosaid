// GW2c — Odoo's orange credit alert above the quote / order sheet (V-46; measured `.alert.alert-warning`):
// warning only, Confirmer stays allowed (V-50). With payments.view: customers.credit_check with the document's
// TTC (an order is excluded from the open orders, its own amount being the extra); without it:
// customers.credit_colour and the sentence only, never an amount. Only on an open quote (draft / sent): once
// confirmed the order shows no orange alert (Odoo). 0186: a customer on manual credit hold gets the red strip
// (CreditHold.tsx) instead, on the quote and on the open order.
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../../i18n/format';
import { customersCreditCheck, customersCreditColour } from '@erp/contract';
import { useOp } from '../../../api/query';
import { usePermissions } from '../../../shell/context';
import { alertApplies, alertLines, colourOnlyLines } from './credit';
import { HoldStrip, useCreditHold } from './CreditHold';
import { LatePayerBanner } from './LatePayerBanner';
import './credit.css';

interface Doc {
  id: string;
  customerId: string;
  customerName: string;
  status: string;
  ttcCentimes: number;
}

function AlertBox({ lines, limit }: { lines: string[]; limit?: number | null }) {
  const { t } = useTranslation('ventes');
  if (lines.length === 0) return null;
  return (
    <div className="o-credit-alert" role="alert">
      <details>
        <summary>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 4h.01" />
          </svg>
          {limit != null ? <>{t('bureau.limit') + ' · '}<bdi dir="ltr">{formatMoney(limit)}</bdi></> : t('bureau.credit')}
        </summary>
        {lines.map((line) => <div key={line}>{line}</div>)}
      </details>
    </div>
  );
}

function WithFigures({ doc, kind }: { doc: Doc; kind: 'quote' | 'order' }) {
  const q = useOp(customersCreditCheck, { customerId: doc.customerId, extraCentimes: Math.max(doc.ttcCentimes, 0), excludeOrderId: kind === 'order' ? doc.id : null });
  // loading / refused: nothing (the alert is a hint; the document stays usable)
  return q.data ? <AlertBox limit={q.data.overLimit ? q.data.creditLimitCentimes : null} lines={alertLines(doc.customerName, q.data)} /> : null;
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

/** FormDef.notice of the quote form: the red hold strip instead of the orange alert while the customer is on hold. */
export function QuoteCreditAlert({ rec }: { rec: Doc }) {
  const open = alertApplies({ kind: 'quote', status: rec.status });
  const hold = useCreditHold(open ? rec.customerId : null);
  if (!open) return null;
  // the alert waits for the hold's answer (no orange flash before the red strip)
  if (hold.isPending && hold.fetchStatus !== 'idle') return null;
  return hold.data?.onHold ? <HoldStrip hold={hold.data} /> : <CreditAlert doc={rec} kind="quote" />;
}

/** FormDef.notice of the order form: the red hold strip + late-payer warning while the order is open. */
export function OrderCreditAlert({ rec }: { rec: Doc }) {
  const open = rec.status === 'open';
  const hold = useCreditHold(open ? rec.customerId : null);
  return (
    <>
      <HoldStrip hold={hold.data} />
      {open && <LatePayerBanner customerId={rec.customerId} />}
    </>
  );
}

/** W5-3d: late-payer warning banner on new and open quotes (warns, never blocks). */
export function QuoteLatePayerNotice({
  draft,
  rec,
}: {
  draft: { customer: { value: string } | null };
  rec: { customerId: string; status: string } | null;
}) {
  const open = rec === null || rec.status === 'draft' || rec.status === 'sent';
  const customerId = open ? (draft.customer?.value ?? rec?.customerId ?? null) : null;
  return <LatePayerBanner customerId={customerId} />;
}

/** W5-3d: late-payer warning banner on draft customer invoices (warns, never blocks). */
export function InvoiceLatePayerNotice({ rec }: { rec: { customerId: string; status: string; kind?: string } }) {
  const show = rec.status === 'draft' && rec.kind !== 'credit_note';
  return show ? <LatePayerBanner customerId={rec.customerId} /> : null;
}
