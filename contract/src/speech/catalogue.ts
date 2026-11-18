// Phrase catalogue (voice design §6.1): fixed phrases the speaker button can say, with slots for
// names, amounts, counts, days and dates. Ali edits phrases.csv (UTF-8, ";" separated, no ";" in text).
import type { SpeechLang } from './clips.js';

export const SLOTS = ['name', 'amount', 'count', 'days', 'date'] as const;
export type Slot = (typeof SLOTS)[number];
export type TemplatePart = { kind: 'text'; text: string } | { kind: 'slot'; slot: Slot };
export interface CataloguePhrase { key: string; meaningFr: string; displayAry: string; voice: Record<SpeechLang, string>; checked: boolean }

const STATUTS = ['à vérifier', 'confirmé'];
const isSlot = (s: string): s is Slot => (SLOTS as readonly string[]).includes(s);

/** Splits "a {amount} b" into text and slot parts; text parts trimmed, empty ones dropped. Throws on an unknown slot. */
export function splitTemplate(t: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  for (const [i, piece] of t.split(/\{([^}]*)\}/).entries()) {
    if (i % 2 === 1) {
      if (!isSlot(piece)) throw new Error(`unknown slot {${piece}}`);
      parts.push({ kind: 'slot', slot: piece });
    } else if (piece.trim()) parts.push({ kind: 'text', text: piece.trim() });
  }
  return parts;
}

const slotSet = (t: string) => splitTemplate(t).flatMap((p) => (p.kind === 'slot' ? [p.slot] : [])).sort().join(',');

export function parseCatalogue(csv: string): CataloguePhrase[] {
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  return lines.slice(1).map((line) => {
    const cols = line.split(';');
    const key = cols[0] ?? '';
    const fail = (why: string): never => { throw new Error(`phrases.csv row ${key}: ${why}`); };
    if (cols.length !== 6) fail(`expected 6 columns, got ${cols.length}`);
    const [, meaningFr, displayAry, ary, fr, statut] = cols as [string, string, string, string, string, string];
    if (!STATUTS.includes(statut)) fail(`statut must be "à vérifier" or "confirmé"`);
    try {
      for (const t of [displayAry, ary, fr]) splitTemplate(t);
      if (slotSet(ary) !== slotSet(fr) || slotSet(ary) !== slotSet(displayAry)) fail('slots differ between columns');
    } catch (e) { fail((e as Error).message); }
    if (/[0-9٠-٩]/.test(ary + fr)) fail('digits in voice text (numbers must be slots)');
    return { key, meaningFr, displayAry, voice: { ary, fr }, checked: statut === 'confirmé' };
  });
}

/** Clip id of the index-th text part of a phrase. */
export const phraseClipId = (key: string, lang: SpeechLang, index: number): string => `${lang}.p.${key}.${index}`;
