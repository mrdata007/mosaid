// Boîte de réception: the rules of the screens, without React (tested in __tests__/inbox.test.tsx).
//  - the side panel filters (Tous / Non lus / one per class / À vérifier) and their inbox.list input;
//  - who sees what: a sender with inbox.submit only lists "Mes envois" (mine = true) and gets no read field;
//  - the buttons of an item by right and state (the database's rules of 0115, so a button never meets a sure refusal);
//  - the status bar step, the reason sentence, the page checks before any byte leaves (type, 5 MB, 10 pages);
//  - the refusal codes said in plain French (errors.*), 'not_ready' included.
// Times: receivedAtLocal is Casablanca text from the server; it is only re-ordered (dd/mm/yyyy hh:mm), never converted.
import { FILE_MAX_BYTES, INBOX_MAX_PAGES, INBOX_REASONS, type InboxBinRow, type InboxItem, type InboxRow, type z } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { grants } from '../permissions';

export type Row = z.infer<typeof InboxRow>;
export type Item = z.infer<typeof InboxItem>;
export type BinRow = z.infer<typeof InboxBinRow>;
export type InboxClass = NonNullable<Row['class']>;
export type InboxStatus = Row['status'];

/** The side panel entries, in order (a class entry = its bucket of inbox.counts). */
export const PANEL = ['all', 'external', 'unread', 'supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other', 'needs_check'] as const;
export type PanelFilter = (typeof PANEL)[number];

export function parsePanel(v: string | null): PanelFilter {
  return (PANEL as readonly string[]).includes(v ?? '') ? (v as PanelFilter) : 'all';
}

/** Lines per page of the list. */
export const PAGE_SIZE = 80;

/** A person with inbox.submit but not inbox.view sees only what they sent. */
export function senderOnly(granted: ReadonlySet<string>): boolean {
  return !granted.has('inbox.view');
}

/** inbox.list input of a panel entry. */
export function listInput(f: PanelFilter, mine: boolean, page = 1) {
  const base = { mine, offset: (Math.max(1, page) - 1) * PAGE_SIZE, limit: PAGE_SIZE };
  if (f === 'all') return { ...base, status: null, class: null };
  if (f === 'external') return { ...base, status: null, class: null, external: true };
  if (f === 'needs_check') return { ...base, status: 'needs_check' as const, class: null };
  return { ...base, status: null, class: f };
}

/** Counter of a panel entry from inbox.counts; "Tous" has none (as Odoo's search panel). */
export function countOf(counts: readonly { bucket: string; n: number }[] | undefined, f: PanelFilter): number | null {
  if (f === 'all' || !counts) return null;
  return counts.find((c) => c.bucket === f)?.n ?? 0;
}

/** "2026-11-18T09:30" -> "18/11/2026 09:30": the server's Casablanca text, re-ordered only. */
export function localText(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : v;
}

/** "2026-11-18" -> "18/11/2026" (a printed date: no time zone involved). */
export function dayText(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
}

/** The partner of a row as shown: the matched supplier, else the name as printed. */
export function partnerText(r: Pick<Row, 'partnerName' | 'readPartnerName'>): string | null {
  return r.partnerName ?? r.readPartnerName ?? null;
}

// ---- status bar ---------------------------------------------------------------------------------

export const STEPS = ['received', 'read', 'check', 'draft', 'done'] as const;
export type Step = (typeof STEPS)[number];

/** The step of a status on the bar Reçu › Lu › À vérifier › Brouillon › Terminé; null = off the path (rejected). */
export function stepOf(s: InboxStatus): Step | null {
  switch (s) {
    case 'received':
    case 'reading':
    case 'failed':
    case 'not_read':
      return 'received';
    case 'proposed':
      return 'read';
    case 'needs_check':
      return 'check';
    case 'drafted':
      return 'draft';
    case 'done':
      return 'done';
    default:
      return null;
  }
}

export type Tone = 'info' | 'warning' | 'danger' | 'success' | 'primary';
export function statusTone(s: InboxStatus): Tone {
  if (s === 'done') return 'success';
  if (s === 'needs_check' || s === 'not_read') return 'warning';
  if (s === 'rejected' || s === 'failed') return 'danger';
  if (s === 'drafted') return 'primary';
  return 'info';
}

/** The picture shape of a status (Mosaid layer: never colour alone). */
export function statusShape(s: InboxStatus): 'ok' | 'warn' | 'danger' | 'info' | 'draft' {
  const t = statusTone(s);
  return t === 'success' ? 'ok' : t === 'warning' ? 'warn' : t === 'danger' ? 'danger' : t === 'primary' ? 'draft' : 'info';
}

/** A known reason code (inbox:reason.<code>), else 'unknown' (the code is shown as is). */
export function reasonKey(code: string): (typeof INBOX_REASONS)[number] | 'capture_review' | 'unknown' {
  if (code === 'capture_review') return 'capture_review';
  return (INBOX_REASONS as readonly string[]).includes(code) ? (code as (typeof INBOX_REASONS)[number]) : 'unknown';
}

// ---- actions by right and state (0115: app.inbox_reclassify / create_draft / retry / reject) ----

export interface ItemActions {
  createDraft: boolean;
  /** Open the draft the item became (purchases.view: the bill / receipt screens). */
  openLinked: 'bill' | 'receipt' | null;
  reclassify: boolean;
  retry: boolean;
  reject: boolean;
}

export const NO_ACTIONS: ItemActions = { createDraft: false, openLinked: null, reclassify: false, retry: false, reject: false };

export function itemActions(item: Pick<Row, 'full' | 'status' | 'class' | 'linkedId' | 'linkedType' | 'duplicateOf'>, granted: ReadonlySet<string>): ItemActions {
  const openLinked = item.linkedId && grants(granted, ['purchases.view']) ? (item.linkedType === 'receipt' ? 'receipt' : 'bill') : null;
  // the writes lock the item "full" (a sender's own view gets not_found)
  if (!item.full || !grants(granted, ['inbox.process'])) return { ...NO_ACTIONS, openLinked };
  const s = item.status;
  const linked = item.linkedId !== null;
  const draftable = item.class === 'supplier_invoice' || item.class === 'delivery_slip';
  return {
    createDraft: draftable && !linked && (s === 'proposed' || s === 'needs_check') && grants(granted, ['purchases.draft']),
    openLinked,
    reclassify: !linked && (s === 'proposed' || s === 'needs_check' || s === 'failed' || s === 'not_read'),
    retry: !linked && item.duplicateOf === null && (s === 'failed' || s === 'not_read' || s === 'needs_check' || s === 'proposed'),
    reject: !linked && !(['rejected', 'drafted', 'done', 'reading'] as InboxStatus[]).includes(s),
  };
}

// ---- the bin (0116: inbox.bin / inbox.restore / inbox.bin_list) ----

/** The statuses a sender may bin on his own item. */
const SENDER_BIN: readonly InboxStatus[] = ['received', 'proposed', 'needs_check', 'failed', 'not_read'];
/** The statuses inbox.process may bin: the open ones and rejected (never reading, drafted, done). */
const PROCESS_BIN: readonly InboxStatus[] = [...SENDER_BIN, 'rejected'];

/**
 * "Supprimer" shows only when the server cannot refuse for the state or the right (0116 app._inbox_may_bin):
 * inbox.process on a full item (open or rejected), or the sender (`mine`) on his own open item.
 */
export function canBin(item: Pick<Row, 'full' | 'mine' | 'status' | 'linkedId'>, granted: ReadonlySet<string>): boolean {
  if (item.linkedId !== null) return false;
  if (item.full && grants(granted, ['inbox.process']) && PROCESS_BIN.includes(item.status)) return true;
  return item.mine && granted.has('inbox.submit') && SENDER_BIN.includes(item.status);
}

/** The Corbeille entry and list: for inbox.submit or inbox.process holders. */
export function binAllowed(granted: ReadonlySet<string>): boolean {
  return granted.has('inbox.submit') || granted.has('inbox.process');
}

/** W5-5c: company-side upload links / QR management tab (inbox.manage). */
export function linksAllowed(granted: ReadonlySet<string>): boolean {
  return granted.has('inbox.manage');
}

/** W5-5a: Accepter / Refuser buttons for unaccepted external items (inbox.process, not HR-routed). */
export function canAcceptExternal(item: Pick<Row, 'full' | 'external' | 'acceptedAtLocal' | 'status' | 'hrGate'>, granted: ReadonlySet<string>): boolean {
  return item.full && item.external && item.acceptedAtLocal === null && item.hrGate !== 'hr'
    && !(['drafted', 'done', 'rejected', 'reading'] as InboxStatus[]).includes(item.status)
    && grants(granted, ['inbox.process']);
}

/** W5-5b: "Ce n'est pas un document RH" button for 'unknown' / 'pending' items (inbox.process). */
export function canConfirmNotHr(item: Pick<Row, 'full' | 'hrGate' | 'status'>, granted: ReadonlySet<string>): boolean {
  return item.full && (item.hrGate === 'unknown' || item.hrGate === 'pending')
    && !(['drafted', 'done', 'rejected', 'reading'] as InboxStatus[]).includes(item.status)
    && grants(granted, ['inbox.process']);
}

/** W5-5b: "Renvoyer vers la boîte" button for false-positive HR items (inbox.process + employees.edit). */
export function canReleaseFromRh(item: Pick<Row, 'full' | 'hrGate' | 'status'>, granted: ReadonlySet<string>): boolean {
  return item.full && item.hrGate === 'hr'
    && !(['drafted', 'done', 'rejected', 'reading'] as InboxStatus[]).includes(item.status)
    && grants(granted, ['inbox.process', 'employees.edit']);
}

/** "2026-12-18T10:45" -> "18/12/2026": the purge day, date only, from the server's text. */
export function purgeDay(v: string): string {
  return dayText(v.slice(0, 10));
}

/** Where "Ouvrir la facture" / "Ouvrir la réception" leads (the screens Comptabilité / Achats already have). */
export function linkedPath(kind: 'bill' | 'receipt', id: string): string {
  return kind === 'bill' ? `/a/comptabilite/factures-fournisseurs/${encodeURIComponent(id)}` : `/a/achats/receptions/${encodeURIComponent(id)}`;
}

// ---- pages chosen for an upload -----------------------------------------------------------------

export const UPLOAD_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const UPLOAD_ACCEPT = UPLOAD_MIMES.join(',');

/** What is wrong with one chosen file before sending (the server checks the bytes again). */
export function fileProblem(f: { type: string; size: number }): 'too_large' | 'invalid_file' | null {
  if (!(UPLOAD_MIMES as readonly string[]).includes(f.type)) return 'invalid_file';
  if (f.size > FILE_MAX_BYTES || f.size < 1) return f.size < 1 ? 'invalid_file' : 'too_large';
  return null;
}

export function tooManyPages(n: number): boolean {
  return n > INBOX_MAX_PAGES;
}

// ---- refusals -----------------------------------------------------------------------------------

export const INBOX_CODES = [
  'network',
  'forbidden',
  'not_found',
  'not_ready',
  'already_decided',
  'too_large',
  'invalid_file',
  'quota_exceeded',
  'invalid_event',
  'invalid_input',
  'read_only',
  'unsupported',
  'hr_gate_blocked',
  'other',
] as const;
export type InboxCode = (typeof INBOX_CODES)[number];

/** Thrown when the transport cannot send raw bytes (no byte left the page). */
export const UNSUPPORTED = 'inbox_upload_unsupported';

export function inboxCode(e: unknown): InboxCode {
  if (!(e instanceof ApiFailure)) return e instanceof Error && e.message === UNSUPPORTED ? 'unsupported' : 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'account_read_only' || e.code === 'account_blocked') return 'read_only';
  if (e.status === 413 || e.code === 'too_large') return 'too_large';
  if (e.status === 403) return 'forbidden';
  if (e.status === 404 || e.code === 'not_found') return 'not_found';
  return (INBOX_CODES as readonly string[]).includes(e.code) ? (e.code as InboxCode) : 'other';
}

/**
 * Refusals certain to have written nothing (the money rule of comptabilite/money.tsx): only these renew the
 * upload's clientEventId. Network, bad answers, unknown codes and invalid_event keep it, so "Réessayer" sends
 * the same id and the server answers the first item instead of making a second one.
 */
export const NOTHING_WRITTEN: readonly InboxCode[] = ['forbidden', 'not_found', 'invalid_input', 'too_large', 'invalid_file', 'quota_exceeded', 'read_only', 'unsupported'];
