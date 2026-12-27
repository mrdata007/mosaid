// Pure pieces of the Chantiers screens (CW1): progress in basis points, the request lines as site_requests.draft
// takes them, the office's choices for a request, the site store rows. No amount is computed here: progress and
// stock levels are the server's (chantiers.progress, stock.on_hand), only formatted.
import { DEFAULT_SITE_LOTS } from '@erp/contract';
import { i18n } from '../../i18n';
import { formatNumber, isolated } from '../../i18n/format';
import type { LabelKey } from '../registry';
import { normalizeNumberText, parseQty } from '../../views/form/parse';

export type SiteRequestStatus = 'demande' | 'commande' | 'transfere' | 'refuse';
export type SiteMode = 'suivi' | 'direct';
export type MemberRole = 'chef' | 'conducteur' | 'magasinier' | 'lecture';

export const ck = (s: string) => `chantiers:${s}` as LabelKey;
export const statusKey = (s: SiteRequestStatus) => ck(`requestStatus.${s}`);
export const modeKey = (m: SiteMode) => ck(`siteMode.${m}`);
export const roleKey = (r: MemberRole) => ck(`roles.${r}`);
export const MEMBER_ROLES: readonly MemberRole[] = ['chef', 'conducteur', 'magasinier', 'lecture'];

// Display only (issue #351): the nine lots offered at creation (contract DEFAULT_SITE_LOTS) read in the interface
// language. project_lots has no code or flag, so a lot is recognised by its exact seeded French name; the stored name is
// never changed, and any other name (typed or edited by the company) is shown as it is. Same order as DEFAULT_SITE_LOTS.
const DEFAULT_LOT_KEYS = ['terrassement', 'grosOeuvre', 'etancheite', 'menuiserie', 'electricite', 'plomberie', 'revetements', 'peinture', 'vrd'] as const;
export function lotLabel(name: string): string {
  const i = DEFAULT_SITE_LOTS.indexOf(name as (typeof DEFAULT_SITE_LOTS)[number]);
  return i < 0 ? name : i18n.t(ck(`defaultLots.${DEFAULT_LOT_KEYS[i]!}`) as unknown as 'app.name');
}

export const REQUEST_TONE = { demande: 'warning', commande: 'info', transfere: 'success', refuse: 'danger' } as const;
export const REQUEST_SHAPE = { demande: 'draft', commande: 'info', transfere: 'ok', refuse: 'danger' } as const;

/** 4550 bp -> "45,5 %" (no-break space); null -> '' (no progress yet: nothing, never 0). */
export function formatBp(bp: number | null): string {
  if (bp === null) return '';
  return isolated(`${formatNumber(bp / 100, { maximumFractionDigits: 1 })}\u00a0%`);
}

/** Width of a progress bar, 0..100 (a server figure over 100 % is drawn full). */
export function barPercent(bp: number | null): number {
  if (bp === null || bp <= 0) return 0;
  return Math.min(100, bp / 100);
}

/** "45", "45,5", "45 %" -> 4550 bp; '' -> null; outside 0..100 or not a number -> NaN. */
export function parsePercent(text: string): number | null {
  const s = normalizeNumberText(text.replace('%', ''));
  if (s === '') return null;
  const n = parseQty(s);
  if (n === null || n < 0 || n > 100) return Number.NaN;
  return Math.round(n * 100);
}

/** One line of the site chief's request as typed on the phone. */
export interface RequestLineDraft {
  key: string;
  itemId: string | null;
  text: string;
  photoPath: string | null;
  qty: string;
  unitId: string | null;
}

export function newRequestLine(key: string = crypto.randomUUID()): RequestLineDraft {
  return { key, itemId: null, text: '', photoPath: null, qty: '1', unitId: null };
}

/** Lines the chief has started (anything typed or chosen); an untouched blank line is dropped, never sent. */
export function startedLines(lines: readonly RequestLineDraft[]): RequestLineDraft[] {
  return lines.filter((l) => l.itemId !== null || l.text.trim() !== '' || l.photoPath !== null);
}

/** Per started line: 'qty' when it is not a number above 0; `none` = nothing started at all. */
export function requestErrors(lines: readonly RequestLineDraft[]): { none: boolean; byLine: Record<string, 'qty'> } {
  const byLine: Record<string, 'qty'> = {};
  const started = startedLines(lines);
  for (const l of started) {
    const q = parseQty(l.qty);
    if (q === null || q <= 0) byLine[l.key] = 'qty';
  }
  return { none: started.length === 0, byLine };
}

/** site_requests.draft lines (the database checks again: item, text or photo; quantity > 0). */
export function requestLinesInput(lines: readonly RequestLineDraft[]) {
  return startedLines(lines).map((l) => ({ itemId: l.itemId, text: l.text.trim(), photoPath: l.photoPath, qty: parseQty(l.qty) ?? 0, unitId: l.unitId }));
}

/** The office's buttons on a request (M-CW-21): only a request still 'demande' takes one, each by its right. */
export function requestButtons(status: SiteRequestStatus, granted: ReadonlySet<string>): ('order' | 'transfer' | 'refuse')[] {
  if (status !== 'demande') return [];
  const out: ('order' | 'transfer' | 'refuse')[] = [];
  if (granted.has('purchases.manage')) out.push('order');
  if (granted.has('stock.post')) out.push('transfer');
  if (granted.has('sites.manage')) out.push('refuse');
  return out;
}

/** A request line as the office prices it for a purchase order (site_requests.to_purchase_order, PoLinePriced). */
export interface OrderLineDraft {
  key: string;
  label: string;
  itemId: string | null;
  unitId: string | null;
  qty: string;
  price: string;
  vatRateBp: number;
}

/**
 * A line as the office sends it from the depot (site_requests.to_transfer): item and quantity in the item's BASE
 * unit (the op takes qtyBase only, no unit). askedUnitId = the unit the site asked in (null = none given): the
 * quantity asked is copied only when that unit is the chosen item's base unit, else the office types it (B2).
 */
export interface TransferLineDraft {
  key: string;
  label: string;
  itemId: string | null;
  qty: string;
  /** What the site asked, as typed in the form ("20", in askedUnitId). */
  askedQty: string;
  askedUnitId: string | null;
  /** The request line named an item itself (a text-only line has no unit to trust, see transferQtyFor). */
  askedHadItem: boolean;
}

/**
 * The quantity a transfer line starts with (pure, B2): the quantity asked when it is already in the item's base unit
 * (or the site gave no unit), else '' so the office types it in the base unit shown beside it. Never converted here.
 */
export function transferQtyFor(asked: { qty: string; unitId: string | null }, baseUnitId: string | null, hadItem = true): string {
  // a text-only line ("20 palettes", no item, no unit) has no unit to trust: the office types the quantity (B2)
  if ((asked.unitId === null && hadItem) || (baseUnitId !== null && asked.unitId === baseUnitId)) return asked.qty;
  return '';
}

/** 'item' (no item chosen) or 'qty' per line, for both dialogs; lines left at quantity 0 are refused too. */
export function officeLineErrors(lines: readonly { key: string; itemId: string | null; qty: string; unitId?: string | null }[], needsUnit = false): Record<string, 'item' | 'qty' | 'unit'> {
  const e: Record<string, 'item' | 'qty' | 'unit'> = {};
  for (const l of lines) {
    const q = parseQty(l.qty);
    if (!l.itemId) e[l.key] = 'item';
    else if (needsUnit && !l.unitId) e[l.key] = 'unit';
    else if (q === null || q <= 0) e[l.key] = 'qty';
  }
  return e;
}

/** The site store's moves "received and used at once" (direct mode: source 'site_direct'); the store is the server's locationId filter. */
export function directRows<R extends { sourceType: string }>(rows: readonly R[]): R[] {
  return rows.filter((r) => r.sourceType === 'site_direct');
}

/** The one-button cancel of a direct receipt needs both rights (verdict C1 ruling 2): stock.correct and purchases.post. */
export function canCancelDirect(granted: ReadonlySet<string>): boolean {
  return granted.has('stock.correct') && granted.has('purchases.post');
}
