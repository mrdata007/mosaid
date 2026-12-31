import PDFDocument from 'pdfkit';
import { heightOf, text, textWidth } from '../pdf/arabic.js';
import { LETTERHEAD_SAFE, useLetterhead, type Letterhead } from '../pdf/letterhead.js';
import { display, localDate, type Lang } from './columns.js';
import { disclaimer, type Report, type ReportName as Fixed } from './reports.js';

type ReportName = Fixed | 'assistant';

export interface Stamp {
  company: string;
  ice: string | null;
  taxId: string | null;
  rc: string | null;
  who: string;
  when: Date;
  today: string;
}

/** 1605: the reports printed on the company's letterhead: the one it hands to a customer (portrait). */
export const onLetterhead = (name: ReportName): boolean => name === 'customer_statement';

export async function reportPdf(report: Report, name: ReportName, lang: Lang, stamp: Stamp, letterhead: Letterhead | null = null): Promise<Buffer> {
  const landscape = name.startsWith('aged_');
  const doc = new PDFDocument({
    size: landscape ? [841.89, 595.28] : 'A4',
    margin: 0,
    bufferPages: true,
    info: { Title: report.title, Author: stamp.who },
  });
  const chunks: Buffer[] = [];
  const bytes = new Promise<Buffer>((resolve, reject) => {
    doc
      .on('data', (b) => chunks.push(b))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
  const lh = onLetterhead(name) ? letterhead : null;
  useLetterhead(doc, lh, null, lang);
  const margin = lh ? 40 : 26,
    top = lh ? LETTERHEAD_SAFE.top : margin,
    width = doc.page.width - 2 * margin,
    bottom = doc.page.height - (lh ? LETTERHEAD_SAFE.bottom + 4 : 48);
  const rtl = lang === 'ar',
    align = rtl ? 'right' : 'left';
  let y: number = top;
  const columns = rtl ? [...report.columns].reverse() : report.columns;
  const weights = columns.map((c) => (c.id === 'partnerName' ? 2.9 : c.type === 'text' || c.type === 'enum' ? 1.5 : 1));
  const cells = (row: Record<string, unknown>) => columns.map((c) => display(c.get(row, lang), c.type));
  const body = [...report.rows, ...report.footerRows].map(cells);
  // A document number must never wrap (FA-2026-0048 -> FA-2026-004 / 8): a `code` column is at least as wide as its
  // longest value (bold, to be safe). The other columns share what is left, by weight.
  doc.font('Helvetica-Bold').fontSize(8);
  const minimum = columns.map((c, i) =>
    c.type === 'code' ? Math.max(textWidth(doc, c[lang]), ...body.map((r) => textWidth(doc, r[i] ?? ''))) + 9 : 0,
  );
  const widths = weights.map(() => 0);
  const fixed = new Set<number>();
  for (let again = true; again; ) {
    again = false;
    const rest = width - [...fixed].reduce((a, i) => a + minimum[i]!, 0);
    const sum = weights.reduce((a, w, i) => a + (fixed.has(i) ? 0 : w), 0);
    weights.forEach((w, i) => {
      if (fixed.has(i)) return;
      if (minimum[i]! > (w * rest) / sum) {
        fixed.add(i);
        again = true;
      }
    });
  }
  const rest = width - [...fixed].reduce((a, i) => a + minimum[i]!, 0);
  const free = weights.reduce((a, w, i) => a + (fixed.has(i) ? 0 : w), 0);
  weights.forEach((w, i) => (widths[i] = fixed.has(i) ? minimum[i]! : (w * rest) / free));
  function line(s: string, size: number, bold = false) {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const opts = { width, align } as const;
    const h = heightOf(doc, s, opts);
    text(doc, s, margin, y, opts);
    y += h + 3;
  }
  function drawRow(values: string[], bold: boolean) {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const h = Math.max(12, ...values.map((v, i) => heightOf(doc, v, { width: widths[i]! - 5 }))) + 6;
    if (y + h > bottom) {
      doc.addPage();
      header();
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    }
    let x = margin;
    values.forEach((v, i) => {
      text(doc, v, x + 2, y + 2, { width: widths[i]! - 5, align: columns[i]!.type === 'money' ? 'right' : align });
      x += widths[i]!;
    });
    y += h;
    doc
      .moveTo(margin, y)
      .lineTo(margin + width, y)
      .stroke('#dddddd');
  }
  function header() {
    y = top;
    if (!lh) {
      line(stamp.company, 12, true);
      line('ICE ' + (stamp.ice ?? '—') + '    IF ' + (stamp.taxId ?? '—') + '    RC ' + (stamp.rc ?? '—'), 8);
    }
    line(report.title, 15, true);
    line(report.period, 10);
    const date = localDate(stamp.when.toISOString(), true);
    line(rtl ? 'أُنشئ في ' + date + ' من طرف ' + stamp.who : 'Généré le ' + date + ' par ' + stamp.who, 8);
    y += 5;
    drawRow(
      columns.map((c) => c[lang]),
      true,
    );
  }
  header();
  body.forEach((values, n) => drawRow(values, n >= report.rows.length ? true : false));
  if (report.notes?.length) {
    y += 6;
    for (const note of report.notes) {
      doc.font('Helvetica').fontSize(8);
      const h = heightOf(doc, note, { width, align });
      if (y + h + 3 > bottom) {
        doc.addPage();
        header();
      }
      line(note, 8);
    }
  }
  const { count } = doc.bufferedPageRange();
  for (let n = 0; n < count; n++) {
    doc.switchToPage(n);
    doc.font('Helvetica').fontSize(8);
    if (name === 'tax_report') text(doc, disclaimer[lang], margin, bottom + 8, { width: width - 75, align });
    text(doc, rtl ? 'صفحة' : 'Page', margin + width - 72, bottom + 8, { width: 36, align: 'right' });
    text(doc, n + 1 + ' / ' + count, margin + width - 32, bottom + 8, { width: 32, align: 'right' });
  }
  doc.end();
  return bytes;
}
