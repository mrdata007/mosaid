// What a voice pack contains (voice design §6.3): number clips, catalogue phrase pieces, test names.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ALL_CLIP_IDS, amountToSpeech, CLIP_TEXT, daysToSpeech, integerToSpeech, parseCatalogue, phraseClipId, splitTemplate,
  type CataloguePhrase, type SpeechLang,
} from '../../../../contract/src/index.js';

export interface PackItem { id: string; text: string }

const CATALOGUE = fileURLToPath(new URL('../../../../contract/src/speech/phrases.csv', import.meta.url));
export const loadCatalogue = (): CataloguePhrase[] => parseCatalogue(readFileSync(CATALOGUE, 'utf8'));

/** Names used by the 15 test sentences (real names come later from /v1/voice/name). */
export const TEST_NAMES: Record<string, Record<SpeechLang, string>> = {
  benali: { ary: 'بنعلي', fr: 'Benali' },
  hetre: { ary: 'عود الهيتر', fr: 'planches de hêtre' },
  hotel_atlas: { ary: 'أوطيل أطلس', fr: 'Hôtel Atlas' },
};
const nameClip = (lang: SpeechLang, key: string) => `${lang}.name.${key}`;

/** Text parts of a phrase with their clip ids, slots in between. */
function phraseParts(p: CataloguePhrase, lang: SpeechLang) {
  let i = 0;
  return splitTemplate(p.voice[lang]).map((part) =>
    part.kind === 'text' ? { ...part, id: phraseClipId(p.key, lang, i++) } : part);
}

export function packItems(lang: SpeechLang, opts: { includeUnchecked: boolean }): PackItem[] {
  const items: PackItem[] = ALL_CLIP_IDS[lang].map((id) => ({ id, text: CLIP_TEXT[id]! }));
  for (const p of loadCatalogue()) {
    if (!p.checked && !opts.includeUnchecked) continue;
    for (const part of phraseParts(p, lang)) if (part.kind === 'text') items.push({ id: part.id, text: part.text });
  }
  for (const [key, t] of Object.entries(TEST_NAMES)) items.push({ id: nameClip(lang, key), text: t[lang] });
  return items;
}

type SlotValues = { name?: string; amount?: number; count?: number; days?: number };
const ALERTS: [string, string, SlotValues][] = [
  ['L01', 'alert.customer_late', { name: 'benali', amount: 1_240_000, days: 30 }],
  ['L02', 'alert.stock_low', { name: 'hetre', count: 3 }],
  ['L03', 'alert.invoice_to_check', { amount: 860_000 }],
  ['L04', 'alert.cheque_due_tomorrow', { amount: 4_500_000 }],
  ['L05', 'alert.project_losing', { name: 'hotel_atlas', amount: 1_800_000 }],
];
const AMOUNTS_DH = [450, 1250, 12_400, 182_000, 3_500_000, 75, 2800, 45_000, 650_000];

/** The 15 sentences of the listening test (design §5.1), as clip lists built from pieces. */
export function testSentences(lang: SpeechLang): { id: string; text: string; clips: string[] }[] {
  const amounts = [...AMOUNTS_DH.map((d) => d * 100), 9950];
  const out = amounts.map((c, i) => {
    const s = amountToSpeech(c, lang)!;
    return { id: `A${String(i + 1).padStart(2, '0')}`, text: s.text, clips: s.clips };
  });
  const cat = new Map(loadCatalogue().map((p) => [p.key, p]));
  for (const [id, key, v] of ALERTS) {
    const clips: string[] = [];
    const words: string[] = [];
    for (const part of phraseParts(cat.get(key)!, lang)) {
      if (part.kind === 'text') { clips.push(part.id); words.push(part.text); continue; }
      const s = part.slot === 'name' ? { clips: [nameClip(lang, v.name!)], text: TEST_NAMES[v.name!]![lang] }
        : part.slot === 'amount' ? amountToSpeech(v.amount!, lang)!
        : part.slot === 'days' ? daysToSpeech(v.days!, lang)!
        : integerToSpeech(v.count!, lang)!;
      clips.push(...s.clips);
      words.push(s.text);
    }
    out.push({ id, text: words.join(' '), clips });
  }
  return out;
}
