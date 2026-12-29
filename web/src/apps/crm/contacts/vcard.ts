// The contacts file a phone exports (.vcf), read in the browser: only names, companies, phones, e-mails and the city leave
// it (never photos, notes, birthdays or street addresses). vCard 2.1 (old Android: quoted-printable), 3.0 (iPhone, iCloud,
// Google) and 4.0. A broken contact is skipped, never the file.
import { CONTACT_IMPORT_MAX, type ContactRow } from '@erp/contract';

/** A file with photos of a very full phone stays under this. */
export const VCARD_MAX_BYTES = 60 * 1024 * 1024;
/** The API refuses a body over 64 KB: a call stays well under. */
export const CHUNK_BYTES = 48 * 1024;

/** Cut to `max`, without control characters and without half of an emoji (the database refuses both). */
function clean(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  return flat.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
}

const unique = (xs: string[], max: number, len: number) => [...new Set(xs.map((x) => clean(x, len)).filter(Boolean))].slice(0, max);

export function contactRow(c: { name: string; company?: string; phones: string[]; emails: string[]; city?: string }): ContactRow {
  return { name: clean(c.name, 300), company: clean(c.company ?? '', 300), phones: unique(c.phones, 20, 80), emails: unique(c.emails, 20, 320), city: clean(c.city ?? '', 200) };
}

/** UTF-8 (with or without a mark), UTF-16 with its mark, else the old Windows letters. */
export function decodeFile(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

interface Prop {
  name: string;
  params: string[];
  value: string;
}

/** `item1.TEL;TYPE=CELL:+212…`; the colon inside a quoted parameter does not end the parameters. */
function parseLine(line: string): Prop | null {
  let quoted = false;
  let end = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      end = i;
      break;
    }
  }
  if (end < 1) return null;
  const [head = '', ...params] = line.slice(0, end).toUpperCase().split(';');
  return { name: head.slice(head.lastIndexOf('.') + 1).trim(), params, value: line.slice(end + 1) };
}

const isQp = (params: string[]) => params.some((p) => p === 'QUOTED-PRINTABLE' || p === 'ENCODING=QUOTED-PRINTABLE');

function decodeQp(value: string, params: string[]): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const hex = value[i] === '=' ? value.slice(i + 1, i + 3) : '';
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else bytes.push(...new TextEncoder().encode(value[i]));
  }
  const charset = params.find((p) => p.startsWith('CHARSET='))?.slice(8).replace(/"/g, '').toLowerCase() ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
}

const unescape = (s: string) => s.replace(/\\([nN,;:\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c));
/** The parts of N, ORG and ADR: cut at `;`, not at `\;`. */
const parts = (s: string) => (s.match(/(?:\\.|[^;\\])*(?:;|$)/g) ?? []).map((p) => unescape(p.replace(/;$/, '')).trim());

/** The lines wanted, long lines joined again. Photos and the rest are dropped as they pass, so a big file stays light. */
const WANTED = /^(?:[A-Za-z0-9-]+\.)?(?:BEGIN|END|FN|N|TEL|EMAIL|ORG|ADR|KIND|X-ADDRESSBOOKSERVER-KIND)[;:]/i;
function* lines(text: string): Generator<string> {
  let cur: string | null = null;
  let qp = false;
  /** Inside a quoted-printable field we do not keep (a note): its next lines are not fields, whatever they look like. */
  let skip = false;
  let from = 0;
  while (from < text.length) {
    let to = from;
    while (to < text.length && text[to] !== '\n' && text[to] !== '\r') to++;
    const raw = text.slice(from, to);
    from = to + (text[to] === '\r' && text[to + 1] === '\n' ? 2 : 1);
    if (skip) {
      skip = raw.endsWith('=');
      continue;
    }
    if (cur !== null && qp && cur.endsWith('=')) {
      cur = cur.slice(0, -1) + raw;
      continue;
    }
    if (raw.startsWith(' ') || raw.startsWith('\t')) {
      if (cur !== null) cur += raw.slice(1);
      continue;
    }
    if (cur !== null) yield cur;
    cur = WANTED.test(raw) ? raw : null;
    const quoted = /QUOTED-PRINTABLE/i.test(raw.slice(0, Math.max(0, raw.indexOf(':'))));
    qp = cur !== null && quoted;
    skip = cur === null && quoted && raw.endsWith('=');
  }
  if (cur !== null) yield cur;
}

/** The contacts of the file, in its order; one with neither phone nor e-mail stays in (the server counts it as empty). */
export function parseVcards(text: string): ContactRow[] {
  const out: ContactRow[] = [];
  type Card = { fn: string; n: string; org: string; tel: string[]; fax: string[]; email: string[]; city: string; group: boolean };
  let card: Card | null = null;
  for (const line of lines(text.replace(/^\ufeff/, ''))) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      if (/^\s*VCARD\s*$/i.test(p.value)) card = { fn: '', n: '', org: '', tel: [], fax: [], email: [], city: '', group: false };
      continue;
    }
    if (!card) continue;
    if (p.name === 'END') {
      const phones = card.tel.length > 0 ? card.tel : card.fax;
      const row = contactRow({ name: card.fn || card.n, company: card.org, phones, emails: card.email, city: card.city });
      if (!card.group && (row.name || row.company || row.phones.length > 0 || row.emails.length > 0)) out.push(row);
      card = null;
      continue;
    }
    const value = isQp(p.params) ? decodeQp(p.value, p.params) : p.value;
    switch (p.name) {
      case 'FN':
        card.fn ||= unescape(value).trim();
        break;
      case 'N': {
        const [family = '', given = '', middle = ''] = parts(value);
        card.n ||= [given, middle, family].filter(Boolean).join(' ');
        break;
      }
      case 'ORG':
        card.org ||= parts(value)[0] ?? '';
        break;
      case 'TEL': {
        const tel = unescape(value).trim().replace(/^tel:/i, '').replace(/;.*$/, '');
        (p.params.some((x) => /\bFAX\b/.test(x)) ? card.fax : card.tel).push(tel);
        break;
      }
      case 'EMAIL':
        card.email.push(unescape(value).trim().replace(/^mailto:/i, ''));
        break;
      case 'ADR':
        card.city ||= parts(value)[3] ?? '';
        break;
      default:
        if (/^\s*group\s*$/i.test(value)) card.group = true;
    }
  }
  return out;
}

/** Calls of at most 200 contacts and 48 KB. */
export function chunkRows(rows: readonly ContactRow[], maxRows = CONTACT_IMPORT_MAX, maxBytes = CHUNK_BYTES): ContactRow[][] {
  const size = new TextEncoder();
  const out: ContactRow[][] = [];
  let cur: ContactRow[] = [];
  let bytes = 0;
  for (const r of rows) {
    const b = size.encode(JSON.stringify(r)).length + 1;
    if (cur.length > 0 && (cur.length >= maxRows || bytes + b > maxBytes)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += b;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** The phone's own contact picker (Chrome on Android only): the person ticks the contacts, nothing else is given. */
interface PickedContact {
  name?: string[];
  tel?: string[];
  email?: string[];
}
interface ContactsManager {
  select(props: string[], opts: { multiple: boolean }): Promise<PickedContact[]>;
}
const manager = (): ContactsManager | undefined => (navigator as Navigator & { contacts?: ContactsManager }).contacts;
export const canPickContacts = (): boolean => typeof manager()?.select === 'function';
export async function pickContacts(): Promise<ContactRow[]> {
  const picked = (await manager()?.select(['name', 'tel', 'email'], { multiple: true })) ?? [];
  return picked.map((c) => contactRow({ name: c.name?.[0] ?? '', phones: c.tel ?? [], emails: c.email ?? [] }));
}
