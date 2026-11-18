// Speech pieces for the speaker button (voice design §6). Pure: no network, no fs.
import { clipIds, textOf, type SpeechLang, type Spoken } from './clips.js';
import { aryAmount, aryDays, aryInteger } from './ary-numbers.js';
import { frAmount, frDays, frInteger } from './fr-numbers.js';

export { CLIP_TEXT, textOf, type SpeechLang, type Spoken } from './clips.js';
export { aryAmount, aryDays, aryInteger } from './ary-numbers.js';
export { frAmount, frDays, frInteger } from './fr-numbers.js';

const wrap = (clips: string[] | null): Spoken | null => (clips ? { text: textOf(clips), clips } : null);

/** Amount in integer centimes -> words + clips; null when it cannot be said (the screen shows the figure). */
export const amountToSpeech = (centimes: number, lang: SpeechLang): Spoken | null =>
  wrap(lang === 'ary' ? aryAmount(centimes) : frAmount(centimes));
export const integerToSpeech = (n: number, lang: SpeechLang): Spoken | null =>
  wrap(lang === 'ary' ? aryInteger(n) : frInteger(n));
export const daysToSpeech = (n: number, lang: SpeechLang): Spoken | null =>
  wrap(lang === 'ary' ? aryDays(n) : frDays(n));

/** Every clip a pack must contain, per language. */
export const ALL_CLIP_IDS: Readonly<Record<SpeechLang, readonly string[]>> = { ary: clipIds('ary'), fr: clipIds('fr') };
export { parseCatalogue, phraseClipId, splitTemplate, SLOTS, type CataloguePhrase, type Slot, type TemplatePart } from './catalogue.js';
