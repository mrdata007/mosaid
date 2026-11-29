import PDFDocument from 'pdfkit';
import { heightOf, text } from '../pdf/arabic.js';
import { display, localDate, type Lang } from './columns.js';
import { disclaimer, type Report, type ReportName } from './reports.js';

export interface Stamp {
  company: string;
  ice: string | null;
  taxId: string | null;
  rc: string | null;
  who: string;
  when: Date;
  today: string;
}

export async function reportPdf(report: Report, name: ReportName, lang: Lang, stamp: Stamp): Promise<Buffer> {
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
  const margin = 26,
    width = doc.page.width - 2 * margin,
    bottom = doc.page.height - 48;
  const rtl = lang === 'ar',
    align = rtl ? 'right' : 'left';
  let y = margin;
  const columns = rtl ? [...report.columns].reverse() : report.columns;
  const weights = columns.map((c) => (c.id === 'partnerName' ? 2.9 : c.type === 'text' || c.type === 'enum' ? 1.5 : 1));
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w * width) / sum);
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
    y = margin;
    line(stamp.company, 12, true);
    line('ICE ' + (stamp.ice ?? '—') + '    IF ' + (stamp.taxId ?? '—') + '    RC ' + (stamp.rc ?? '—'), 8);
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
  for (const row of report.rows)
    drawRow(
      columns.map((c) => display(c.get(row, lang), c.type)),
      false,
    );
  for (const row of report.footerRows)
    drawRow(
      columns.map((c) => display(c.get(row, lang), c.type)),
      true,
    );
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
