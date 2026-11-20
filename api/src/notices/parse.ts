// Reading the portal's pages without trusting them. No HTML library yet (choosing one is MI0 + Ali's
// OK): the page is turned into plain text lines and each field is found by its French label. A value
// is kept only if it parses STRICTLY (amounts in the French format, dates dd/mm/yyyy with the hour,
// read as Casablanca wall-clock); anything else stays empty and is listed as missing ("à vérifier sur
// le portail"). Nothing here is ever rendered as HTML, and no person's name, phone or e-mail is read:
// there is no field for them, and an e-mail address or phone number found inside a kept text is
// replaced by "…".
//
// [MI0] The labels below are the ones seen on the public list page (2026-11-18) and the usual wording
// of the notices; the detail page's real layout is to be confirmed by the MI0 probe on saved pages.

export type Procedure = 'aoo' | 'aor' | 'concours' | 'consultation' | 'bon_de_commande' | 'autre';
export type Nature = 'travaux' | 'fournitures' | 'services';
export type NoticeFieldName =
  | 'procedure'
  | 'nature'
  | 'reference'
  | 'object'
  | 'buyer'
  | 'place'
  | 'deadline'
  | 'estimate'
  | 'caution'
  | 'qualification'
  | 'site_visit'
  | 'opening';

export interface ParsedNotice {
  org: string;
  ref: string;
  procedure: Procedure | null;
  nature: Nature | null;
  reference: string | null;
  object: string | null;
  buyer_name: string | null;
  place: string | null;
  estimate_centimes: number | null;
  caution_centimes: number | null;
  qualification_text: string | null;
  /** Casablanca wall-clock 'YYYY-MM-DDTHH:MM'. */
  submission_deadline_local: string | null;
  site_visit_local: string | null;
  opening_local: string | null;
  parse_status: 'ok' | 'partiel' | 'illisible';
  missing: NoticeFieldName[];
}

export interface NoticeKey {
  org: string;
  ref: string;
}

// ---- HTML -> text ------------------------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', deg: '°', ordm: 'º',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', auml: 'ä', ccedil: 'ç',
  icirc: 'î', iuml: 'ï', ocirc: 'ô', ouml: 'ö', ucirc: 'û', ugrave: 'ù', uuml: 'ü', oelig: 'œ',
  Eacute: 'É', Egrave: 'È', Ecirc: 'Ê', Agrave: 'À', Acirc: 'Â', Ccedil: 'Ç', Icirc: 'Î', Ocirc: 'Ô', Ucirc: 'Û',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', euro: '€',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z]{2,8});/g, (all, e: string) => {
    if (e.startsWith('#x') || e.startsWith('#X')) {
      const n = parseInt(e.slice(2), 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    if (e.startsWith('#')) {
      const n = parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return NAMED[e] ?? all;
  });
}

const BLOCK_END = /<\/(p|div|tr|li|ul|ol|table|tbody|thead|h[1-6]|td|th|dt|dd|dl|label|section|article|header|footer|form|fieldset|legend)\s*>/gi;

/** The page as trimmed, non-empty text lines (scripts, styles and comments dropped). */
export function htmlToLines(html: string): string[] {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(BLOCK_END, '\n')
    .replace(/<(p|div|tr|li|table|h[1-6]|dt|dd|section)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  return decodeEntities(text)
    .split('\n')
    .map((l) => l.replace(/[\s  ]+/g, ' ').trim())
    .filter((l) => l.length > 0);
}

/** Lower case, no accents, single spaces, typographic apostrophes as "'". */
export function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// ---- list page ---------------------------------------------------------------------------------

/** The notices linked from a list page (refConsultation + orgAcronyme, any order), first seen first. */
export function parseListPage(html: string): NoticeKey[] {
  const out: NoticeKey[] = [];
  const seen = new Set<string>();
  // Links inside scripts, styles and comments are not links.
  const visible = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  for (const m of visible.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']{1,1000})["']/gi)) {
    const href = decodeEntities(m[1]!);
    const ref = /[?&]refConsultation=([0-9]{1,20})(?=&|$|#)/.exec(href)?.[1];
    const org = /[?&]orgAcronyme=([A-Za-z0-9_-]{1,40})(?=&|$|#)/.exec(href)?.[1];
    if (!ref || !org) continue;
    const k = `${org}/${ref}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ org, ref });
  }
  return out;
}

// ---- strict values -----------------------------------------------------------------------------

/** "1 404 000,00 DH" -> 140400000. Spaces / no-break spaces / dots group thousands; comma = decimals. */
export function parseAmountFr(raw: string): number | null {
  let s = raw.replace(/[  ]/g, ' ').trim();
  s = s.replace(/\(?\s*(ttc|ht)\s*\)?\s*$/i, '').trim();
  s = s.replace(/\s*(dhs?|mad|dirhams?)\.?\s*$/i, '').trim();
  s = s.replace(/\(?\s*(ttc|ht)\s*\)?\s*$/i, '').trim();
  const m = /^(\d{1,3}(?:[ .]\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const units = Number(m[1]!.replace(/[ .]/g, ''));
  const cents = m[2] ? Number(m[2].padEnd(2, '0')) : 0;
  const v = units * 100 + cents;
  if (!Number.isSafeInteger(v) || v > 100_000_000_000_000) return null;
  return v;
}

function validDay(y: number, mo: number, d: number): boolean {
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= dim;
}

/**
 * "09/12/2026 10:00", "09/12/2026 à 10h00", "09-12-2026 - 10:00" -> '2026-12-09T10:00' (Casablanca
 * wall-clock: the portal's own time; the database reads it in Africa/Casablanca). No hour -> null.
 */
export function parseDateTimeFr(raw: string): string | null {
  const s = norm(raw);
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*(?:a|-|,)?\s*(\d{1,2})\s*[:h]\s*(\d{2})(?:\s*(?:mn|min))?$/.exec(s);
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  if (!validDay(y, mo, d) || h > 23 || mi > 59) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}`;
}

export function parseProcedure(raw: string): Procedure | null {
  const s = norm(raw);
  if (!s) return null;
  if (s === 'aoo' || s.startsWith("appel d'offres ouvert")) return 'aoo';
  if (s === 'aor' || s.startsWith("appel d'offres restreint")) return 'aor';
  if (s.startsWith('concours')) return 'concours';
  if (s.startsWith('consultation')) return 'consultation';
  if (s.startsWith('bon de commande') || s === 'bc') return 'bon_de_commande';
  // Never guessed: an unknown wording stays empty ("à vérifier sur le portail").
  return null;
}

export function parseNature(raw: string): Nature | null {
  const s = norm(raw);
  if (s.startsWith('travaux')) return 'travaux';
  if (s.startsWith('fourniture')) return 'fournitures';
  if (s.startsWith('service') || s.startsWith('prestation')) return 'services';
  return null;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?:\+212|00212|\b0)\s?[5-8](?:[\s.-]?\d{2}){4}\b/g;

/** Plain text, one line, within the limit, no personal contact left in it; else null. */
export function cleanText(raw: string, max: number): string | null {
  const s = raw.replace(EMAIL, '…').replace(PHONE, '…').replace(/\s+/g, ' ').trim();
  if (!s || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) return null;
  if (/^(-+|néant|neant|n\/a|\.+)$/i.test(s)) return null;
  return s;
}

// ---- detail page -------------------------------------------------------------------------------

/** Each field's labels, normalised (norm()); the first line starting with one of them carries it. */
const LABELS: Record<Exclude<NoticeFieldName, never>, string[]> = {
  reference: ['reference de la consultation', 'reference', "n° ao", "no ao", "numero de l'appel d'offres", "n° de l'appel d'offres"],
  object: ['objet de la consultation', 'objet du marche', 'objet'],
  buyer: ['acheteur public', 'maitre d\'ouvrage', 'organisme', 'entite publique'],
  place: ["lieu d'execution", 'lieu de realisation'],
  deadline: ['date limite de remise des plis', 'date et heure limite de remise des plis', 'date limite'],
  estimate: ['estimation du cout des prestations', 'estimation', 'estimation (en dhs ttc)'],
  caution: ['caution provisoire', 'montant de la caution provisoire'],
  qualification: ['qualifications et classifications', 'qualification et classification', 'qualification', 'classification', 'agrement'],
  site_visit: ['visite des lieux', 'date de la visite des lieux'],
  opening: ["seance d'ouverture des plis", "date d'ouverture des plis", 'ouverture des plis'],
  procedure: ['type de procedure', 'procedure de passation', 'procedure'],
  nature: ['categorie principale', 'categorie', 'nature des prestations'],
};

/** Every label the detail parser looks for (normalised); the probe compares real pages with it. */
export const ALL_LABELS = Object.values(LABELS).flat();
const startsWithLabel = (line: string) => {
  const n = norm(line);
  return ALL_LABELS.some((l) => n === l || n.startsWith(`${l} `) || n.startsWith(`${l}:`));
};

/**
 * The value after a label: the rest of the line after the label's own colon ("Objet : X"; the label
 * part may carry words but no digit, e.g. "Estimation (en Dhs TTC) :"), or the next line when the label
 * stands alone ("<th>Objet</th><td>X</td>"). A next line that is itself a label is not a value.
 */
function findValue(lines: string[], labels: string[]): string | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const n = norm(line);
    const label = labels.find((l) => n === l || n.startsWith(`${l} `) || n.startsWith(`${l}:`));
    if (!label) continue;
    const colon = line.indexOf(':');
    const head = colon >= 0 ? norm(line.slice(0, colon)) : n;
    if (colon >= 0 && !/\d/.test(head.slice(label.length))) {
      const rest = line.slice(colon + 1).trim();
      if (rest) return rest;
    } else if (n !== label) {
      // The label's words followed by something else (no colon): not this field's line.
      continue;
    }
    const next = lines[i + 1];
    if (next === undefined || next.trim().endsWith(':') || startsWithLabel(next)) return null;
    return next.trim();
  }
  return null;
}

const CORE: NoticeFieldName[] = ['reference', 'object', 'buyer'];
const LIST_FIELDS: NoticeFieldName[] = ['procedure', 'place', 'deadline', 'estimate'];

/** The notice of one detail page. Never throws on bad content: what cannot be read is missing. */
export function parseNoticePage(key: NoticeKey, html: string): ParsedNotice {
  const lines = htmlToLines(html);
  const get = (f: NoticeFieldName) => findValue(lines, LABELS[f]);
  const date = (f: NoticeFieldName) => {
    const v = get(f);
    return v ? parseDateTimeFr(v) : null;
  };
  const amount = (f: NoticeFieldName) => {
    const v = get(f);
    return v ? parseAmountFr(v) : null;
  };
  const text = (f: NoticeFieldName, max: number) => {
    const v = get(f);
    return v ? cleanText(v, max) : null;
  };
  const procRaw = get('procedure');
  const natRaw = get('nature');
  const p: ParsedNotice = {
    org: key.org,
    ref: key.ref,
    procedure: procRaw ? parseProcedure(procRaw) : null,
    nature: natRaw ? parseNature(natRaw) : null,
    reference: text('reference', 100),
    object: text('object', 2000),
    buyer_name: text('buyer', 200),
    place: text('place', 200),
    estimate_centimes: amount('estimate'),
    caution_centimes: amount('caution'),
    qualification_text: text('qualification', 1000),
    submission_deadline_local: date('deadline'),
    site_visit_local: date('site_visit'),
    opening_local: date('opening'),
    parse_status: 'ok',
    missing: [],
  };
  const has: Record<NoticeFieldName, boolean> = {
    procedure: p.procedure !== null,
    nature: p.nature !== null,
    reference: p.reference !== null,
    object: p.object !== null,
    buyer: p.buyer_name !== null,
    place: p.place !== null,
    deadline: p.submission_deadline_local !== null,
    estimate: p.estimate_centimes !== null,
    caution: p.caution_centimes !== null,
    qualification: p.qualification_text !== null,
    site_visit: p.site_visit_local !== null,
    opening: p.opening_local !== null,
  };
  p.missing = (Object.keys(has) as NoticeFieldName[]).filter((f) => !has[f]);
  p.parse_status = CORE.some((f) => !has[f]) ? 'illisible' : LIST_FIELDS.some((f) => !has[f]) ? 'partiel' : 'ok';
  return p;
}

