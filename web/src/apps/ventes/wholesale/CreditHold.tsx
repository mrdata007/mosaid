// 0186 — the manual credit hold. While a customer is on hold the server refuses confirming an order and posting a
// delivery note (409 credit_hold, said by errors.creditHold); quotes, invoicing what was delivered and payments stay
// allowed. Read: customers.credit_hold (sales.view: the office forms); rep.credit_holds (sales.own: the rep's own
// held customers, read-only, one call for Mes clients and Ma commande; no set / lift on rep screens). Write:
// customers.set_credit_hold (credit.manage, reason 1..500, fresh PIN asked by the API client on pin_required).
// Replay rule as comptabilite/money.tsx: the dialog makes its clientEventId when it opens and sends the same id
// again after a network failure or a cancelled PIN; only a refusal certain to have written nothing renews it.
// Odoo look: the red strip is Odoo's `.alert.alert-danger` above the sheet.
import { customersCreditHold, customersExposure, customersSetCreditHold, repCreditHolds, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../../api/errors';
import { useApiClient, useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import { CURRENCY_LABEL, formatMoney } from '../../../i18n/format';
import { Shape } from '../../../mosaid/Shape';
import { useLabel, usePermissions } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { SelfApproveNotice } from '../../../views/form/SelfApproveNotice';
import { useToast } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import './credit.css';

export type CreditHold = OpOutput<typeof customersCreditHold>;

const k = (s: string) => `ventes:credit.hold.${s}` as LabelKey;
const tr = i18n.t as unknown as (key: string, options: Record<string, unknown>) => string;
const t = (key: string, values: Record<string, string> = {}) => tr(`credit.hold.${key}`, { ns: 'ventes', ...values });

/** The code that may read the hold (the server's guard); without it no request is sent (reps never ask). */
export const HOLD_READER = 'sales.view';
export const REASON_MAX = 500;

/** "2026-11-20T09:30" (the server's Casablanca text) -> "20/11/2026 09:30"; re-ordered only, never converted. */
export function sinceText(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : v;
}

/** The strip's lines: "Client bloqué pour crédit : <reason>" and "Depuis le … · par …". Empty = not on hold. */
export function holdLines(h: CreditHold | undefined): string[] {
  if (!h || !h.onHold) return [];
  const out = [t('strip', { reason: h.reason ?? '' })];
  if (h.since) out.push(h.byName ? t('since', { since: sinceText(h.since), name: h.byName }) : t('sinceOnly', { since: sinceText(h.since) }));
  return out;
}

/** The reason as sent: trimmed; null when empty or too long (the dialog's Bloquer stays off). */
export function reasonInput(text: string): string | null {
  const r = text.trim();
  return r.length === 0 || r.length > REASON_MAX ? null : r;
}

type Refusal = 'pin' | 'network' | 'forbidden' | 'not_found' | 'invalid_event' | 'generic';

export function holdRefusal(e: unknown): Refusal {
  if (!(e instanceof ApiFailure)) return 'generic';
  if (e.code === 'pin_required') return 'pin';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  if (e.code === 'not_found') return 'not_found';
  if (e.code === 'invalid_event') return 'invalid_event';
  return 'generic';
}

/** Refusals certain to have written nothing: the next attempt gets a new clientEventId. */
export const renewsEvent = (r: Refusal): boolean => r === 'forbidden' || r === 'not_found';

/** customers.credit_hold for a customer, only for a person who may read it (otherwise never asked). */
export function useCreditHold(customerId: string | null | undefined) {
  const granted = usePermissions();
  const may = granted.has(HOLD_READER);
  return useOp(customersCreditHold, { customerId: customerId ?? '00000000-0000-4000-8000-000000000000' }, { enabled: may && !!customerId });
}

/** The red "Bloqué (crédit)" pill, with the square "blocked" shape (colour + shape). */
function HoldBadge() {
  const label = useLabel();
  return (
    <span className="o-credit-hold__badge">
      <Shape s="danger" />
      {label(k('badge'))}
    </span>
  );
}

/** The red strip (quote, order, delivery note). Loading / refused: nothing (the server still refuses). */
export function HoldStrip({ hold, lead, children }: { hold: CreditHold | undefined; lead?: ReactNode; children?: ReactNode }) {
  const lines = holdLines(hold);
  if (lines.length === 0) return null;
  return (
    <div className="o-credit-hold" role="alert" data-testid="credit-hold">
      {lead ?? <Shape s="danger" className="o-credit-hold__shape" />}
      <div className="o-credit-hold__text">
        {lines.map((l, i) => (
          <div key={l} className={i === 0 ? 'o-credit-hold__reason' : 'o-credit-hold__since'}>
            {l}
          </div>
        ))}
      </div>
      {children}
    </div>
  );
}

/** FormDef.notice of the delivery note: the strip while the note is a draft (posting it is what is refused). */
export function DeliveryHoldNotice({ rec }: { rec: { customerId: string; status: string } }) {
  const q = useCreditHold(rec.status === 'draft' ? rec.customerId : null);
  return <HoldStrip hold={q.data} />;
}

/**
 * The dialog: a required reason (both ways), then the PIN (asked by the API client), then set_credit_hold.
 * `onHold` = the state asked for (true = Bloquer, false = Débloquer).
 */
export function CreditHoldDialog({ customerId, onHold, onClose }: { customerId: string; onHold: boolean; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const event = useRef(crypto.randomUUID());
  const sending = useRef(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const value = reasonInput(reason);
  const missing = touched && value === null;

  async function submit() {
    setTouched(true);
    if (value === null || sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await client.callOp(customersSetCreditHold, { clientEventId: event.current, customerId, onHold, reason: value });
      await queryClient.invalidateQueries();
      toast.success(label(k(onHold ? 'held' : 'lifted')));
      onClose();
    } catch (e) {
      const r = holdRefusal(e);
      if (renewsEvent(r)) event.current = crypto.randomUUID();
      setRefusal(r);
      if (r === 'invalid_event' || r === 'generic') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const retry = refusal === 'network';
  return (
    <Dialog
      title={label(k(onHold ? 'holdTitle' : 'liftTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(k(retry ? 'retry' : onHold ? 'confirmHold' : 'confirmLift')), primary: true, disabled: busy || refusal === 'invalid_event', onClick: () => void submit() },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-credit-hold-form">
        {onHold && <p className="o-dialog__text">{label(k('help'))}</p>}
        <label className="o-field__label" htmlFor={`${id}-reason`}>
          {label(k('reason'))}
        </label>
        <textarea
          id={`${id}-reason`}
          className="o-field__input"
          required
          maxLength={REASON_MAX}
          placeholder={label(k(onHold ? 'holdPlaceholder' : 'liftPlaceholder'))}
          value={reason}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? `${id}-err` : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
        {missing && (
          <p id={`${id}-err`} className="o-field__error">
            {label(k('required'))}
          </p>
        )}
        <p className="o-wholesale-muted">{label(k('pinNote'))}</p>
        {refusal && (
          <p className="o-field__error" role="alert">
            {t(`errors.${refusal}`)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Customer form notice: the red "Bloqué (crédit)" strip with the reason, since when and who; "Débloquer" for
 * credit.manage. Not on hold: nothing (Bloquer le client is in the gear menu).
 */
function CustomerBalanceBadge({ customerId }: { customerId: string }) {
  const { t, i18n: i18nInstance } = useTranslation('ventes');
  const canView = usePermissions().has('payments.view');
  const q = useOp(customersExposure, { customerId }, { enabled: canView });
  if (!canView || !q.data) return null;
  const due = q.data.receivableCentimes;
  const isAr = i18nInstance.language.startsWith('ar');
  const formatted = formatMoney(due, isAr ? 'د.م.' : CURRENCY_LABEL);
  const amount = isAr ? `\u2066${formatted}\u2069` : formatted;
  return (
    <p className="o-form-banner" role="status" data-tone={due > 0 ? 'warning' : 'success'} data-testid="customer-balance-banner">
      {t(due > 0 ? 'clientForm.balanceDue' : 'clientForm.balanceZero', { amount })}
    </p>
  );
}

export function CustomerHoldNotice({ rec }: { rec: { id: string; checkStatus?: string } }) {
  const label = useLabel();
  const canManage = usePermissions().has('credit.manage');
  const q = useCreditHold(rec.id);
  const [lifting, setLifting] = useState(false);
  const balance = <CustomerBalanceBadge customerId={rec.id} />;
  const selfApprove = rec.checkStatus === 'waiting'
    ? <SelfApproveNotice subjectType="customer" subjectId={rec.id} checkStatus={rec.checkStatus} />
    : null;
  if (!q.data?.onHold) return <>{selfApprove}{balance}</>;
  return (
    <>
      {selfApprove}
      {balance}
      <HoldStrip hold={q.data} lead={<HoldBadge />}>
        {canManage && (
          <button type="button" className="o-btn o-btn--secondary o-credit-hold__lift" onClick={() => setLifting(true)}>
            {label(k('lift'))}
          </button>
        )}
      </HoldStrip>
      {lifting && <CreditHoldDialog customerId={rec.id} onHold={false} onClose={() => setLifting(false)} />}
    </>
  );
}

/** The gear item's words: "Débloquer le client" while on hold, else "Bloquer le client" (lead 2026-11-20). */
export function CustomerHoldLabel({ rec }: { rec: { id: string } }) {
  const label = useLabel();
  const q = useCreditHold(rec.id);
  return <>{label(q.data?.onHold ? k('liftTitle') : k('hold'))}</>;
}

/** Gear "Bloquer le client" (credit.manage): Bloquer, or Débloquer when the customer is already on hold. */
export function CustomerHoldAction({ rec, onClose }: { rec: { id: string }; onClose: () => void }) {
  const q = useCreditHold(rec.id);
  if (q.isPending && q.fetchStatus !== 'idle') return null;
  return <CreditHoldDialog customerId={rec.id} onHold={!(q.data?.onHold ?? false)} onClose={onClose} />;
}

// ---- rep screens (M-V-40): read-only -------------------------------------------------------------

export type RepHold = OpOutput<typeof repCreditHolds>[number];

/** rep.credit_holds once for the rep's screens (the cards and the draft share the cached answer). */
export function useRepHolds() {
  const may = usePermissions().has('sales.own');
  return useOp(repCreditHolds, {}, { enabled: may });
}

/** The rep's held customer, or null (not listed = not held, or not his). */
export const repHoldOf = (holds: readonly RepHold[] | undefined, customerId: string): RepHold | null => holds?.find((h) => h.customerId === customerId) ?? null;

/** "Client bloqué pour crédit : <reason> — la commande ne pourra pas être confirmée ni livrée". */
export const repStripText = (h: RepHold): string => (h.reason ? t('repStrip', { reason: h.reason }) : t('repStripNoReason'));

/** The red "Bloqué (crédit)" badge and the reason on a rep's customer card. */
export function RepHoldBadge({ hold }: { hold: RepHold | null }) {
  if (!hold) return null;
  return (
    <span className="o-credit-hold-card" data-testid="rep-credit-hold">
      <HoldBadge />
      {hold.reason && <span className="o-credit-hold-card__reason">{hold.reason}</span>}
    </span>
  );
}

/** The red strip above the rep's draft: he can still draft and send it to the office. */
export function RepHoldStrip({ hold }: { hold: RepHold | null }) {
  if (!hold) return null;
  return (
    <div className="o-credit-hold" role="alert" data-testid="credit-hold">
      <Shape s="danger" className="o-credit-hold__shape" />
      <div className="o-credit-hold__text">
        <div className="o-credit-hold__reason">{repStripText(hold)}</div>
      </div>
    </div>
  );
}
