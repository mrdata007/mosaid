// The VAT to withhold on a payment (fiscal.withholding_advice): one line saying what to pay and why, and « Appliquer » that
// fills the amounts. Nothing is drawn when nothing is withheld. The figures come from the server's own payment rule.
import { fiscalWithholdingAdvice } from '@erp/contract';
import { useEffect, useState } from 'react';
import { useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Dialog } from '../../views/dialog/Dialog';
import { moneyInput, parseMoney } from '../../views/form/parse';
import type { ProofForm } from './settlement-evidence';

const WAIT_MS = 400;
/** The value once the person stopped typing for a moment (no request per key). */
function useSettled(value: number | null): number | null {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = window.setTimeout(() => setSettled(value), WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [value, settled]);
  return settled;
}

/** VAT the law asks to withhold (books on), on screen and not applied: the window asks before it records the whole amount. */
export interface WithholdingDue {
  /** The amount typed: the answer « Payer la totalité » holds for this amount only. */
  amountCentimes: number;
  withheldCentimes: number;
  net: string;
  proof: ProofForm;
}

export function PayWholeDialog({ withheldCentimes, text, onWithhold, onWhole, onClose }: {
  withheldCentimes: number;
  text: (key: string, values?: Record<string, string>) => string;
  onWithhold: () => void;
  onWhole: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={text('whole.title')}
      onClose={onClose}
      buttons={[
        { label: text('whole.withhold'), primary: true, onClick: onWithhold },
        { label: text('whole.pay'), onClick: onWhole },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{text('whole.law', { withheld: `\u2066${formatMoney(withheldCentimes)}\u2069` })}</p>
        <p className="o-dialog__text">{text('whole.nature')}</p>
      </div>
    </Dialog>
  );
}

export function WithholdingLine({ direction, documentId, number, paidOn, paymentId, amount, proof, limit, disabled, text, onApply, onDue }: {
  direction: 'in' | 'out';
  documentId: string;
  /** The bill's number, for our own certificate's reference (a supplier payment). */
  number: string | null | undefined;
  paidOn: string | null;
  /** The advance being applied: its own day counts. */
  paymentId?: string;
  /** The amount typed (centimes): what is settled, withholding included, until « Appliquer » makes it the net. */
  amount: number | null;
  proof: ProofForm;
  /** An advance: what it can still pay. The whole document is proposed first, then only this much of it. */
  limit?: { openCentimes: number; freeCentimes: number };
  disabled: boolean;
  /** The sentences (money.withholding.*): the window that draws the line holds the catalogue. */
  text: (key: string, values?: Record<string, string>) => string;
  onApply: (amount: string, proof: ProofForm) => void;
  /** Told at each change; null when there is nothing to ask. */
  onDue?: (due: WithholdingDue | null) => void;
}) {
  const declared = proof.gross?.trim() ? parseMoney(proof.gross) : null;
  const wanted = declared ?? limit?.openCentimes ?? amount;
  const gross = useSettled(wanted);
  const ask = (grossCentimes: number | null, enabled: boolean) => [
    { direction, documentId, paidOn: paidOn ?? '', ...(grossCentimes ? { grossCentimes } : {}), ...(paymentId ? { paymentId } : {}) },
    { enabled: enabled && paidOn !== null && grossCentimes !== null && grossCentimes > 0 },
  ] as const;
  const whole = useOp(fiscalWithholdingAdvice, ...ask(gross, true));
  const tooMuch = declared === null && limit !== undefined && (whole.data?.netCentimes ?? 0) > limit.freeCentimes;
  const part = useOp(fiscalWithholdingAdvice, ...ask(limit?.freeCentimes ?? null, tooMuch));
  const q = tooMuch ? part : whole;
  // while the person types, the last answer is for another amount: it is neither shown nor applied
  const settled = gross === wanted;
  const a = settled && !q.error ? q.data : null;
  const apply = a ? {
    net: moneyInput(a.netCentimes),
    proof: {
      ...proof,
      gross: moneyInput(a.grossCentimes),
      // our own certificate for a supplier; a customer gives his
      ...(direction === 'out' && !proof.certificate?.trim() && number ? { certificate: `RAS ${number}`.slice(0, 180) } : {}),
    },
  } : null;
  // a gross declared by hand above the amount is a withholding already: the server checks it
  const due = a && apply && a.required && direction === 'out' && amount !== null && (declared === null || declared === amount)
    ? { amountCentimes: amount, withheldCentimes: a.withheldCentimes, ...apply } : null;
  useEffect(() => {
    onDue?.(due);
    return () => onDue?.(null);
  });
  if (settled && q.error) return <p role="status" className="o-dialog__text">{text('failed')}</p>;
  if (!a || !apply) return null;
  // isolated left-to-right: an amount never turns around inside an Arabic sentence
  const withheld = `\u2066${formatMoney(a.withheldCentimes)}\u2069`;
  const net = `\u2066${formatMoney(a.netCentimes)}\u2069`;
  const reason = a.reason === 'works' || a.reason === 'service_public' ? a.reason : (`${a.reason}_${a.certificateValid ? 'valid' : 'none'}`);
  const sentence = direction === 'in'
    ? text('in', { withheld, net })
    : text('out', { withheld, net, reason: text(`reason.${reason}`) });
  const applied = declared === a.grossCentimes && amount === a.netCentimes;
  return (
    <div className="o-money__withholding" role="status">
      <p>{a.required || direction === 'in' ? sentence : text('advice', { text: sentence })}</p>
      {!applied && (
        <button
          type="button"
          className="o-btn"
          disabled={disabled}
          onClick={() => onApply(apply.net, apply.proof)}
        >
          {text('apply')}
        </button>
      )}
    </div>
  );
}
