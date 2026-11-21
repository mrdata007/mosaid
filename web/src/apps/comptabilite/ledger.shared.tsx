// The ledger screens' shared parts (plan Ledger D9 / Task 15): who may act (the OWNER for pause / resume / unlock /
// reopen / activate: the database refuses anyone else, the screen just does not offer it), one write guard with the
// refusals said in plain French (ledger_mismatch with WHICH checks differ, period_locked on an old date, the
// activation that must be done from the server), the date helpers and the CSV export. Writes are step-up ops: the
// API client asks the PIN (pin_required) and sends again. Amounts are centimes shown as DH; nothing is summed here
// except the typed lines of a manual entry (debit = credit before save).
import { meCompany } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { useLabel } from '../../shell/context';
import { useToast } from '../../views/states/states';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { Dialog } from '../../views/dialog/Dialog';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { MoneyEvent } from './money';

export const lk = (s: string) => `compta:ledger.${s}` as LabelKey;

/** The caller holds the owner role (me.company.isOwner). Unknown while loading = not owner (nothing offered). */
export function useIsOwner(): boolean {
  const q = useOp(meCompany, {});
  return q.data?.isOwner === true;
}

// ---- refusals ---------------------------------------------------------------------------------------

/** Codes that certainly wrote nothing (the database raised before any write): the next attempt gets a new event id. */
const NOTHING_WRITTEN = new Set([
  'period_locked',
  'year_closed',
  'ledger_mismatch',
  'ledger_not_live',
  'ledger_cli_required',
  'unbalanced_entry',
  'account_not_postable',
  'account_in_use',
  'control_account',
  'rule_missing',
  'basis_conflict',
  'invalid_date',
  'invalid_amount',
  'invalid_transition',
  'not_found',
  'invalid_input',
  'forbidden_role',
  'document_linked',
]);

export interface LedgerRefusal {
  code: string;
  /** The checks that differ (ledger_mismatch only), one text per check. */
  detail: string[];
  /** The same request may be sent again as it is (lost answer, cancelled PIN): the button says "Réessayer". */
  retryable: boolean;
}

const CHECK_CODE = /^[a-z][a-z_0-9]*$/;
const known = (code: string) => i18n.exists(`ledger.checkCodes.${code}`, { ns: 'compta' });
const checkName = (code: string) => (known(code) ? i18n.t(`ledger.checkCodes.${code}` as 'app', { ns: 'compta' }) : code);
/** Integers in the database's raw text are centimes: shown as DH (integers only, no float). */
const money = (n: string) => formatMoney(Number(n));

/**
 * The API's ledger_mismatch detail in the words of the screen: check codes become their French name, centimes become DH.
 * Accepts "; " and ", " separators ("receivables, payables" from the activation) and the "code (attendu N, comptabilité M)"
 * form; text it does not know stays as the database wrote it (rendered as text by React).
 */
export function formatMismatchDetail(detail: string): string[] {
  const out: string[] = [];
  for (const raw of detail.split(/;\s*/).map((x) => x.trim()).filter(Boolean)) {
    const pair = /^([a-z][a-z_0-9]*) \(attendu (-?\d+), comptabilit\S* (-?\d+)\)$/.exec(raw);
    if (pair && known(pair[1]!)) {
      out.push(i18n.t('ledger.mismatch.pair', { ns: 'compta', check: checkName(pair[1]!), expected: money(pair[2]!), actual: money(pair[3]!) }));
      continue;
    }
    const codes = raw.split(/,\s*/);
    if (codes.every((c) => CHECK_CODE.test(c) && known(c))) {
      out.push(...codes.map(checkName));
      continue;
    }
    out.push(raw.replace(/\b(solde|total|attendu) (-?\d+)\b/g, (_m, w: string, n: string) => `${w} ${money(n)}`));
  }
  return out;
}

export function refusalFrom(e: unknown): LedgerRefusal {
  if (!(e instanceof ApiFailure)) return { code: 'other', detail: [], retryable: false };
  const detail = e.code === 'ledger_mismatch' && e.detail ? formatMismatchDetail(e.detail) : [];
  if (e.code === 'network' || e.status >= 500) return { code: 'network', detail, retryable: true };
  if (e.code === 'pin_required') return { code: 'pin', detail, retryable: true };
  if (e.status === 403) return { code: 'forbidden', detail, retryable: false };
  return { code: e.code, detail, retryable: false };
}

/** The sentence of a refusal code: the ledger catalogue first (compta:ledgerErrors), then this screen's words. */
export function refusalText(code: string): string {
  if (i18n.exists(`ledgerErrors.${code}`, { ns: 'compta' })) return i18n.t(`ledgerErrors.${code}` as 'app', { ns: 'compta' });
  if (i18n.exists(`ledger.refusal.${code}`, { ns: 'compta' })) return i18n.t(`ledger.refusal.${code}` as 'app', { ns: 'compta' });
  return i18n.t('ledger.refusal.other', { ns: 'compta' });
}

export function RefusalBox({ refusal }: { refusal: LedgerRefusal | null }) {
  const label = useLabel();
  if (!refusal) return null;
  return (
    <div className="o-money__refusal o-lg-refusal" role="alert" data-code={refusal.code}>
      <p>{refusalText(refusal.code)}</p>
      {refusal.detail.length > 0 && (
        <>
          <p className="o-lg-refusal__title">{label(lk('mismatchWhich'))}</p>
          <ul className="o-lg-refusal__list">
            {refusal.detail.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

// ---- one write ----------------------------------------------------------------------------------------

/**
 * One ledger write per dialog / button: the event id is made once and kept after a lost answer or a cancelled PIN (the
 * same id is the same write), renewed after a refusal that wrote nothing. Busy from the first click (one request).
 * period_locked, year_closed and ledger_cli_required are said once: nothing retries them by itself.
 */
export function useLedgerWrite(shared?: MoneyEvent) {
  const [event] = useState(() => shared ?? new MoneyEvent());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<LedgerRefusal | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  async function run<T>(write: (clientEventId: string) => Promise<T>, onDone?: (r: T) => void, doneKey: LabelKey = lk('done')): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const r = await write(event.current);
      await queryClient.invalidateQueries();
      toast.success(label(doneKey));
      onDone?.(r);
      return true;
    } catch (e) {
      const r = refusalFrom(e);
      // 'not_found' is in the money rule's "nothing written" list: it only asks the event for a new id
      if (NOTHING_WRITTEN.has(r.code) || r.code === 'forbidden') event.afterFailure('not_found');
      setRefusal(r);
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  // invalid_event: this id already carries another content (it may have been written): never send it again from this dialog
  const blocked = refusal?.code === 'invalid_event' || refusal?.code === 'already_decided';
  return { busy, locked: busy || blocked, refusal, run, retryable: refusal?.retryable === true, clear: () => setRefusal(null) };
}

// ---- dates ---------------------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

/** First day of the fiscal year that contains `today` (the company's fiscal start month, 1..12). */
export function fiscalYearStart(today: string, startMonth: number): string {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  return `${m >= startMonth ? y : y - 1}-${pad(startMonth)}-01`;
}

/** The first day of the month of an ISO date. */
export const monthStart = (iso: string): string => `${iso.slice(0, 7)}-01`;
export const isFirstOfMonth = (iso: string | null): iso is string => iso !== null && /^\d{4}-\d{2}-01$/.test(iso);

// ---- CSV -------------------------------------------------------------------------------------------------

/** An amount as a plain decimal for a spreadsheet, with a decimal comma like the database's CSV: 123450 -> "1234,50", -5 -> "-0,05". */
export function plainAmount(centimes: number): string {
  const sign = centimes < 0 ? '-' : '';
  const abs = Math.abs(centimes);
  return `${sign}${Math.trunc(abs / 100)},${pad(abs % 100)}`;
}

/** A money cell of a CSV row (centimes): written as a number, never as text. */
export interface AmountCell {
  amountCentimes: number;
}
export const amt = (amountCentimes: number): AmountCell => ({ amountCentimes });
export type CsvValue = string | number | AmountCell;

/** One CSV cell: text starting with = + - @ gets a quote in front (a spreadsheet would run it as a formula); amounts and numbers never; ';' " and newlines quoted. */
export function csvCell(value: CsvValue, kind: 'text' | 'number' = 'text'): string {
  if (typeof value === 'object') return plainAmount(value.amountCentimes);
  let s = String(value);
  if (kind === 'text' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(header: string[], rows: CsvValue[][]): string {
  const line = (cells: CsvValue[], head = false) => cells.map((c) => csvCell(c, head || typeof c === 'string' ? 'text' : 'number')).join(';');
  return [line(header, true), ...rows.map((r) => line(r))].join('\r\n');
}

/** Saves CSV text as a file (UTF-8 with a BOM, so a spreadsheet reads the accents). */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv.startsWith('﻿') ? csv : `﻿${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function exportCsv(filename: string, header: string[], rows: CsvValue[][]): void {
  downloadCsv(filename, toCsv(header, rows));
}

/** A labelled field row of a dialog or bar. */
export function Field({ id, labelKey, children }: { id: string; labelKey: LabelKey; children: ReactNode }) {
  const label = useLabel();
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {label(labelKey)}
      </label>
      <div className="o-field__value">{children}</div>
    </div>
  );
}

/** The page frame every ledger screen shares: breadcrumbs (and the buttons, if any) in the control panel, then the content. */
export function LedgerPage({ buttons, children, note }: { buttons?: ReactNode; children: ReactNode; note?: LabelKey }) {
  const a = useAction();
  const label = useLabel();
  return (
    <div className="o-pf-view o-lg">
      <ControlPanel
        start={
          <>
            {buttons && <div className="o-lg-buttons">{buttons}</div>}
            <Breadcrumbs crumbs={a.crumbs} />
          </>
        }
      />
      <div className="o-content o-pf-content">
        {note && (
          <p className="o-pf-legal" role="note">
            {label(note)}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}

/** loading / error with retry / empty / the body, for one query (the previous figures stay while another period loads). */
export function QueryBody({ q, empty, children }: { q: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown; data: unknown; isFetching: boolean }; empty?: string; children: ReactNode }) {
  if (q.isPending) return <Loading rows={5} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (empty !== undefined && Array.isArray(q.data) && q.data.length === 0) return <Empty help={empty} />;
  return (
    <div className="o-rp-body" aria-busy={q.isFetching || undefined}>
      {children}
    </div>
  );
}

// ---- one confirm dialog for every period / pause / resume write --------------------------------------------

interface ConfirmProps {
  title: string;
  body: ReactNode;
  confirm: string;
  /** Asks for a reason (unlock, reopen): sent with the write. */
  reason?: boolean;
  call: (clientEventId: string, reason: string) => Promise<unknown>;
  onClose: () => void;
  children?: ReactNode;
}
export function ConfirmDialog({ title, body, confirm, reason, call, onClose, children }: ConfirmProps) {
  const label = useLabel();
  const w = useLedgerWrite();
  const ids = useId();
  const [text, setText] = useState('');
  const missing = reason && !text.trim();
  return (
    <Dialog
      title={title}
      onClose={w.busy ? () => undefined : onClose}
      centered
      buttons={[
        { label: w.retryable ? label(lk('retry')) : confirm, primary: true, disabled: w.locked || !!missing, onClick: () => void w.run((id) => call(id, text.trim()), onClose) },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        <div className="o-dialog__text">{body}</div>
        {children}
        {reason && (
          <Field id={`${ids}-r`} labelKey={lk('reason')}>
            <input id={`${ids}-r`} className="o-field__input" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}


/** "20", "5,5", "7 %" -> basis points (0..10000, 2 decimals at most); null when not a rate. */
export function parsePercentBp(text: string): number | null {
  const s = text.replace(/[\s  ]/g, '').replace(/%$/, '');
  const m = /^(\d{1,3})(?:[,.](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp <= 10000 ? bp : null;
}
export const percentText = (bp: number) => (bp / 100).toString().replace('.', ',');

/** Text made of parts (words, numbers, separators) for a JSX child: a call, not a literal (the lint bans literal text in JSX). */
export const cat = (...parts: (string | number)[]): string => parts.join('');
