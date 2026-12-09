// Calculateur de devis phase 2b: the owner's INTERNAL calculation sheet (fiche de calcul): the costs, rates, margins and
// indicators of one calculation, section by section and line by line. For calc.price holders only. It is answered by
// the route and NEVER stored: no file row, no Drive document, never attached to the quote, never on the portal, never
// reachable by a connector (the route is refused on an AI channel by the ops it reads). Every page says it is internal.
// Read through existing ops only (calc.get, calc.quote_preview, calc_settings.get): this file draws what they answered
// and formats it (centimes -> "1 234,56", basis points -> "12,5 %"); the indicators come from calc.quote_preview.
// FR, or AR laid out right to left (same layout rules as calc-annex.ts).
import type { CalcEstimate } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { heightOf, text as arText } from './arabic.js';
import { CURRENCY_LABEL, money, qtyFr, type PdfParty } from './render.js';

export type SheetLang = 'fr' | 'ar';

export interface SheetIndicators {
  /** The price the quote will say / says (HT). */
  htCentimes: number;
  marginBp: number | null;
  markupBp: number | null;
  belowMinimumMargin: boolean;
}
export interface SheetDoc {
  lang: SheetLang;
  company: PdfParty | null;
  estimate: CalcEstimate;
  indicators: SheetIndicators | null;
  minMarginBp: number | null;
  /** Edition date (the sheet is a print of the moment: not stored, so the bytes need not be stable). */
  editedAt: Date;
}

const NONE = '—';
const pct = (bp: number | null) => (bp === null ? NONE : `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',')} %`);
const dh = (c: number | null) => (c === null ? NONE : money(c));
const frDate = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;

export const SHEET_WORDS = {
  fr: {
    banner: 'FICHE INTERNE — ne jamais communiquer au client',
    title: 'Fiche de calcul',
    version: 'Version',
    customer: 'Client',
    quote: 'Devis',
    noQuote: 'pas encore de devis',
    edited: 'Édité le',
    indicators: 'Indicateurs',
    cost: 'Coût total',
    price: 'Prix HT du devis',
    margin: 'Marge',
    marginPct: 'Marge (% du prix)',
    markupPct: 'Majoration (% du coût)',
    mode: 'Méthode',
    mode_margin: 'Marge sur le prix de vente',
    mode_markup: 'Majoration sur le coût',
    rate: 'Taux global',
    discount: 'Remise',
    target: 'Prix demandé',
    rounding: 'Arrondi',
    minMargin: 'Marge minimum',
    belowMin: 'Sous la marge minimum',
    keyUnit: 'Prix par unité clé',
    section: 'Section',
    designation: 'Désignation',
    qty: 'Qté',
    unit: 'Unité',
    unitCost: 'Coût unit.',
    costCol: 'Coût',
    rateCol: 'Taux',
    priceCol: 'Prix',
    sectionMode: { lines: 'lignes', per_unit: 'au prix unitaire' },
    customerMode: { detail: 'détail', one_line: 'une ligne', merged: 'masquée, répartie' },
    toFix: 'à corriger',
    costMissing: 'coût manquant',
    variables: 'Mesures',
    total: 'Total',
    page: 'page',
  },
  ar: {
    banner: 'وثيقة داخلية — لا تُسلَّم للعميل',
    title: 'ورقة الحساب',
    version: 'النسخة',
    customer: 'الزبون',
    quote: 'عرض الأثمان',
    noQuote: 'لا يوجد عرض أثمان بعد',
    edited: 'حُرّرت في',
    indicators: 'المؤشرات',
    cost: 'التكلفة الإجمالية',
    price: 'ثمن عرض الأثمان دون ضريبة',
    margin: 'الهامش',
    marginPct: 'الهامش (% من الثمن)',
    markupPct: 'الزيادة (% من التكلفة)',
    mode: 'الطريقة',
    mode_margin: 'الهامش على ثمن البيع',
    mode_markup: 'الزيادة على التكلفة',
    rate: 'النسبة العامة',
    discount: 'التخفيض',
    target: 'الثمن المطلوب',
    rounding: 'التقريب',
    minMargin: 'الحد الأدنى للهامش',
    belowMin: 'تحت الحد الأدنى للهامش',
    keyUnit: 'الثمن لكل وحدة رئيسية',
    section: 'القسم',
    designation: 'البيان',
    qty: 'الكمية',
    unit: 'الوحدة',
    unitCost: 'تكلفة الوحدة',
    costCol: 'التكلفة',
    rateCol: 'النسبة',
    priceCol: 'الثمن',
    sectionMode: { lines: 'أسطر', per_unit: 'بثمن الوحدة' },
    customerMode: { detail: 'تفصيل', one_line: 'سطر واحد', merged: 'مخفي، موزّع' },
    toFix: 'للتصحيح',
    costMissing: 'التكلفة ناقصة',
    variables: 'القياسات',
    total: 'المجموع',
    page: 'صفحة',
  },
} as const;

export function sheetFileName(d: Pick<SheetDoc, 'lang' | 'estimate'>): string {
  const base = d.lang === 'ar' ? SHEET_WORDS.ar.title : SHEET_WORDS.fr.title;
  const clean = d.estimate.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${base} - ${clean || d.estimate.id.slice(0, 8)} (interne).pdf`;
}

export function renderSheet(d: SheetDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const w = SHEET_WORDS[d.lang];
    const rtl = d.lang === 'ar';
    const e = d.estimate;
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      compress: false,
      bufferPages: true,
      info: { Title: `${w.title} - ${e.title}`, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: d.editedAt },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const L = 40;
    const R = W - 40;
    const USABLE = R - L;
    const BOTTOM = H - 60;
    const edge = (offset: number, bw: number) => (rtl ? R - offset - bw : L + offset);
    const startAlign = rtl ? 'right' : 'left';
    const endAlign = rtl ? 'left' : 'right';

    // ---- banner, title, who / what ----------------------------------------------------------------------------------
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#cc0000');
    arText(doc, w.banner, L, 36, { width: USABLE, align: 'center' });
    doc.fillColor('#000000');
    let y = doc.y + 8;
    doc.font('Helvetica-Bold').fontSize(15);
    arText(doc, `${w.title} — ${e.title}`, edge(0, USABLE), y, { width: USABLE, align: startAlign });
    y = doc.y + 4;
    doc.font('Helvetica').fontSize(9);
    const who: string[] = [];
    if (d.company) who.push(d.company.name);
    who.push(`${w.version} ${e.version}`);
    if (e.customerName) who.push(`${w.customer} : ${e.customerName}`);
    who.push(e.quoteNumber ? `${w.quote} : ${e.quoteNumber}` : `${w.quote} : ${w.noQuote}`);
    who.push(`${w.edited} ${frDate(d.editedAt)}`);
    arText(doc, who.join('   |   '), edge(0, USABLE), y, { width: USABLE, align: startAlign });
    y = doc.y + 10;

    const ensure = (h: number): boolean => {
      if (y + h <= BOTTOM) return false;
      doc.addPage();
      y = 40;
      return true;
    };

    // ---- indicators -------------------------------------------------------------------------------------------------
    doc.font('Helvetica-Bold').fontSize(11);
    arText(doc, w.indicators, edge(0, USABLE), y, { width: USABLE, align: startAlign });
    y = doc.y + 4;
    const ind = d.indicators;
    const cost = e.costCentimes;
    const price = ind?.htCentimes ?? e.quoteHtCentimes ?? e.priceCentimes;
    const marginDh = price !== null && cost !== null ? price - cost : null;
    const keyPrice =
      e.keyUnit && price !== null && e.published[e.keyUnit.from] !== undefined && Number(e.published[e.keyUnit.from]) > 0
        ? `${money(Math.round(price / Number(e.published[e.keyUnit.from])))} ${CURRENCY_LABEL} / ${e.keyUnit.unit}`
        : null;
    const facts: [string, string][] = [
      [w.cost, `${dh(cost)} ${CURRENCY_LABEL}`],
      [w.price, `${dh(price)} ${CURRENCY_LABEL}`],
      [w.margin, `${dh(marginDh)} ${CURRENCY_LABEL}`],
      [w.marginPct, pct(ind?.marginBp ?? null)],
      [w.markupPct, pct(ind?.markupBp ?? null)],
      [w.mode, w[e.pricingMode === 'markup' ? 'mode_markup' : 'mode_margin']],
      [w.rate, pct(e.rateBp)],
      [w.discount, pct(e.discountBp)],
    ];
    if (e.targetHtCentimes !== null) facts.push([w.target, `${dh(e.targetHtCentimes)} ${CURRENCY_LABEL}`]);
    if (e.priceRounding > 0) facts.push([w.rounding, `${e.priceRounding} ${CURRENCY_LABEL}`]);
    if (d.minMarginBp !== null) facts.push([w.minMargin, pct(d.minMarginBp)]);
    if (ind?.belowMinimumMargin) facts.push([w.belowMin, '!']);
    if (keyPrice) facts.push([w.keyUnit, keyPrice]);
    const colW = USABLE / 2;
    const labelW = colW * 0.48;
    const valueW = colW * 0.52;
    for (let i = 0; i < facts.length; i += 2) {
      let rowH = 15;
      for (let j = 0; j < 2; j++) {
        const f = facts[i + j];
        if (!f) continue;
        doc.font('Helvetica').fontSize(9);
        const lh = heightOf(doc, f[0], { width: labelW - 6 });
        doc.font('Helvetica-Bold').fontSize(9);
        const vh = heightOf(doc, f[1], { width: valueW - 8 });
        rowH = Math.max(rowH, Math.max(lh, vh) + 4);
      }
      ensure(rowH);
      const rowTop = y;
      for (let j = 0; j < 2; j++) {
        const f = facts[i + j];
        if (!f) continue;
        const x0 = j * colW;
        doc.font('Helvetica').fontSize(9);
        arText(doc, f[0], edge(x0, labelW), rowTop, { width: labelW - 6, align: startAlign });
        doc.font('Helvetica-Bold');
        arText(doc, f[1], edge(x0 + labelW, valueW - 8), rowTop, { width: valueW - 8, align: endAlign });
      }
      y = rowTop + rowH;
    }
    y += 6;

    // ---- the table ---------------------------------------------------------------------------------------------------
    const widths = [185, 55, 38, 65, 65, 40, USABLE - 448];
    const offsets = widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b, 0));
    const xs = widths.map((bw, i) => edge(offsets[i]!, bw));
    const head = [w.designation, w.qty, w.unit, w.unitCost, w.costCol, w.rateCol, w.priceCol];
    const alignOf = (i: number): 'left' | 'right' => (i <= 0 ? startAlign : endAlign);
    const tableHead = () => {
      doc.font('Helvetica-Bold').fontSize(8.5);
      head.forEach((h, i) => arText(doc, h, xs[i]!, y, { width: widths[i]!, align: alignOf(i) }));
      y += 15;
      doc.moveTo(L, y - 3).lineTo(R, y - 3).stroke('#999999');
    };
    ensure(40);
    tableHead();
    const row = (cells: string[], bold: boolean, size = 8.5) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      const h = Math.max(14, heightOf(doc, cells[0] ?? '', { width: widths[0]! }) + 3);
      if (ensure(h)) tableHead();
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      cells.forEach((c, i) => arText(doc, c, xs[i]!, y, { width: widths[i]!, align: alignOf(i) }));
      y += h;
    };

    const sections = [...e.sections].sort((a, b) => a.position - b.position);
    for (const s of sections) {
      const label = `${s.priceNo ? `${s.priceNo} ` : ''}${s.title}  (${w.sectionMode[s.mode]}, ${w.customerMode[s.customerMode]})`;
      y += 3;
      if (s.mode === 'per_unit') {
        row([label, s.qty === null ? NONE : qtyFr(s.qty), s.unit ?? NONE, dh(s.unitCostCentimes), dh(s.costCentimes), pct(s.rateBp), dh(s.priceCentimes)], true);
      } else {
        row([label, '', '', '', dh(s.costCentimes), pct(s.rateBp), dh(s.priceCentimes)], true);
      }
      for (const l of e.lines.filter((x) => x.sectionId === s.id).sort((a, b) => a.position - b.position)) {
        const flags = [l.state === 'error' ? w.toFix : null, l.costMissing ? w.costMissing : null].filter(Boolean).join(', ');
        const qty = l.kind === 'percent' ? pct(l.percentBp) : l.qty === null ? NONE : qtyFr(l.qty);
        row(
          [flags ? `${l.label}  [${flags}]` : l.label, qty, l.unit ?? NONE, dh(l.unitCostCentimes), dh(l.costCentimes), pct(l.rateBp), dh(l.priceCentimes)],
          false,
        );
      }
    }
    doc.moveTo(L, y + 2).lineTo(R, y + 2).stroke('#999999');
    y += 8;
    row([w.total, '', '', '', dh(e.costCentimes), '', dh(e.priceCentimes)], true, 9);

    // ---- the measures -----------------------------------------------------------------------------------------------
    if (e.variables.length > 0) {
      y += 10;
      ensure(40);
      doc.font('Helvetica-Bold').fontSize(11);
      arText(doc, w.variables, edge(0, USABLE), y, { width: USABLE, align: startAlign });
      y = doc.y + 4;
      for (const v of [...e.variables].sort((a, b) => a.position - b.position)) {
        ensure(14);
        doc.font('Helvetica').fontSize(8.5);
        const name = rtl ? v.labelAr || v.labelFr : v.labelFr || v.labelAr;
        arText(doc, name, edge(0, 300), y, { width: 300, align: startAlign });
        arText(doc, `${v.value === null ? NONE : qtyFr(v.value)} ${v.unit ?? ''}`.trim(), edge(300, USABLE - 300), y, { width: USABLE - 300, align: endAlign });
        y += 14;
      }
    }

    // ---- every page: the internal mark at the foot ------------------------------------------------------------------
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor('#cc0000');
      arText(doc, `${w.banner} — ${w.page} ${i - range.start + 1} / ${range.count}`, L, H - 40, { width: USABLE, align: 'center', lineBreak: false });
      doc.fillColor('#000000');
    }
    doc.end();
  });
}
