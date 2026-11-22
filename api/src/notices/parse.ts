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
  /** Where the bids are opened (the page gives the place; the date is often absent). */
  opening_place: string | null;
  /** Casablanca wall-clock 'YYYY-MM-DDTHH:MM' the notice went online. */
  published_local: string | null;
  notice_type: string | null;
  /** "Domaines d'activité", one per line, joined with " ; ". */
  activity_domains: string | null;
  /** null = none required ("-"). */
  agrements: string | null;
  /** The meeting (réunion), null = none. */
  meeting: string | null;
  /** Variants allowed: true / false / null (not said). */
  variant: boolean | null;
  plans_price_centimes: number | null;
  withdrawal_address: string | null;
  submission_address: string | null;
  parse_status: 'ok' | 'partiel' | 'illisible';
  missing: NoticeFieldName[];
  /** The notice's lots, read from its lot page (empty: no lots, or the page not read). */
  lots: NoticeLot[];
  /** 0218: its lot page could not be read (the importer tries once more on a later night). */
  lots_failed?: boolean;
}

/** One lot of a multi-lot notice (the portal's lot page, PopUpDetailLots). */
export interface NoticeLot {
  lot_no: number;
  object: string | null;
  nature: Nature | null;
  estimate_centimes: number | null;
  caution_centimes: number | null;
  /** One per line on the page, joined with " ; ". null = none ("-") or not given. */
  qualification_text: string | null;
  agrements: string | null;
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

/** A notice page that links its lot page (PopUpDetailLots): the notice is split into lots. */
export function hasLotsLink(html: string): boolean {
  return /index\.php\?page=commun\.PopUpDetailLots&(?:amp;)?orgAccronyme=/i.test(html);
}

// ---- strict values -----------------------------------------------------------------------------

/** "1 404 000,00 DH" -> 140400000. Spaces / no-break spaces / dots group thousands; comma = decimals. */
export function parseAmountFr(raw: string): number | null {
  let s = raw.replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) % 16))
    .replace(/٫/g, ',').replace(/٬/g, ' ').replace(/[\u200e\u200f\u061c]/g, '')
    .replace(/[  ]/g, ' ').trim();
  s = s.replace(/\(?\s*(ttc|ht)\s*\)?\s*$/i, '').trim();
  s = s.replace(/\s*(dhs?|mad|dirhams?|درهم)\.?\s*$/i, '').trim();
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
 * "09/12/2026 10:00", "09/12/2026 à 10h00", "Mar 09 Fév 2027 10:30" -> '2026-12-09T10:00' (Casablanca
 * wall-clock: the portal's own time; the database reads it in Africa/Casablanca). No hour -> null.
 */
const MONTHS: Record<string, number> = {
  jan: 1, janv: 1, janvier: 1, fev: 2, fevr: 2, fevrier: 2, mar: 3, mars: 3, avr: 4, avril: 4, mai: 5, juin: 6,
  juil: 7, juillet: 7, aou: 8, aout: 8, sep: 9, sept: 9, septembre: 9, oct: 10, octobre: 10, nov: 11, novembre: 11,
  dec: 12, decembre: 12,
};

export function parseDateTimeFr(raw: string): string | null {
  const s = norm(raw);
  let d: number, mo: number, y: number, h: number, mi: number;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*(?:a|-|,)?\s*(\d{1,2})\s*[:h]\s*(\d{2})(?:\s*(?:mn|min))?$/.exec(s);
  // The portal's own wording (MI0 probe, 2026-11-20): "Mar 09 Fév 2027 10:30", weekday optional.
  const t = /^(?:(?:lun|mar|mer|jeu|ven|sam|dim)[a-z]*\.?,?\s+)?(\d{1,2})\s+([a-z]{3,9})\.?\s+(\d{4})\s*(?:a|-|,)?\s*(\d{1,2})\s*[:h]\s*(\d{2})$/.exec(s);
  if (m) {
    [d, mo, y, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
  } else if (t && MONTHS[t[2]!] !== undefined) {
    [d, mo, y, h, mi] = [Number(t[1]), MONTHS[t[2]!]!, Number(t[3]), Number(t[4]), Number(t[5])];
  } else {
    return null;
  }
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
// Moroccan numbers however written: "0661 23 45 67", "+212 661234567", "(+212) 6 66114279", "05-24-4129-65".
const PHONE = /(?:\(\s*\+?212\s*\)|\+212|00212|\b0)\s?[5-8](?:[\s.-]?\d){8}\b/g;
// A person named after a civility ("Monsieur HADRIA Abdellah", "Mme. X"): the name is dropped.
// Case-sensitive on purpose: the name words must start with a capital ("10 m de long" is not a person).
const PERSON =
  /\b(?:(?:[Mm]onsieur|MONSIEUR|[Mm]adame|MADAME|[Mm]ademoiselle|MADEMOISELLE|Mr|MR|Mme|MME|Mlle|MLLE)\.?|M\.)\s+(?:[A-ZÀ-Ý][\p{L}'’-]*\.?\s*){1,4}/gu;

/** Plain text, one line, within the limit, no personal contact left in it; else null. */
export function cleanText(raw: string, max: number): string | null {
  const s = raw.replace(EMAIL, '…').replace(PHONE, '…').replace(PERSON, '… ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) return null;
  if (/^(-+|néant|neant|n\/a|\.+)$/i.test(s)) return null;
  return s;
}


// ---- detail page -------------------------------------------------------------------------------
//
// The real page (MI0 probe, 2026-11-20, saved in erp-data/marches-samples): one block per label, the
// label on its own line ending with ":" ("Objet :"), or followed by a ":" line ("Acheteur public" / ":"),
// or by "*" then ":" ("Estimation (en Dhs TTC)" / "*" / ":"); then the value on one or more lines. A long
// list is shown twice, short then full, separated by "..." -> the full one is kept. Blocks end at the next
// label or at an "@@@@" separator. Everything from "Contact administratif" on is never read (a person's
// name, e-mail and phones). The older "Label : value" on one line and "<th>Label</th><td>value</td>"
// layouts still read.

/** Each field's labels, normalised (norm()). */
const LABELS: Record<NoticeFieldName, string[]> = {
  reference: ['reference de la consultation', 'reference', "n° ao", "no ao", "numero de l'appel d'offres", "n° de l'appel d'offres"],
  object: ['objet de la consultation', 'objet du marche', 'objet'],
  buyer: ['acheteur public', "maitre d'ouvrage", 'organisme', 'entite publique'],
  place: ["lieu d'execution", 'lieu de realisation'],
  deadline: ['date et heure limite de remise des plis', 'date limite de remise des plis', 'date limite'],
  estimate: ['estimation (en dhs ttc)', 'estimation du cout des prestations', 'estimation'],
  caution: ['caution provisoire', 'montant de la caution provisoire'],
  qualification: ['qualifications et classifications', 'qualification et classification', 'qualifications', 'qualification', 'classification'],
  site_visit: ['visites des lieux', 'visite des lieux', 'date de la visite des lieux'],
  opening: ["seance d'ouverture des plis", "date d'ouverture des plis", 'ouverture des plis'],
  procedure: ['type de procedure', 'procedure de passation', 'procedure'],
  nature: ['categorie principale', 'categorie', 'nature des prestations'],
};

/** The other blocks read (no status rule depends on them). */
const EXTRA_LABELS = {
  published: ['date de mise en ligne'],
  notice_type: ["type d'annonce"],
  domains: ["domaines d'activite"],
  agrements: ['agrements', 'agrement'],
  meeting: ['reunion'],
  variant: ['variante', 'variantes'],
  plans_price: ["prix d'acquisition des plans"],
  withdrawal: ['adresse de retrait des dossiers'],
  submission: ['adresse de depot des offres'],
  opening_place: ["lieu d'ouverture des plis"],
} as const;

/** Every label the detail parser looks for (normalised); the probe compares real pages with it. */
export const ALL_LABELS: string[] = [...Object.values(LABELS).flat(), ...Object.values(EXTRA_LABELS).flat()];

const STOP_AT = 'contact administratif';
const LIST_BREAK = '...';
const SEPARATOR = /^@{3,}$/;
const MARK = /^[*:]$/;

/** A label known to us at the start of the normalised line (whole words). */
function knownLabel(n: string): string | undefined {
  return ALL_LABELS.filter((l) => n === l || n.startsWith(`${l} `) || n.startsWith(`${l}:`)).sort((a, b) => b.length - a.length)[0];
}

interface Block {
  label: string;
  lines: string[];
}

/**
 * The label at line i, if any, with the inline value and how many lines the label takes.
 * - "Xxx :" (nothing after the colon), any wording without digits -> a label;
 * - "Known label : value" -> a label with an inline value;
 * - "Xxx" then ":" (or "*" then ":") -> a label;
 * - a known label alone on its line ("<th>Objet</th>") -> a label.
 */
function labelAt(lines: string[], i: number, pageLabels: Set<string> | null): { label: string; inline: string; span: number } | null {
  const line = lines[i]!;
  const colon = line.indexOf(':');
  if (colon > 0) {
    const head = line.slice(0, colon).replace(/\*/g, '').trim();
    const rest = line.slice(colon + 1).trim();
    const n = norm(head);
    // A label is worded like one ("Date de mise en ligne"), not shouted: a capitalised value line that
    // happens to end with ":" ("TRAVAUX DE CONSTRUCTION DU CHU :") is not a label.
    const letters = head.replace(/[^\p{L}]/gu, '');
    const shouted = letters.length > 3 && letters.replace(/[^\p{Lu}]/gu, '').length / letters.length > 0.6;
    if (n.length >= 2 && n.length <= 80 && !/\d/.test(n) && !shouted) {
      const k = knownLabel(n);
      // "Xxx :" alone: a label when we know the wording, or when the page itself marks it as a label
      // (its label cells); a value line ending with ":" ("Fourniture de matériel suivant :") is not one.
      if (rest === '' && (k === n || pageLabels === null || pageLabels.has(n))) return { label: n, inline: '', span: 1 };
      if (k && (n === k || /^[^a-z]*$/.test(n.slice(k.length)) || n.slice(k.length).startsWith(' ('))) return { label: n, inline: rest, span: 1 };
    }
  }
  const n = norm(line.replace(/\*/g, ''));
  if (n.length < 2 || n.length > 80 || /\d/.test(n) || MARK.test(line)) return null;
  if (lines[i + 1] === ':') return { label: n, inline: '', span: 2 };
  if (lines[i + 1] === '*' && lines[i + 2] === ':') return { label: n, inline: '', span: 3 };
  if (knownLabel(n) === n) return { label: n, inline: '', span: 1 };
  return null;
}

/** The page cut into label blocks, up to (never including) the contact block. */
export function noticeBlocks(html: string): Block[] {
  // The portal puts every label in a cell of class "intitule…": those texts are the page's labels.
  const cells = [...html.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\bintitule[^"']*["'][^>]*>([\s\S]{0,600}?)<\/div>/gi)];
  const pageLabels =
    cells.length > 0
      ? new Set(cells.map((m) => norm(decodeEntities(m[1]!.replace(/<[^>]*>/g, ' ')).replace(/\*/g, '')).replace(/\s*:\s*$/, '').trim()))
      : null;
  const all = htmlToLines(html);
  const from = all.findIndex((l) => norm(l) === 'details de la consultation');
  const lines = from >= 0 ? all.slice(from + 1) : all;
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (let i = 0; i < lines.length; ) {
    const n = norm(lines[i]!);
    if (n.startsWith(STOP_AT)) break;
    if (SEPARATOR.test(lines[i]!)) {
      cur = null;
      i++;
      continue;
    }
    const lab = labelAt(lines, i, pageLabels);
    if (lab) {
      cur = { label: lab.label, lines: lab.inline ? [lab.inline] : [] };
      blocks.push(cur);
      i += lab.span;
      continue;
    }
    if (cur && !MARK.test(lines[i]!)) cur.lines.push(lines[i]!);
    i++;
  }
  return blocks;
}

/** A block's value lines: the full list after "...", repeated lines once. */
function valueLines(b: Block): string[] {
  const cut = b.lines.lastIndexOf(LIST_BREAK);
  const vs = cut >= 0 ? b.lines.slice(cut + 1) : b.lines;
  const out: string[] = [];
  for (const v of vs) if (v !== LIST_BREAK && out[out.length - 1] !== v) out.push(v);
  return out;
}

const NONE = /^(-+|néant|neant|aucune?|n\/a)$/i;

/** The first block for one of these labels that carries a value (a later empty repeat is skipped). */
function block(blocks: Block[], labels: readonly string[]): { found: boolean; lines: string[] } {
  let found = false;
  for (const l of labels) {
    for (const b of blocks) {
      if (b.label !== l && !b.label.startsWith(`${l} (`)) continue;
      found = true;
      const v = valueLines(b);
      if (v.length > 0) return { found, lines: v };
    }
  }
  return { found, lines: [] };
}

const CORE: NoticeFieldName[] = ['reference', 'object', 'buyer'];
const LIST_FIELDS: NoticeFieldName[] = ['procedure', 'place', 'deadline', 'estimate'];

/** The notice of one detail page. Never throws on bad content: what cannot be read is missing. */
export function parseNoticePage(key: NoticeKey, html: string): ParsedNotice {
  const blocks = noticeBlocks(html);
  const get = (labels: readonly string[]) => block(blocks, labels);
  /** One-line value (the block's lines joined by sep); "-" = none. */
  const joined = (labels: readonly string[], sep: string) => {
    const v = get(labels).lines;
    if (v.length === 0 || (v.length === 1 && NONE.test(v[0]!.trim()))) return null;
    return v.join(sep);
  };
  const text = (labels: readonly string[], max: number, sep = ' ') => {
    const v = joined(labels, sep);
    return v ? cleanText(v, max) : null;
  };
  /** The date at the start of the block ("14/10/2026 10:00 , STEP AFOURER" -> the date; the rest dropped). */
  const date = (labels: readonly string[]) => {
    const first = get(labels).lines[0];
    if (!first || NONE.test(first.trim())) return null;
    const whole = parseDateTimeFr(first);
    if (whole) return whole;
    const lead = /^\s*(.{8,40}?\d{1,2}\s*[:h]\s*\d{2})(?:\s*(?:mn|min))?\s*(?:[,;|-]|$)/i.exec(first)?.[1];
    return lead ? parseDateTimeFr(lead) : null;
  };
  const amount = (labels: readonly string[]) => {
    const v = get(labels).lines[0];
    return v ? parseAmountFr(v) : null;
  };
  /** Said to be none ("-") on the page: not missing, just empty. */
  const saysNone = (labels: readonly string[]) => {
    const b = get(labels);
    return b.found && (b.lines.length === 0 || (b.lines.length === 1 && NONE.test(b.lines[0]!.trim())));
  };

  const procRaw = joined(LABELS.procedure, ' ');
  const natRaw = joined(LABELS.nature, ' ');
  const variantRaw = joined(EXTRA_LABELS.variant, ' ');
  const p: ParsedNotice = {
    org: key.org,
    ref: key.ref,
    procedure: procRaw ? parseProcedure(procRaw) : null,
    nature: natRaw ? parseNature(natRaw) : null,
    reference: text(LABELS.reference, 100),
    object: text(LABELS.object, 2000),
    buyer_name: text(LABELS.buyer, 200),
    place: text(LABELS.place, 200, ', '),
    estimate_centimes: amount(LABELS.estimate),
    caution_centimes: amount(LABELS.caution),
    qualification_text: text(LABELS.qualification, 2000, ' ; '),
    submission_deadline_local: date(LABELS.deadline),
    site_visit_local: date(LABELS.site_visit),
    opening_local: date(LABELS.opening),
    opening_place: text(EXTRA_LABELS.opening_place, 500),
    published_local: date(EXTRA_LABELS.published),
    notice_type: text(EXTRA_LABELS.notice_type, 200),
    activity_domains: text(EXTRA_LABELS.domains, 2000, ' ; '),
    agrements: text(EXTRA_LABELS.agrements, 1000, ' ; '),
    meeting: text(EXTRA_LABELS.meeting, 500),
    variant: variantRaw === null ? null : /^oui\b/i.test(variantRaw) ? true : /^non\b/i.test(variantRaw) ? false : null,
    plans_price_centimes: amount(EXTRA_LABELS.plans_price),
    withdrawal_address: text(EXTRA_LABELS.withdrawal, 1000),
    submission_address: text(EXTRA_LABELS.submission, 1000),
    parse_status: 'ok',
    missing: [],
    lots: [],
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
    caution: p.caution_centimes !== null || saysNone(LABELS.caution),
    qualification: p.qualification_text !== null || saysNone(LABELS.qualification),
    // No visit / no opening date on the page is an answer, not a gap.
    site_visit: p.site_visit_local !== null || saysNone(LABELS.site_visit),
    opening: p.opening_local !== null || !get(LABELS.opening).found,
  };
  p.missing = (Object.keys(has) as NoticeFieldName[]).filter((f) => !has[f]);
  p.parse_status = CORE.some((f) => !has[f]) ? 'illisible' : LIST_FIELDS.some((f) => !has[f]) ? 'partiel' : 'ok';
  return p;
}

// ---- lot page ----------------------------------------------------------------------------------
//
// The portal's lot page (commun.PopUpDetailLots, MI0 probe 2026-11-20): one section per lot, opened by
// "Lot N :" with the lot's title on the next line(s); then label blocks, each label followed by a ":"
// line (or "*" then ":"), the value on the next lines (a list one per line); "@@@@" closes a help bubble.
// Kept per lot: number, title, category, estimate, caution, qualifications, agréments. Nothing else
// (no contact, no CPV, no description). A page of more than 200 lots is refused whole by the database.

const LOT_HEAD = /^lot\s*(?:n\s*°\s*|no\s*)?(\d{1,3})\s*:\s*(.*)$/i;
const LOT_LABELS = {
  nature: ['categorie', 'categorie principale'],
  estimate: ['estimation (en dhs ttc)', 'estimation'],
  caution: ['caution provisoire'],
  qualification: ['qualifications', 'qualification'],
  agrements: ['agrements', 'agrement'],
} as const;

export function parseLotsPage(html: string): NoticeLot[] {
  const lines = htmlToLines(html);
  type Raw = { no: number; title: string[]; blocks: Map<string, string[]> };
  const raws: Raw[] = [];
  let cur: Raw | null = null;
  let into: string[] | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = LOT_HEAD.exec(norm(line));
    if (head) {
      const no = Number(head[1]);
      // (more than 200 lots: the database refuses the whole list, never a partial sum)
      if (no < 1 || no > 999 || raws.length >= 1000) {
        cur = null;
        into = null;
        continue;
      }
      // the title: the rest of the header line (original case), then the lines before the first label
      const rest = line.slice(line.indexOf(':') + 1).trim();
      cur = { no, title: rest ? [rest] : [], blocks: new Map() };
      raws.push(cur);
      into = cur.title;
      continue;
    }
    if (!cur) continue;
    if (SEPARATOR.test(line)) {
      into = null;
      continue;
    }
    if (MARK.test(line)) continue;
    // The first line after "Lot N :" is the lot's title, even when it ends with ":".
    if (into === cur.title && cur.title.length === 0) {
      cur.title.push(line);
      continue;
    }
    const n = norm(line.replace(/\*/g, ''));
    const isLabel = n.length >= 2 && n.length <= 120 && (lines[i + 1] === ':' || (lines[i + 1] === '*' && lines[i + 2] === ':'));
    if (isLabel) {
      into = [];
      if (!cur.blocks.has(n)) cur.blocks.set(n, into);
      i += lines[i + 1] === ':' ? 1 : 2;
      continue;
    }
    // "Label :" on one line (short, no digit): a label too
    const inline = /^(.{2,60}?)\s*:$/.exec(n);
    if (inline && !/\d/.test(inline[1]!)) {
      into = [];
      if (!cur.blocks.has(inline[1]!)) cur.blocks.set(inline[1]!, into);
      continue;
    }
    if (into) into.push(line);
  }
  const vals = (b: Raw, labels: readonly string[]): string[] => {
    for (const l of labels) {
      const v = b.blocks.get(l);
      if (v) {
        const cut = v.lastIndexOf(LIST_BREAK);
        const out: string[] = [];
        for (const x of cut >= 0 ? v.slice(cut + 1) : v) if (x !== LIST_BREAK && out[out.length - 1] !== x) out.push(x);
        return out;
      }
    }
    return [];
  };
  const text = (v: string[], sep: string, max: number) => (v.length === 0 || (v.length === 1 && NONE.test(v[0]!.trim())) ? null : cleanText(v.join(sep), max));
  const seen = new Set<number>();
  const out: NoticeLot[] = [];
  for (const b of raws) {
    if (seen.has(b.no)) continue;
    seen.add(b.no);
    const est = vals(b, LOT_LABELS.estimate)[0];
    const cau = vals(b, LOT_LABELS.caution)[0];
    const nat = vals(b, LOT_LABELS.nature)[0];
    out.push({
      lot_no: b.no,
      object: text(b.title, ' ', 1000),
      nature: nat ? parseNature(nat) : null,
      estimate_centimes: est ? parseAmountFr(est) : null,
      caution_centimes: cau ? parseAmountFr(cau) : null,
      qualification_text: text(vals(b, LOT_LABELS.qualification), ' ; ', 2000),
      agrements: text(vals(b, LOT_LABELS.agrements), ' ; ', 2000),
    });
  }
  return out;
}
