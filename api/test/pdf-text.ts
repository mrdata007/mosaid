// The text layer of an uncompressed pdfkit PDF, French AND Arabic, for tests that read what a PDF says (never its
// pixels). Each [..] TJ is one piece, in drawing order. Standard fonts (Helvetica) are WinAnsi bytes; an embedded
// font (IBM Plex Sans Arabic, Identity-H) is two bytes per glyph, read back to text through the font's own ToUnicode
// CMap. An Arabic run is drawn shaped, right to left (arabic.ts): its glyphs are put back in reading order here.

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x91, '‘'], [0x80, '€'], [0x93, '“'], [0x94, '”'], [0x85, '…']]);
const AR = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

type CMap = Map<number, string>;

const utf16 = (spaced: string): string => {
  const hex = spaced.replace(/\s+/g, '');
  let s = '';
  for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return s;
};

function parseCMap(src: string): CMap {
  const map: CMap = new Map();
  for (const block of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F\s]+>)/g)) {
      const lo = parseInt(m[1]!, 16);
      const hi = parseInt(m[2]!, 16);
      const dst = m[3]!;
      if (dst.startsWith('[')) {
        const items = [...dst.matchAll(/<([0-9a-fA-F\s]*)>/g)].map((x) => utf16(x[1]!));
        for (let c = lo; c <= hi; c++) map.set(c, items[c - lo] ?? '');
      } else {
        const start = parseInt(dst.slice(1, -1).replace(/\s+/g, ''), 16);
        for (let c = lo; c <= hi; c++) map.set(c, String.fromCharCode(start + c - lo));
      }
    }
  }
  for (const block of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F\s]+)>/g)) map.set(parseInt(m[1]!, 16), utf16(m[2]!));
  }
  return map;
}

/** Every piece of text the PDF draws, in order. */
export function pdfPieces(buf: Buffer): string[] {
  const s = buf.toString('latin1');
  const objects = new Map<string, string>();
  for (const m of s.matchAll(/(\d+) 0 obj([\s\S]*?)endobj/g)) objects.set(m[1]!, m[2]!);
  // Font resource name -> its CMap (embedded font) or null (standard font, WinAnsi).
  const fonts = new Map<string, CMap | null>();
  for (const res of s.matchAll(/\/Font\s*<<([\s\S]*?)>>/g)) {
    for (const f of res[1]!.matchAll(/\/(\w+)\s+(\d+) 0 R/g)) {
      const body = objects.get(f[2]!) ?? '';
      const tu = body.match(/\/ToUnicode (\d+) 0 R/);
      fonts.set(f[1]!, tu ? parseCMap(objects.get(tu[1]!) ?? '') : null);
    }
  }
  const pieces: string[] = [];
  let cmap: CMap | null = null;
  // pdfkit splits one shaped Arabic word into several TJ when a glyph is positioned (cursive offsets): the pieces of
  // one word come one after the other, drawn left to right, so the later one is read first.
  let lastArabic = false;
  for (const m of s.matchAll(/\/(\w+)\s+[\d.]+\s+Tf|\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    if (m[1] !== undefined) {
      cmap = fonts.get(m[1]) ?? null;
      continue;
    }
    const hexes = [...m[2]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => h[1]!);
    if (cmap) {
      const glyphs: string[] = [];
      for (const h of hexes) for (let i = 0; i + 4 <= h.length; i += 4) glyphs.push(cmap.get(parseInt(h.slice(i, i + 4), 16)) ?? '�');
      // Shaped Arabic is drawn right to left: back to reading order.
      const arabic = glyphs.some((g) => AR.test(g));
      if (arabic) glyphs.reverse();
      if (arabic && lastArabic) pieces[pieces.length - 1] = glyphs.join('') + pieces[pieces.length - 1];
      else pieces.push(glyphs.join(''));
      lastArabic = arabic;
    } else {
      lastArabic = false;
      let piece = '';
      for (const h of hexes) for (const b of Buffer.from(h, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
      pieces.push(piece);
    }
  }
  return pieces;
}

/** The text layer as one string, one piece per line. */
export const pdfTextLayer = (buf: Buffer): string => pdfPieces(buf).join('\n');

/** Number of pages. */
export const pdfPages = (buf: Buffer): number => (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
