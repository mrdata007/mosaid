// The search rules of the database (migration 0721: app.search_fold / app.search_words / app.phone_digits), written
// once more in TypeScript for the web's in-memory fixture servers and the test transport. The API test
// search-fold-parity.test.ts runs both over the same character table: they must give the same text.
//
// Fold = Latin letters with a mark -> the bare letter (all of Latin-1 and Latin Extended-A), a few letters -> two
// (Æ ae, Œ oe, ß ss, Ĳ ij, Þ th, ŉ 'n), curly apostrophes -> ', then A-Z -> a-z. Nothing else changes (Arabic as
// typed; no locale-dependent lower case, so the server's locale never changes a result).

/** One character -> one character (the SQL translate() list, in the same order). */
export const FOLD_FROM =
  'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝàáâãäåçèéêëìíîïðñòóôõöøùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĐđĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĦħĨĩĪīĬĭĮįİıĴĵĶķĸĹĺĻļĽľĿŀŁłŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŦŧŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžſ’‘ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const FOLD_TO =
  "aaaaaaceeeeiiiidnoooooouuuuyaaaaaaceeeeiiiidnoooooouuuuyyaaaaaaccccccccddddeeeeeeeeeegggggggghhhhiiiiiiiiiijjkkkllllllllllnnnnnnoooooorrrrrrssssssssttttttuuuuuuuuuuuuwwyyyzzzzzzs''abcdefghijklmnopqrstuvwxyz";
/** One character -> two (SQL replace(), done before translate). */
export const FOLD_MULTI: readonly (readonly [string, string])[] = [
  ['Æ', 'ae'],
  ['æ', 'ae'],
  ['Œ', 'oe'],
  ['œ', 'oe'],
  ['ß', 'ss'],
  ['Ĳ', 'ij'],
  ['ĳ', 'ij'],
  ['Þ', 'th'],
  ['þ', 'th'],
  ['ŉ', "'n"],
];

const FOLD_MAP: ReadonlyMap<string, string> = new Map([...FOLD_FROM].map((c, i) => [c, [...FOLD_TO][i]!] as const));
const MULTI_MAP: ReadonlyMap<string, string> = new Map(FOLD_MULTI);

/** The searched text as the server compares it (app.search_fold). */
export function searchFold(text: string | null | undefined): string {
  let out = '';
  for (const c of text ?? '') out += MULTI_MAP.get(c) ?? FOLD_MAP.get(c) ?? c;
  return out;
}

/** The typed words, folded, without repeats (app.search_words). */
export function searchWords(text: string): string[] {
  return [...new Set(searchFold(text).split(/\s+/).filter((w) => w !== ''))];
}

/** Every typed word inside the hay, both folded; no word = a match. */
export function searchMatch(hay: string | null | undefined, needle: string): boolean {
  const h = searchFold(hay);
  return searchWords(needle).every((w) => h.includes(w));
}

/** The national part of a phone number (app.phone_digits): digits only, a leading 00212 / 212 dropped, then leading zeros. */
export function phoneDigits(text: string | null | undefined): string {
  return (text ?? '').replace(/[^0-9]/g, '').replace(/^(00212|212)/, '').replace(/^0+/, '');
}

/** A partner list's 'all' search (customers.list / suppliers.list): name, legal name, city, ICE, or the phone (6 digits or more). */
export function partnerMatches(p: { name: string; legalName?: string | null; city?: string | null; ice?: string | null; phone?: string | null }, text: string): boolean {
  if (searchMatch([p.name, p.legalName, p.city, p.ice].filter(Boolean).join(' '), text)) return true;
  const d = phoneDigits(text);
  return d.length >= 6 && phoneDigits(p.phone).includes(d);
}
