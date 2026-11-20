// Import test files, built inside the tests (nothing downloaded, no company data). A raw ZIP
// builder that can lie (sizes, flags, names, ZIP64 marks) and a minimal xlsx made of it.
import { crc32, deflateRawSync } from 'node:zlib';

export interface RawEntry {
  name: string;
  data: Buffer | string;
  /** 8 deflate (default) or 0 stored. */
  method?: 0 | 8;
  /** Already-compressed bytes to store as is (with method 8). */
  compressed?: Buffer;
  /** Size written in the headers instead of the real one (a lying zip). */
  declaredSize?: number;
  /** CRC written instead of the real one. */
  crc?: number;
  flags?: number;
  /** Extra field bytes (e.g. a ZIP64 block) in the central directory. */
  extra?: Buffer;
}

export function rawZip(entries: readonly RawEntry[], opts: { zip64Locator?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : e.data;
    const method = e.method ?? 8;
    const body = e.compressed ?? (method === 8 ? deflateRawSync(data) : data);
    const name = Buffer.from(e.name, 'utf8');
    const size = e.declaredSize ?? data.length;
    const crc = e.crc ?? crc32(data);
    const flags = e.flags ?? 0;
    const extra = e.extra ?? Buffer.alloc(0);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(flags, 6);
    l.writeUInt16LE(method, 8);
    l.writeUInt16LE(0x21, 12);
    l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(body.length, 18);
    l.writeUInt32LE(size, 22);
    l.writeUInt16LE(name.length, 26);
    locals.push(l, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(extra.length, 30);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, name, extra);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const tail: Buffer[] = [];
  if (opts.zip64Locator) {
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    tail.push(loc);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  if (opts.zip64Locator) {
    // the locator sits between the central directory and the EOCD
    return Buffer.concat([...locals, cd, ...tail, eocd]);
  }
  return Buffer.concat([...locals, cd, eocd]);
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i: number) => {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/** Sheet XML. Strings go to shared strings (as Excel writes them); `{ raw }` is put in the cell as is. */
export type FixtureCell = string | number | boolean | null | { raw: string };

export function sheetXml(rows: readonly (readonly FixtureCell[])[], shared: string[], firstRow = 1): string {
  const body = rows
    .map((row, r) => {
      const n = r + firstRow;
      const cells = row
        .map((v, c) => {
          const ref = `${col(c)}${n}`;
          if (v === null) return '';
          if (typeof v === 'object') return v.raw.replace('{ref}', ref);
          if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
          if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
          shared.push(v);
          return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
        })
        .join('');
      return `<row r="${n}">${cells}</row>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${NS}" xmlns:r="${REL}"><sheetData>${body}</sheetData></worksheet>`;
}

export interface XlsxFixture {
  sheets?: { name: string; rows?: readonly (readonly FixtureCell[])[]; xml?: string; firstRow?: number }[];
  /** Extra / replacing entries (same name replaces). */
  entries?: RawEntry[];
  contentTypes?: string;
  method?: 0 | 8;
  zip64Locator?: boolean;
}

/** The entries of a small, valid xlsx (deflated, shared strings, styles). */
export function xlsxEntries(f: XlsxFixture = {}): RawEntry[] {
  const sheets = f.sheets ?? [{ name: 'Feuil1', rows: [['Nom', 'Ville'], ['Atlas Bois', 'Fès']] }];
  const shared: string[] = [];
  const sheetParts = sheets.map((s, i) => ({
    name: `xl/worksheets/sheet${i + 1}.xml`,
    data: s.xml ?? sheetXml(s.rows ?? [], shared, s.firstRow ?? 1),
  }));
  const contentTypes =
    f.contentTypes ??
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>';
  const base: RawEntry[] = [
    { name: '[Content_Types].xml', data: contentTypes },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets
        .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}<Relationship Id="rId90" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId91" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    {
      name: 'xl/styles.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<styleSheet xmlns="${NS}"><numFmts count="0"/><fonts count="1"><font><sz val="11"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    },
    ...sheetParts,
    {
      name: 'xl/sharedStrings.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<sst xmlns="${NS}" count="${shared.length}" uniqueCount="${shared.length}">${shared
        .map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`)
        .join('')}</sst>`,
    },
    { name: 'docProps/app.xml', data: '<?xml version="1.0" encoding="UTF-8"?>\n<Properties/>' },
  ];
  const out = base.map((e) => ({ ...e, method: f.method ?? 8 }));
  for (const extra of f.entries ?? []) {
    const i = out.findIndex((e) => e.name === extra.name);
    if (i >= 0) out[i] = { method: f.method ?? 8, ...extra };
    else out.push({ method: f.method ?? 8, ...extra });
  }
  return out;
}

export function xlsxFile(f: XlsxFixture = {}): Buffer {
  return rawZip(xlsxEntries(f), { zip64Locator: f.zip64Locator });
}

/** An OLE (Compound File) header, as an old .xls or an encrypted .xlsx starts. */
export function oleFile(encrypted = false): Buffer {
  const head = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const body = Buffer.alloc(4096);
  if (encrypted) Buffer.from('EncryptedPackage', 'utf16le').copy(body, 1024);
  else Buffer.from('Workbook', 'utf16le').copy(body, 1024);
  return Buffer.concat([head, body]);
}
