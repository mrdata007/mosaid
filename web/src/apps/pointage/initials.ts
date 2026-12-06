// Initials avatar of a worker: first letter of the first two words (works for Arabic), tint chosen from the name.
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => Array.from(w)[0]!.toLocaleUpperCase())
    .join('');
}

/** Index of the tint (0..count-1), the same for the same name. */
export function tintOf(name: string, count = 5): number {
  let h = 0;
  for (const ch of name.trim()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h % count;
}
