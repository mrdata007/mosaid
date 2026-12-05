// Makes the three made-up supplier price lists (samples/*.pdf) from cases.ts. Run once: `npx tsx tools/calc-ai-eval/make-samples.ts`.
import { createWriteStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { PRICES_CASES } from './cases.js';

for (const c of PRICES_CASES) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: c.supplier, CreationDate: new Date(0) } });
  doc.pipe(createWriteStream(fileURLToPath(new URL(`./samples/${c.file}`, import.meta.url))));
  const perPage = Math.ceil(c.rows.length / c.pages);
  for (let p = 0; p < c.pages; p++) {
    if (p > 0) doc.addPage();
    doc.fontSize(16).text(c.supplier, { align: 'left' });
    doc.fontSize(10).text(`Liste de prix - décembre 2026 - prix unitaires HT en DH - page ${p + 1}/${c.pages}`);
    doc.moveDown();
    let y = doc.y;
    doc.fontSize(9).text('Réf.', 40, y).text('Désignation', 100, y).text('Unité', 340, y).text('Prix HT', 400, y).text('TVA', 480, y);
    y += 18;
    for (const r of c.rows.slice(p * perPage, (p + 1) * perPage)) {
      doc.text(r.ref ?? '', 40, y).text(r.designation, 100, y, { width: 230 }).text(r.unit, 340, y).text(r.price, 400, y).text(r.vat ?? '', 480, y);
      y += 24;
    }
  }
  doc.end();
}
