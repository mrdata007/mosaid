// The name under a face on a shared device: the first name alone, big and short. A first name made of two or more words
// stays whole (design review 5): « عبد » or « Abd » alone is not a name, and two such people would look the same.

/** Words that only begin a first name (servant of, father of, mother of, the, lord). */
const OPENS = new Set(['عبد', 'أبو', 'ابو', 'أم', 'ام', 'مولاي', 'سيدي', 'لالة', 'abd', 'abdel', 'abdul', 'abdou', 'abou', 'abu', 'oum', 'om', 'el', 'al', 'moulay', 'sidi', 'lalla']);
/** Words that only end one (Nour Eddine, نور الدين). */
const CLOSES = new Set(['الدين', 'eddine', 'eddin', 'dine']);

export function shortName(name: string): string {
  const words = name.trim().split(/\s+/);
  let n = 1;
  while (n < words.length && (OPENS.has(words[n - 1]!.toLowerCase()) || CLOSES.has(words[n]!.toLowerCase()))) n += 1;
  return words.slice(0, n).join(' ');
}
