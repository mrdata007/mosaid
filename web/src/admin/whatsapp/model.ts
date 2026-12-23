// What the inbox shows, computed: names, previews, statuses, reasons, the merge of refreshed pages. No screen here.
import type { AdminWaListAnswer, AdminWaMessage, AdminWaThreadAnswer, z } from '@erp/contract';
import type { WaDates, WaT } from './i18n';

export type WaRow = z.output<typeof AdminWaListAnswer>['rows'][number];
export type WaThread = z.output<typeof AdminWaThreadAnswer>;
export type WaMessage = z.output<typeof AdminWaMessage>;

export const contactName = (c: { name: string | null; phone: string | null }, t: WaT): string => c.name ?? c.phone ?? t('contact');

// WhatsApp's *bold*: stars on the outside of words, on one line ("5*3*2" is not bold)
const BOLD_RE = /(^|[^\p{L}\p{N}*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\p{L}\p{N}*])/gu;

/** A text in pieces, the bold ones marked; the pieces hold every character but the stars. */
export function boldParts(s: string): { text: string; bold: boolean }[] {
  const out: { text: string; bold: boolean }[] = [];
  let at = 0;
  for (const m of s.matchAll(BOLD_RE)) {
    const start = m.index + (m[1] ?? '').length;
    if (start > at) out.push({ text: s.slice(at, start), bold: false });
    out.push({ text: m[2] ?? '', bold: true });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at), bold: false });
  return out;
}

const FILE_KINDS = new Set(['image', 'document', 'audio']);

/** One message as one line of plain text. */
export function lineOf(m: { kind: WaMessage['kind']; body: string | null }, t: WaT): string {
  const body = (m.body ?? '').replace(/\s+/g, ' ').trim();
  switch (m.kind) {
    case 'text':
    case 'button':
      return boldParts(body).map((p) => p.text).join('');
    case 'reaction':
      return body ? t('kind.reaction', { text: body }) : t('kind.reactionRemoved');
    case 'company_document':
      return t('kind.document');
    case 'other':
      return m.body === 'number_changed' ? t('kind.numberChanged') : t('kind.other');
    default:
      return body && m.kind !== 'location' && m.kind !== 'contacts' ? `${t(`kind.${m.kind}`)} · ${body}` : t(`kind.${m.kind}`);
  }
}

/** The line under a name in the list: who said it (our words) apart from the text, which may be in the other script. */
export function previewOf(p: WaRow['preview'], t: WaT): { who: string; text: string } {
  if (!p) return { who: '', text: '' };
  const text = lineOf(p, t);
  if (p.direction === 'in') return { who: '', text };
  if (p.direction === 'bot') return { who: t('list.auto', { text: '' }).trim(), text };
  return { who: p.status === 'failed' || p.status === 'unknown' ? `${t(`status.${p.status}`)} ·` : t('list.you', { text: '' }).trim(), text };
}

/** The word under one of our messages. */
export function statusKey(s: WaMessage['status']): string {
  return s === 'queued' || s === null ? 'status.sending' : `status.${s}`;
}

const REASONS: [RegExp, string][] = [
  [/^no_address$/, 'noAddress'],
  [/^(window_closed|meta_131047)$/, 'window'],
  [/^meta_(131026|131021|131030|131045|131051)$/, 'unreachable'],
  [/^(meta_(4|80007|130429|131048|131056)|http_429)$/, 'tooMany'],
  [/^(meta_(0|3|10|190|368|131005|131031|2\d\d)|http_40[13])$/, 'access'],
  [/^meta_131042$/, 'payment'],
];
/** Why WhatsApp refused, in words. */
export function reasonOf(code: string | null, t: WaT): string {
  if (code === null) return t('reason.noCode');
  for (const [re, key] of REASONS) if (re.test(code)) return t(`reason.${key}`);
  const n = /^(?:meta|http)_(\d+)$/.exec(code)?.[1];
  return n ? t('reason.other', { code: n }) : t('reason.noCode');
}

/** Why a file is not there; null = it is. */
export function fileNote(f: NonNullable<WaMessage['media']>, t: WaT): string | null {
  if (f.status === 'stored') return null;
  if (f.status === 'pending' || f.status === 'expired') return t(`file.${f.status}`);
  return t(`file.${f.reason ?? 'unavailable'}`);
}

export const hasFile = (m: WaMessage): boolean => FILE_KINDS.has(m.kind);

/** "33.5,-7.6 Name Address" -> what a person reads. */
export function locationText(body: string | null): { place: string; at: string } {
  const m = /^(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)\s*(.*)$/s.exec(body ?? '');
  return m ? { place: m[2] ?? '', at: (m[1] ?? '').replace(',', ', ') } : { place: body ?? '', at: '' };
}

/** Until when an answer is accepted, in words; null = no longer. */
export function untilText(replyUntil: string | null, now: number, t: WaT, d: WaDates): string | null {
  if (replyUntil === null || new Date(replyUntil).getTime() <= now) return null;
  const today = d.day(replyUntil) === t('thread.today');
  return t(today ? 'reply.untilToday' : 'reply.untilTomorrow', { time: d.time(replyUntil) });
}

const order = (a: WaMessage, b: WaMessage): number =>
  new Date(a.at).getTime() - new Date(b.at).getTime() || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1);

export interface Shown {
  messages: WaMessage[];
  older: boolean;
}

/**
 * The messages on screen after a refresh (`fresh`: the last 50) or after « plus anciens » (`page: 'older'`). A message
 * already there takes its new state. A refresh that no longer touches what is shown (a long silence) starts over.
 */
export function mergeShown(shown: Shown | null, fresh: Shown, page: 'last' | 'older'): Shown {
  if (!shown) return fresh;
  const known = new Set(shown.messages.map((m) => m.id));
  const touches = fresh.messages.some((m) => known.has(m.id));
  if (page === 'last' && fresh.older && !touches) return fresh;
  const all = new Map(shown.messages.map((m) => [m.id, m]));
  for (const m of fresh.messages) all.set(m.id, m);
  return { messages: [...all.values()].sort(order), older: page === 'older' ? fresh.older : shown.older };
}

/** The newest arrival among the messages shown ("read up to here"). */
export const lastShown = (messages: WaMessage[]): string | null => messages.reduce<string | null>((m, x) => (m === null || x.createdAt > m ? x.createdAt : m), null);

export const digits = (phone: string): string => phone.replace(/[^0-9]/g, '');

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr' };
/** The name of a downloaded file is ours: the sender's could lie about what is inside. */
export const downloadName = (m: WaMessage): string => `whatsapp-${m.id.slice(0, 8)}.${EXT[m.media?.mime ?? ''] ?? 'bin'}`;
