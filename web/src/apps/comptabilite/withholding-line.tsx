// The VAT to withhold on a payment (fiscal.withholding_advice): one line saying what to pay and why, and « Appliquer » that
// fills the amounts. Nothing is drawn when nothing is withheld. The figures come from the server's own payment rule.
import { fiscalWithholdingAdvice } from '@erp/contract';
import { useEffect, useState } from 'react';
import { useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { grants } from '../permissions';
import type { ProofForm } from './settlement-evidence';

const WAIT_MS = 400;
/** The value once the person stopped typing for a moment (no request per key). */
function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = window.setTimeout(() => setSettled(value), WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [value, settled]);
  return settled;
}

type Text = (key: string, values?: Record<string, string>) => string;

/** VAT to withhold on screen and not applied. */
export interface WithholdingDue {
  /** The law asks for it (books on): the window asks before it records the whole amount. */
  ask: boolean;
  withheldCentimes: number;
  net: string;
  proof: ProofForm;
}

/** Correcting the nature of a bill needs purchases.manage: the others are told whom to ask. */
export function useMayCorrectNature(): boolean {
  return grants(usePermissions(), ['purchases.manage']);
}

/** `withheldCentimes` null: the server asks for a withholding this window could not calculate, only paying whole is offered. */
export function PayWholeDialog({ withheldCentimes, text, onWithhold, onWhole, onClose }: {
  withheldCentimes: number | null;
  text: Text;
  onWithhold: () => void;
  onWhole: () => void;
  onClose: () => void;
}) {
  const mayCorrect = useMayCorrectNature();
  return (
    <Dialog
      title={text('whole.title')}
      onClose={onClose}
      buttons={withheldCentimes === null
        ? [{ label: text('whole.back'), primary: true, onClick: onClose }, { label: text('whole.pay'), onClick: onWhole }]
        : [{ label: text('whole.withhold'), primary: true, onClick: onWithhold }, { label: text('whole.pay'), onClick: onWhole }]}
    >
      <div className="o-money">
        <p className="o-dialog__text">
          {withheldCentimes === null ? text('whole.lawNoAmount') : text('whole.law', { withheld: `\u2066${formatMoney(withheldCentimes)}\u2069` })}
        </p>
        <p className="o-dialog__text">{text(mayCorrect ? 'whole.nature' : 'whole.natureAsk')}</p>
      </div>
    </Dialog>
  );
}

export function WithholdingLine({ direction, documentId, number, paidOn, paymentId, amount, proof, disabled, text, onApply, onProof, onDue }: {
  direction: 'in' | 'out';
  documentId: string;
  /** The bill's number, for our own certificate's reference (a supplier payment). */
  number: string | null | undefined;
  paidOn: string | null;
  /** The advance being applied: its own day counts. */
  paymentId?: string;
  /** The amount typed (centimes): the money that moves. The server says what part of the document it settles. */
  amount: number | null;
  proof: ProofForm;
  disabled: boolean;
  /** The sentences (money.withholding.*): the window that draws the line holds the catalogue. */
  text: Text;
  onApply: (amount: string, proof: ProofForm) => void;
  onProof: (proof: ProofForm) => void;
  /** Told at each change; null when nothing is to apply. */
  onDue?: (due: WithholdingDue | null) => void;
}) {
  const { applied, ...typedProof } = proof;
  // a gross typed by hand is calculated as typed; the one « Appliquer » filled follows the amount
  const declared = !applied && proof.gross?.trim() ? parseMoney(proof.gross) : null;
  const wanted = declared !== null ? `g${declared}` : amount !== null && amount > 0 ? `a${amount}` : null;
  const settledKey = useSettled(wanted);
  const cents = Number(settledKey?.slice(1) ?? 0);
  const q = useOp(
    fiscalWithholdingAdvice,
    { direction, documentId, paidOn: paidOn ?? '', ...(settledKey?.startsWith('g') ? { grossCentimes: cents } : { amountCentimes: cents }), ...(paymentId ? { paymentId } : {}) },
    { enabled: paidOn !== null && cents > 0 },
  );
  // while the person types, the last answer is for another amount: it is neither shown nor applied
  const settled = settledKey === wanted && wanted !== null;
  const a = settled && !q.error ? (q.data ?? null) : null;
  const stale = applied !== undefined && amount !== applied.amountCentimes;
  useEffect(() => {
    if (!stale) return;
    const { gross: _gross, certificate, ...rest } = typedProof;
    onProof({ ...rest, ...(certificate && certificate !== applied.certificate ? { certificate } : {}) });
  });
  // our own certificate for a supplier; a customer gives his
  const certificate = direction === 'out' && !proof.certificate?.trim() && number ? `RAS ${number}`.slice(0, 180) : undefined;
  const isApplied = a !== null && amount === a.netCentimes && !!proof.gross?.trim() && parseMoney(proof.gross) === a.grossCentimes;
  const due: WithholdingDue | null = a && !isApplied ? {
    ask: a.required && direction === 'out' && amount !== null && (declared === null || declared === amount),
    withheldCentimes: a.withheldCentimes,
    net: moneyInput(a.netCentimes),
    proof: {
      ...typedProof,
      gross: moneyInput(a.grossCentimes),
      ...(certificate ? { certificate } : {}),
      applied: { gross: moneyInput(a.grossCentimes), amountCentimes: a.netCentimes, ...(certificate ? { certificate } : {}) },
    },
  } : null;
  useEffect(() => {
    onDue?.(due);
    return () => onDue?.(null);
  });
  if (settled && q.error) return <p role="status" className="o-dialog__text">{text('failed')}</p>;
  if (!a) return null;
  // isolated left-to-right: an amount never turns around inside an Arabic sentence
  const isolated = (centimes: number) => `\u2066${formatMoney(centimes)}\u2069`;
  const amounts = { withheld: isolated(a.withheldCentimes), net: isolated(a.netCentimes), gross: isolated(a.grossCentimes) };
  const reason = a.reason === 'works' || a.reason === 'service_public' ? a.reason : (`${a.reason}_${a.certificateValid ? 'valid' : 'none'}`);
  const sentence = direction === 'in' ? text('in', amounts)
    : a.presumed ? text('presumed', amounts)
      : text('out', { ...amounts, reason: text(`reason.${reason}`) });
  return (
    <div className="o-money__withholding" role="status">
      <p>{a.required || a.presumed || direction === 'in' ? sentence : text('advice', { text: sentence })}</p>
      {due && (
        <button type="button" className="o-btn" disabled={disabled} onClick={() => onApply(due.net, due.proof)}>
          {text('apply')}
        </button>
      )}
    </div>
  );
}
