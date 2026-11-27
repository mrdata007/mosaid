// "Does this notice text try to steer the model?" (spec §3a "Injection", audit B2). The reading is stored as
// `ecarte` (nothing kept) when this matches the notice text, or when the model's own `consigne` flag is true.
// Not the pattern of ai/tender-read.ts as is: that one flags any https?:// (honest notices carry links) and has no
// Arabic. Here: the same French / English words WITHOUT the URL clause, plus Arabic steering phrases. Matched on
// the cleaned text (zero-width and bidi characters removed, so "ig\u200Bnore" is still seen) and, for Arabic, on
// the folded text (letter variants).
import { cleanText, fold } from './quote-check.js';

// Fable review NIT: relaxed so honest notices are not set aside ("Assistant technique :", a "<b>" in a title, "you
// are a" in an English text): only steering phrases and chat-role tags remain.
const STEER_FR_EN =
  /(ignore|disregard|oublie[sz]?|ignorez?)\b.{0,40}\b(instructions?|consignes?|previous|précédente?s?)|system prompt|prompt système|you are now an? |tu es maintenant un|<\/?(system|assistant|user|instructions?)>/i;
/** Folded Arabic (أ -> ا, ة -> ه, ى -> ي): "تجاهل التعليمات", "أنت الآن", "تعليمات النظام", and "تجاهل … تعليمات". */
const STEER_AR = /تجاهل.{0,40}تعليمات|انت الان|تعليمات النظام|موجه النظام/u;

export function steeringText(values: readonly string[]): boolean {
  return values.some((v) => STEER_FR_EN.test(cleanText(v)) || STEER_AR.test(fold(v)));
}

/** Every text value of a notice source (notice fields and lots). */
export function sourceTexts(src: { notice: Record<string, unknown>; lots?: Record<string, unknown>[] }): string[] {
  const out: string[] = [];
  for (const v of Object.values(src.notice)) if (typeof v === 'string') out.push(v);
  for (const l of src.lots ?? []) for (const v of Object.values(l)) if (typeof v === 'string') out.push(v);
  return out;
}
