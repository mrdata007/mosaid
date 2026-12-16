// Only literal quoted depot names and a whole number of base units.
// No IDs, source document text or inferred defaults.
const fr = /^(?:propose de transf[ée]rer|transf[èe]re) ([1-9][0-9]{0,5}) unit[ée]s? de base de cet article du d[ée]p[ôo]t "([^"]{1,80})" (?:au|vers le) d[ée]p[ôo]t "([^"]{1,80})"[.!]?$/iu;
const ar = /^(?:اقترح نقل|انقل) ([1-9][0-9]{0,5}) (?:وحدة أساسية|وحدات أساسية) من هذا الصنف من المستودع "([^"]{1,80})" إلى المستودع "([^"]{1,80})"[.!]?$/u;
const ary = /^(?:حوّ?ل|نقّ?ل)(?: ليا)? ([1-9][0-9]{0,5}) (?:وحدة أساسية|وحدات أساسية) من هاد المادة من المخزن "([^"]{1,80})" للمخزن "([^"]{1,80})"[.!]?$/u;

export function parseTransferRequest(raw: string) {
  if (raw.length > 320 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return null;
  const text = raw.trim().normalize('NFC');
  const match = fr.exec(text) ?? ar.exec(text) ?? ary.exec(text);
  if (!match) return null;
  const from = match[2]!;
  const to = match[3]!;
  if (from !== from.trim() || to !== to.trim() || from.toLowerCase() === to.toLowerCase()) return null;
  return { from, to, qtyBase: Number(match[1]) };
}
