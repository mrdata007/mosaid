// Speech script (voice design §6.1, §6.4): turns pieces (catalogue phrases, amounts, counts, days) into
// the clip ids of the pack, in order. Anything that cannot be said from the pack (names until slice 6,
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

export function buildScript(
  pieces: SpeechPiece[], lang: SpeechLang, catalogue: CataloguePhrase[],
): { clips: string[]; skipped: string[] } {
  const clips: string[] = [];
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
        case 'name': skipped.push(`name:${v.name ?? ''}`); break; // names are spoken from slice 6
        case 'amount': number(`${label}:${v.amount}`, say(amountToSpeech, v.amount, lang)); break;
        case 'count': number(`${label}:${v.count}`, say(integerToSpeech, v.count, lang)); break;
        case 'days': number(`${label}:${v.days}`, say(daysToSpeech, v.days, lang)); break;
        default: skipped.push(label); // {date}: no clips yet
      }
    }
  }
  return { clips, skipped };
}
