// The server's search rules (database 0721: app.search_fold / app.search_match / app.phone_digits), written once
// for the in-memory fixture servers and the test transport, so a mock list answers as the real one does
// (GA-05: "Tige filetee" finds "Tige filetée"; GA-06: the 'all' field). The real search is the server's.

/** Lower case, Latin accents removed (é -> e, Ç -> c, œ -> oe), the curly apostrophe made straight; Arabic as typed. */
export function searchFold(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/[Œœ]/g, 'oe')
    .replace(/[Ææ]/g, 'ae')
    .replace(/ß/g, 'ss')
    .replace(/[’‘]/g, "'")
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[Øø]/g, 'o')
    .toLowerCase();
}

/** Every word of the needle inside the hay, both folded; an empty needle matches. */
export function searchMatch(hay: string | null | undefined, needle: string): boolean {
  const h = searchFold(hay);
  return searchFold(needle)
    .split(/\s+/)
    .filter((w) => w !== '')
    .every((w) => h.includes(w));
}

/** The national part of a phone number: digits only, without a leading 00212 / 212 / 0. */
export function phoneDigits(text: string | null | undefined): string {
  return (text ?? '').replace(/[^0-9]/g, '').replace(/^(00212|212|0+)/, '');
}

/** A partner list's 'all' search (customers.list / suppliers.list): name, legal name, city, ICE, or the phone (6 digits or more). */
export function partnerMatches(p: { name: string; legalName?: string | null; city?: string | null; ice?: string | null; phone?: string | null }, text: string): boolean {
  if (searchMatch([p.name, p.legalName, p.city, p.ice].filter(Boolean).join(' '), text)) return true;
  const d = phoneDigits(text);
  return d.length >= 6 && phoneDigits(p.phone).includes(d);
}
