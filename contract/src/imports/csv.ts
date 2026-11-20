// CSV reading (copied from tools/odoo-import/src/table.ts and extended): RFC 4180 quotes, ';' ','
// or tab guessed from the first line (or an Excel "sep=;" line), BOM removed, optional caps so a
// hostile file stops early. Bytes -> text: UTF-8, else Windows-1252 (what French Excel writes).

export interface CsvLimits {
  /** Records allowed (header included); one more -> Error('csv_too_many_rows'). */
  maxRecords?: number;
  /** Fields allowed in one record; one more -> Error('csv_too_many_columns'). */
  maxFields?: number;
}

/** RFC 4180 CSV -> records of raw strings. Throws Error('csv_unclosed_quote') on a cut file. */
export function parseCsv(input: string, limits: CsvLimits = {}): string[][] {
  let s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  let delim: string;
  const sep = /^sep=([;,\t|])\r?\n/i.exec(s);
  if (sep) {
    delim = sep[1] as string;
    s = s.slice(sep[0].length);
  } else {
    delim = guessDelimiter(firstFilledLine(s));
  }
  const maxRecords = limits.maxRecords ?? Infinity;
  const maxFields = limits.maxFields ?? Infinity;
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = '';
    if (row.length > maxFields) throw new Error('csv_too_many_columns');
  };
  const pushRow = () => {
    out.push(row);
    row = [];
    if (out.length > maxRecords) throw new Error('csv_too_many_rows');
  };
  while (i < s.length) {
    const ch = s[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i++;
    } else if (ch === delim) {
      pushField();
      i++;
    } else if (ch === '\r' || ch === '\n') {
      pushField();
      pushRow();
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (inQuotes) throw new Error('csv_unclosed_quote');
  if (field !== '' || row.length > 0) {
    pushField();
    pushRow();
  }
  return out;
}

/** The first line holding something (blank lines above the header are skipped). */
function firstFilledLine(s: string): string {
  let at = 0;
  while (at < s.length) {
    let end = s.indexOf('\n', at);
    if (end < 0) end = s.length;
    const line = s.slice(at, end).replace(/\r$/, '');
    if (line.trim() !== '') return line;
    at = end + 1;
  }
  return '';
}

function guessDelimiter(line: string): string {
  let best = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t']) {
    let n = 0;
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === d && !q) n++;
    }
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return best;
}

export type TextEncodingName = 'utf-8' | 'windows-1252';

/** Windows-1252 bytes 0x80-0x9F (the rest of the range is Latin-1). 0 = byte not defined. */
const CP1252_HIGH = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178,
];

/**
 * Text file bytes -> string. Valid UTF-8 (BOM allowed, kept for parseCsv to drop) wins; otherwise
 * Windows-1252. null when neither fits (a byte Windows-1252 leaves undefined, or a NUL byte).
 */
export function decodeText(bytes: Uint8Array): { text: string; encoding: TextEncodingName } | null {
  if (bytes.includes(0)) return null;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    // not UTF-8: Windows-1252 below
  }
  const parts: string[] = [];
  let chunk: number[] = [];
  for (const b of bytes) {
    let code = b;
    if (b >= 0x80 && b <= 0x9f) {
      code = CP1252_HIGH[b - 0x80] ?? 0;
      if (code === 0) return null;
    }
    chunk.push(code);
    if (chunk.length === 8192) {
      parts.push(String.fromCharCode(...chunk));
      chunk = [];
    }
  }
  parts.push(String.fromCharCode(...chunk));
  return { text: parts.join(''), encoding: 'windows-1252' };
}
