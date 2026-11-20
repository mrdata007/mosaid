// Speech script (voice design §6.1, §6.4): turns pieces (catalogue phrases, amounts, counts, days) into
// the clip ids of the pack, in order. Anything that cannot be said from the pack (names: fetched by useSpeak,
// unknown keys, values out of range) is listed in `skipped`, never thrown: a screen never breaks on voice.
import {
  amountToSpeech, daysToSpeech, integerToSpeech, parseCatalogue, phraseClipId, splitTemplate,
  type CataloguePhrase, type SpeechLang, type Spoken, type TemplatePart,
} from '@erp/contract';
import phrasesCsv from '../../../contract/src/speech/phrases.csv?raw';

export interface SpeechSlots { name?: string; amount?: number; count?: number; days?: number }
export type SpeechPiece =
  | { kind: 'phrase'; key: string; slots?: SpeechSlots }
  | { kind: 'amount'; centimes: number } | { kind: 'count'; n: number } | { kind: 'days'; n: number };

let cached: CataloguePhrase[] | null = null;
/** The phrase catalogue (contract/src/speech/phrases.csv), parsed once. */
export function loadCatalogue(): CataloguePhrase[] {
  cached ??= parseCatalogue(phrasesCsv);
  return cached;
}

/** A spoken value, or null when it cannot be said (missing, not finite, out of range). */
function say(fn: (n: number, lang: SpeechLang) => Spoken | null, n: number | undefined, lang: SpeechLang): Spoken | null {
  if (n === undefined || !Number.isFinite(n)) return null;
  try { return fn(n, lang); } catch { return null; }
}

/** One step of a spoken sentence: a pack clip, or a name the pack cannot hold (fetched at run time, slice 6). */
export type ScriptItem = { kind: 'clip'; id: string } | { kind: 'name'; text: string };

export function buildScript(
  pieces: SpeechPiece[], lang: SpeechLang, catalogue: CataloguePhrase[],
): { clips: string[]; skipped: string[] } {
  const { items, skipped } = buildScriptItems(pieces, lang, catalogue);
  return { clips: items.flatMap((it) => (it.kind === 'clip' ? [it.id] : [])), skipped };
}

/**
 * Same walk as buildScript, but each name keeps its place in the sentence (useSpeak plays its clip there).
 * A name is still listed in `skipped` (the pack cannot say it); an empty name gives no item. Pure.
 */
export function buildScriptItems(
  pieces: SpeechPiece[], lang: SpeechLang, catalogue: CataloguePhrase[],
): { items: ScriptItem[]; skipped: string[] } {
  const items: ScriptItem[] = [];
  const clips = { push: (...ids: string[]) => { for (const id of ids) items.push({ kind: 'clip', id }); } };
  const skipped: string[] = [];
  const byKey = new Map(catalogue.map((p) => [p.key, p]));
  const number = (label: string, s: Spoken | null) => { if (s) clips.push(...s.clips); else skipped.push(label); };

  for (const piece of pieces) {
    if (piece.kind === 'amount') { number(`amount:${piece.centimes}`, say(amountToSpeech, piece.centimes, lang)); continue; }
    if (piece.kind === 'count') { number(`count:${piece.n}`, say(integerToSpeech, piece.n, lang)); continue; }
    if (piece.kind === 'days') { number(`days:${piece.n}`, say(daysToSpeech, piece.n, lang)); continue; }

    const phrase = byKey.get(piece.key);
    let parts: TemplatePart[] | null = null;
    try { parts = phrase ? splitTemplate(phrase.voice[lang]) : null; } catch { parts = null; }
    if (!phrase || !parts) { skipped.push(`phrase:${piece.key}`); continue; }
    const v = piece.slots ?? {};
    let i = 0; // counts text parts only, same as the pack tool (tools/gate-tests/src/voice-pack/items.ts)
    for (const part of parts) {
      if (part.kind === 'text') { clips.push(phraseClipId(phrase.key, lang, i++)); continue; }
      const label = `${piece.key}.${part.slot}`;
      switch (part.slot) {
        case 'name': // not in the pack: useSpeak fetches it (slice 6) and plays it here
          skipped.push(`name:${v.name ?? ''}`);
          if (v.name !== undefined && v.name.trim() !== '') items.push({ kind: 'name', text: v.name });
          break;
        case 'amount': number(`${label}:${v.amount}`, say(amountToSpeech, v.amount, lang)); break;
        case 'count': number(`${label}:${v.count}`, say(integerToSpeech, v.count, lang)); break;
        case 'days': number(`${label}:${v.days}`, say(daysToSpeech, v.days, lang)); break;
        default: skipped.push(label); // {date}: no clips yet
      }
    }
  }
  return { items, skipped };
}
