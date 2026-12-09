import PDFDocument from 'pdfkit';
import { DEFAULT_PRINT_OPTIONS, InstrumentLayoutSchema, PrintOptionsSchema, PrintProfileSchema, PrintPaperSchema, type z, type PrintFieldKey } from '@erp/contract';
import { text, textWidth } from './arabic.js';
import { chequeWordFiller, printableChequeWords } from './cheque-words.js';

export type InstrumentLayout = z.infer<typeof InstrumentLayoutSchema>;
export type PrintProfile = z.infer<typeof PrintProfileSchema>;
export type PrintPaper = z.infer<typeof PrintPaperSchema>;
type Key = z.infer<typeof PrintFieldKey>;
type Field = NonNullable<InstrumentLayout['fields'][Key]>;
type Box = Field['box'];
type Mode = 'live' | 'position' | 'scale';
type Doc = InstanceType<typeof PDFDocument>;
// Coordinates stay integer tenths of a millimetre until PDF emission.
const pt = (tenths: number) => tenths * 72 / 254;
export const formGeometry = (kind: PrintPaper['kind']): [number, number] => kind === 'cheque' ? [1750, 800] : [2000, 1050];
const chequeKeys: Key[] = ['amount_digits', 'amount_words', 'payee', 'place', 'date'];
const lcnKeys: Key[] = ['drawer_name', 'drawer_address', 'payee', 'place_date', 'due_date', 'amount_digits', 'amount_words', 'cause'];
const invalid = (): never => { throw new Error('invalid_layout'); };
export type PrintOptions = z.infer<typeof PrintOptionsSchema>;
// Boxes used when a bank layout has no field of its own for an option. They sit in free space on the generic BAM forms
// (cheque 175 x 80 mm: above the amount in words; LCN 200 x 105 mm: under the cause, left of the amount in words) and go
// through the same bounds, protected-zone and offset checks as every other field.
const optionFields: Partial<Record<Key, Field>> = {
  payable_at_sight: { box: [350, 60, 900, 60], fontSize: 10, minFontSize: 7, maxLines: 1 },
  acceptance_date: { box: [830, 575, 590, 52], fontSize: 9, minFontSize: 7, maxLines: 1 },
  bon_pour_aval: { box: [830, 645, 590, 52], fontSize: 9, minFontSize: 7, maxLines: 1 },
};
/** The options a paper asks for, refused (invalid_layout) when they do not belong to its kind. Absent means all off. */
export function paperOptions(paper: PrintPaper): PrintOptions {
  const o = paper.options ?? DEFAULT_PRINT_OPTIONS;
  if (paper.kind === 'cheque' ? o.acceptanceDate !== null || o.bonPourAval : o.crossed || o.payableAtSight) invalid();
  return o;
}
/** The layout with a default box added for each ticked option the bank layout does not place itself. */
export function withOptionFields(layout: InstrumentLayout, paper: PrintPaper): InstrumentLayout {
  const o = paperOptions(paper);
  const wanted: Key[] = [o.payableAtSight && 'payable_at_sight', o.acceptanceDate !== null && 'acceptance_date', o.bonPourAval && 'bon_pour_aval']
    .filter((k): k is Key => !!k);
  const missing = wanted.filter(k => !layout.fields[k]);
  return missing.length ? { ...layout, fields: { ...layout.fields, ...Object.fromEntries(missing.map(k => [k, optionFields[k]])) } } : layout;
}
const intersects = ([x, y, w, h]: Box, [a, b, c, d]: Box) => x < a + c && a < x + w && y < b + d && b < y + h;

function orientation(p: PrintProfile) {
  return (p.rotate + (p.feedEdge === 'short' ? 90 : 0)) % 360;
}
function formOffset(p: PrintProfile): [number, number] {
  // Printer arrows are in sheet axes. Rotate them back before checking against the physical leaf.
  switch (orientation(p)) {
    case 90: return [p.dy, -p.dx];
    case 180: return [-p.dx, -p.dy];
    case 270: return [-p.dy, p.dx];
    default: return [p.dx, p.dy];
  }
}
export function placeFields(layout: InstrumentLayout, profile: PrintProfile) {
  if (!InstrumentLayoutSchema.safeParse(layout).success || !PrintProfileSchema.safeParse(profile).success) invalid();
  const cheque = layout.kind === 'cheque';
  const required = cheque ? chequeKeys : lcnKeys;
  const allowed = new Set([...required, ...(cheque ? ['non_endossable', 'payable_at_sight']
    : ['drawee_name', 'drawee_address', 'drawee_branch', 'acceptance_date', 'bon_pour_aval'])]);
  const zones = cheque ? ['10'] : ['10', '14', '17'];
  if (required.some(key => !layout.fields[key]) || zones.some(zone => !layout.protectedZones[zone])) invalid();
  const [width, height] = formGeometry(layout.kind);
  const protectedBoxes = Object.values(layout.protectedZones);
  for (const [x, y, w, h] of protectedBoxes) if (x < 0 || y < 0 || x + w > width || y + h > height) invalid();
  if (Object.keys(profile.nudges).some(key => !layout.fields[key as Key]) ||
    (profile.nonEndossable && (!cheque || !layout.fields.non_endossable))) invalid();
  const [dx, dy] = formOffset(profile);
  const check = (box: Box) => {
    const [x, y, w, h] = box;
    if (x < 0 || y < 0 || x + w > width || y + h > height - 170 || protectedBoxes.some(z => intersects(box, z))) invalid();
  };
  return (Object.entries(layout.fields) as [Key, Field][]).map(([key, field]) => {
    const [x, y, w, h] = field.box;
    if (!allowed.has(key) || field.minFontSize > field.fontSize || (key === 'amount_words' && field.minFontSize < 7) ||
      (key.startsWith('drawer_') && field.fontSize > 9)) invalid();
    const [nx, ny] = profile.nudges[key] ?? [0, 0];
    const box: Box = [x + dx + nx, y + dy + ny, w, h];
    check(field.box); check(box);
    const left = field.line2X ?? x, right = field.line2Right ?? x + w;
    if (right <= left || ((field.line2X !== undefined || field.line2Right !== undefined) && key !== 'amount_words')) invalid();
    check([left, y, right - left, h]); check([left + dx + nx, box[1], right - left, h]);
    return { ...field, key, box, secondLeft: left + dx + nx, secondWidth: right - left };
  });
}
type Placed = ReturnType<typeof placeFields>[number];

function pageSetup(doc: Doc, kind: PrintPaper['kind'], p: PrintProfile) {
  const [w, h] = formGeometry(kind);
  const angle = orientation(p), quarter = angle === 90 || angle === 270;
  const page = p.sheet === 'a4' ? [2100, 2970] : [w, h];
  doc.addPage({ size: [pt(page[0]!), pt(page[1]!)], margin: 0 });
  if (p.sheet === 'exact') {
    // PDF page rotation preserves the exact physical MediaBox at all four feed orientations.
    (doc.page as unknown as { dictionary: { data: { Rotate: number } } }).dictionary.data.Rotate = angle;
    return;
  }
  const span = quarter ? h : w;
  const x = p.align === 'right' ? 2100 - span : p.align === 'centre' ? (2100 - span) / 2 : 0;
  switch (angle) {
    case 90: doc.transform(0, 1, -1, 0, pt(x + h), 0); break;
    case 180: doc.transform(-1, 0, 0, -1, pt(x + w), pt(h)); break;
    case 270: doc.transform(0, -1, 1, 0, pt(x), pt(w)); break;
    default: doc.transform(1, 0, 0, 1, pt(x), 0);
  }
}
function date(iso: string) { return iso.split('-').reverse().join('/'); }
function values(p: PrintPaper): Partial<Record<Key, string>> {
  const words = printableChequeWords(p.words, p.lang, p.arabicWordsConfirmed);
  const units = Math.floor(p.amountCentimes / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return {
    amount_digits: units + ',' + String(p.amountCentimes % 100).padStart(2, '0'), amount_words: words,
    payee: p.payee, place: p.place, date: date(p.issueDate), place_date: p.place + '  ' + date(p.issueDate),
    due_date: p.dueDate ? date(p.dueDate) : '', drawer_name: p.drawerName ?? '', drawer_address: p.drawerAddress ?? '',
    cause: p.cause ?? '', drawee_name: p.draweeName ?? '', drawee_address: p.draweeAddress ?? '', drawee_branch: p.draweeBranch ?? '',
    non_endossable: p.lang === 'ar' ? 'غير قابل للتظهير' : 'non endossable',
    // The three option texts exist only when ticked, so a layout field for an option that is off draws nothing.
    ...(p.options?.payableAtSight && { payable_at_sight: p.lang === 'ar' ? 'واجب الأداء عند الاطلاع' : 'payable à vue' }),
    ...(p.options?.acceptanceDate && { acceptance_date: (p.lang === 'ar' ? 'تاريخ القبول: ' : 'Accepté le ') + date(p.options.acceptanceDate) }),
    ...(p.options?.bonPourAval && { bon_pour_aval: p.lang === 'ar' ? 'صالح كضمان احتياطي' : 'bon pour aval' }),
  };
}
// « Barré »: two parallel oblique lines across the lower left of the face, clear of the text boxes of the generic BAM form.
// They are clipped to the printable area and never reach a protected zone (the magnetic band), whatever the offset.
const crossLines: [number, number, number, number][] = [[60, 615, 380, 355], [130, 615, 450, 355]];
function drawCrossing(doc: Doc, layout: InstrumentLayout, profile: PrintProfile) {
  const [w, h] = formGeometry(layout.kind), safeHeight = h - 170, [dx, dy] = formOffset(profile);
  doc.save().rect(0, 0, pt(w), pt(safeHeight)).clip();
  for (const [x, y, width, height] of Object.values(layout.protectedZones)) {
    doc.rect(0, 0, pt(w), pt(safeHeight)).rect(pt(x), pt(y), pt(width), pt(height)).clip('even-odd');
  }
  doc.lineWidth(0.8);
  for (const [x1, y1, x2, y2] of crossLines) doc.moveTo(pt(x1 + dx), pt(y1 + dy)).lineTo(pt(x2 + dx), pt(y2 + dy)).stroke();
  doc.restore();
}
function fit(doc: Doc, f: Placed, value: string) {
  const tokens = value.trim().split(/\s+/u);
  for (let size = f.fontSize; size >= f.minFontSize; size = Math.max(f.minFontSize, size - 0.5)) {
    doc.fontSize(size);
    const height = doc.currentLineHeight(true), lines: string[] = [];
    let line = '';
    const room = () => pt(lines.length ? f.secondWidth : f.box[2]);
    for (const token of tokens) {
      const proposed = line ? line + ' ' + token : token;
      if (line && textWidth(doc, proposed) > room()) { lines.push(line); line = token; }
      else line = proposed;
    }
    lines.push(line);
    if (lines.length <= f.maxLines && lines.length * height <= pt(f.box[3]) &&
      lines.every((s, i) => textWidth(doc, s) <= pt(i ? f.secondWidth : f.box[2]))) return { lines, height, size };
    if (size === f.minFontSize) break;
  }
  throw new Error(f.key === 'amount_words' ? 'words_too_long' : f.key === 'payee' ? 'payee_too_long' : 'print_field_too_long');
}
function drawField(doc: Doc, f: Placed, value: string, rtl: boolean) {
  doc.font(f.key === 'amount_digits' ? 'Courier' : 'Helvetica');
  const { lines, height, size } = fit(doc, f, value);
  // Courier's AFM ascender (629/1000 em) is shorter than its glyph bbox top (805/1000 em) and the ~750/1000 em
  // digit cap height of substituted monospace fonts. Shift Courier slightly downward inside the field box so
  // the top clip edge leaves ample headroom above the baseline while staying strictly inside f.box.
  const desiredTopPad = f.key === 'amount_digits' ? 0.25 * size : 0;
  lines.forEach((line, i) => {
    const x = pt(i ? f.secondLeft : f.box[0]), y = pt(f.box[1]) + height * i;
    const w = pt(i ? f.secondWidth : f.box[2]), measured = textWidth(doc, line);
    const clipH = Math.min(height + desiredTopPad, pt(f.box[3]) - i * height);
    const topPad = Math.min(desiredTopPad, Math.max(0, clipH - 0.85 * size));
    // Clip the glyph overhang too, including Arabic descenders and the scaled final em dash.
    doc.save().rect(x, y, w, clipH).clip();
    const right = rtl && f.key !== 'amount_digits';
    text(doc, line, right ? x + w - measured : x, y + topPad, { lineBreak: false });
    if (f.key === 'amount_words' && i === lines.length - 1) {
      doc.font('Helvetica');
      const fill = chequeWordFiller(Math.max(0, w - measured), s => doc.widthOfString(s));
      if (fill.text) doc.text(fill.text, right ? x : x + measured, y + topPad, { lineBreak: false, horizontalScaling: fill.horizontalScaling });
    }
    doc.restore();
  });
}
function specimen(doc: Doc, layout: InstrumentLayout, mode: Mode, lang: PrintPaper['lang']) {
  const [w, h] = formGeometry(layout.kind);
  const safeHeight = h - 170;
  doc.save().rect(0, 0, pt(w), pt(safeHeight)).clip();
  for (const [x, y, width, height] of Object.values(layout.protectedZones)) {
    if (y < safeHeight) {
      doc.rect(0, 0, pt(w), pt(safeHeight)).rect(pt(x), pt(y), pt(width), pt(Math.min(height, safeHeight - y))).clip('even-odd');
    }
  }
  doc.font('Helvetica').fontSize(8);
  text(doc, lang === 'ar' ? 'SPÉCIMEN — نموذج' : 'SPÉCIMEN', pt(40), pt(28), { lineBreak: false });
  doc.lineWidth(0.5);
  if (mode === 'scale') {
    const x = pt(80), y = pt(290);
    doc.rect(x, y, pt(1000), pt(200)).stroke();
    doc.moveTo(x, y + pt(100)).lineTo(x + pt(1000), y + pt(100)).stroke();
    for (let i = 1; i < 10; i++) doc.moveTo(x + pt(i * 100), y).lineTo(x + pt(i * 100), y + pt(200)).stroke();
    doc.text('100 mm', x, y - 11, { lineBreak: false });
  } else {
    // Three sides register the form on plain paper. The magnetic band stays completely clear.
    doc.moveTo(pt(10), pt(h - 185)).lineTo(pt(10), pt(12)).lineTo(pt(w - 10), pt(12)).lineTo(pt(w - 10), pt(h - 185)).stroke();
    for (const x of [10, w - 10]) for (const y of [12, h - 185]) {
      doc.moveTo(pt(x), pt(y + (y === 12 ? 20 : -20))).lineTo(pt(x), pt(y)).lineTo(pt(x + (x === 10 ? 20 : -20)), pt(y)).stroke();
    }
  }
  doc.restore();
}
export interface InstrumentPage { layout: InstrumentLayout; profile: PrintProfile; paper: PrintPaper; mode: Mode; deliveryId?: string }
export async function renderInstrumentPages(pages: InstrumentPage[]): Promise<Buffer> {
  if (!pages.length || pages.length > 25) invalid();
  // Each live snapshot carries a random delivery marker. Two otherwise identical physical
  // forms must have distinct receipt hashes, even when the bank numbers never appear on paper.
  const delivery = pages.map(page => page.deliveryId).filter(Boolean).join(' ');
  const doc = new PDFDocument({
    autoFirstPage: false, margin: 0, compress: false,
    info: { Title: 'Mosaid', CreationDate: new Date('2000-01-01T00:00:00Z'), ModDate: new Date('2000-01-01T00:00:00Z'),
      ...(delivery && { Subject: delivery }) }
  });
  // PDFKit finalizes ViewerPreferences itself in end().
  const pdf = doc as unknown as { _root: { data: { ViewerPreferences?: { data: Record<string, unknown> } } }; ref: (data: object) => { data: Record<string, unknown> } };
  const prefs = pdf._root.data.ViewerPreferences ??= pdf.ref({});
  prefs.data.PrintScaling = 'None';
  const chunks: Buffer[] = [];
  const complete = new Promise<Buffer>((resolve, reject) => { doc.on('data', b => chunks.push(b)); doc.on('error', reject); doc.on('end', () => resolve(Buffer.concat(chunks))); });
  for (const { layout, profile, paper, mode } of pages) {
    if (!PrintPaperSchema.safeParse(paper).success || layout.kind !== paper.kind) invalid();
    const options = paperOptions(paper), placed = withOptionFields(layout, paper);
    const fields = placeFields(placed, profile);
    pageSetup(doc, paper.kind, profile);
    if (mode !== 'live') specimen(doc, layout, mode, paper.lang);
    if (mode === 'scale') continue;
    const data = values(paper);
    for (const f of fields) {
      if (f.key === 'non_endossable' && !profile.nonEndossable) continue;
      const v = data[f.key];
      if (v) drawField(doc, f, v, paper.lang === 'ar');
    }
    if (options.crossed) drawCrossing(doc, layout, profile);
  }
  doc.end();
  return complete;
}
export const renderInstrument = (layout: InstrumentLayout, profile: PrintProfile, paper: PrintPaper, mode: Mode) =>
  renderInstrumentPages([{ layout, profile, paper, mode }]);
