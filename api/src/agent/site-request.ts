// A single explicit catalogue code in base units. No order or transfer.
const forms = [
  /^(?:cr[ée]e|pr[ée]pare) une demande de mat[ée]riel pour ce chantier[, ]+([1-9][0-9]{0,5}) unit[ée]s? de l['’]article ([A-Za-z0-9][A-Za-z0-9_-]{0,39})[.!]?$/iu,
  /^(?:أنشئ|حضّ?ر) طلب مواد لهذا الورش[،, ]+([1-9][0-9]{0,5}) (?:وحدة|وحدات) من المادة ([A-Za-z0-9][A-Za-z0-9_-]{0,39})[.!]?$/u,
  /^(?:صاوب|وجد)(?: ليا)? طلب مواد لهاد الورش[،, ]+([1-9][0-9]{0,5}) (?:وحدة|وحدات) ديال المادة ([A-Za-z0-9][A-Za-z0-9_-]{0,39})[.!]?$/u,
];

export function parseSiteRequest(raw: string) {
  if (raw.length > 220 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return null;
  const text = raw.trim().normalize('NFC');
  for (const pattern of forms) {
    const match = pattern.exec(text);
    if (match) return { quantity: Number(match[1]), code: match[2]! };
  }
  return null;
}
