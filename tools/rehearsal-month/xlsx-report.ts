// Gate #7 Simulated-Month VAT Recount — Live-Formula OOXML (.xlsx) Report Builder.
// Reuses the repository's existing ZIP builder (api/src/export/zip.ts) — zero external npm dependencies.
// Generates 4 sheets with live Excel formulas (SUM, SUMIF, SUMIFS, ROUND, MAX, IF, COUNTIF)
// and an Ali / accountant sign-off block.

import { zip } from '../../api/src/export/zip.js';
import {
  roundHalfAwayFromZero,
  type MosaidVatActuals,
  type RehearsalRecount,
  type VatComparisonResult,
} from './recount.js';
import type { RehearsalScenario } from './scenario.js';

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_SPREADSHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const XML_INVALID =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function escXml(s: string): string {
  return s
    .replace(XML_INVALID, '')
    .slice(0, 32_767)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function colLetters(index0: number): string {
  let n = index0 + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Convert integer centimes to exact Western decimal DH string (e.g. 12345 -> "123.45"). */
function centimesToDhNumber(centimes: number): number {
  return Number((centimes / 100).toFixed(2));
}

function dhLiteral(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(centimes);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

// Style indices in xl/styles.xml:
// 0: normal text
// 1: bold table header (dark slate fill, white bold text)
// 2: title banner (bold 14pt)
// 3: section header (bold 11pt, light blue fill)
// 4: money (#,##0.00)
// 5: bold money (#,##0.00, light gray fill)
// 6: percent (0.00%)
// 7: quantity (0.###)
// 8: status OK (bold green text)
// 9: bold label (light gray fill)
// 10: text code (@, preserves leading zeros like ICE)
const STYLES_XML =
  XML_HEAD +
  `<styleSheet xmlns="${NS_MAIN}">` +
  `<numFmts count="3">` +
  `<numFmt numFmtId="164" formatCode="#,##0.00"/>` +
  `<numFmt numFmtId="165" formatCode="0.00%"/>` +
  `<numFmt numFmtId="166" formatCode="0.###"/>` +
  `</numFmts>` +
  `<fonts count="5">` +
  `<font><sz val="10"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="14"/><color rgb="FF1E293B"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="10"/><color rgb="FF15803D"/><name val="Calibri"/></font>` +
  `</fonts>` +
  `<fills count="5">` +
  `<fill><patternFill patternType="none"/></fill>` +
  `<fill><patternFill patternType="gray125"/></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>` +
  `</fills>` +
  `<borders count="2">` +
  `<border><left/><right/><top/><bottom/><diagonal/></border>` +
  `<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>` +
  `</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="11">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` + // 0 normal
  `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` + // 1 table header
  `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>` + // 2 title
  `<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` + // 3 section header
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>` + // 4 money
  `<xf numFmtId="164" fontId="3" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>` + // 5 bold money
  `<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>` + // 6 percent
  `<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>` + // 7 qty
  `<xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` + // 8 status OK
  `<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` + // 9 bold label
  `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` + // 10 text code
  `</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `</styleSheet>`;

type CellSpec =
  | { readonly kind: 'text'; readonly v: string; readonly style?: number }
  | { readonly kind: 'num'; readonly v: number; readonly style?: number }
  | { readonly kind: 'formula'; readonly f: string; readonly cached?: number | string; readonly style?: number }
  | null;

interface BuiltSheet {
  readonly name: string;
  readonly widths: readonly number[];
  readonly freezeRow?: number;
  readonly rows: readonly (readonly CellSpec[])[];
}

const tCell = (v: string, style = 0): CellSpec => ({ kind: 'text', v, style });
const nCell = (v: number, style = 0): CellSpec => ({ kind: 'num', v, style });
const mCell = (centimes: number, style = 4): CellSpec => ({ kind: 'num', v: centimesToDhNumber(centimes), style });
const fCell = (f: string, cached?: number | string, style = 4): CellSpec =>
  cached !== undefined ? { kind: 'formula', f, cached, style } : { kind: 'formula', f, style };

function renderSheetXml(sheet: BuiltSheet, selected: boolean): string {
  const maxCols = Math.max(sheet.widths.length, ...sheet.rows.map((r) => r.length), 1);
  const lastRef = `${colLetters(maxCols - 1)}${Math.max(sheet.rows.length, 1)}`;
  const parts: string[] = [
    XML_HEAD,
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`,
    `<dimension ref="A1:${lastRef}"/>`,
    `<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}>`,
  ];
  if (sheet.freezeRow && sheet.freezeRow > 0) {
    parts.push(`<pane ySplit="${sheet.freezeRow}" topLeftCell="A${sheet.freezeRow + 1}" activePane="bottomLeft" state="frozen"/>`);
  }
  parts.push(`</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/>`);
  parts.push('<cols>');
  for (let i = 0; i < maxCols; i++) {
    const w = sheet.widths[i] ?? 16;
    parts.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
  }
  parts.push('</cols><sheetData>');

  sheet.rows.forEach((row, rIdx) => {
    const rNum = rIdx + 1;
    const cells: string[] = [];
    row.forEach((cell, cIdx) => {
      if (!cell) return;
      const ref = `${colLetters(cIdx)}${rNum}`;
      const s = cell.style ? ` s="${cell.style}"` : '';
      if (cell.kind === 'text') {
        cells.push(`<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escXml(cell.v)}</t></is></c>`);
      } else if (cell.kind === 'num') {
        cells.push(`<c r="${ref}"${s}><v>${cell.v}</v></c>`);
      } else {
        const isStr = typeof cell.cached === 'string';
        const typeAttr = isStr ? ' t="str"' : '';
        const cachedXml = cell.cached !== undefined ? `<v>${isStr ? escXml(cell.cached) : cell.cached}</v>` : '';
        cells.push(`<c r="${ref}"${s}${typeAttr}><f>${escXml(cell.f)}</f>${cachedXml}</c>`);
      }
    });
    if (cells.length > 0) {
      parts.push(`<row r="${rNum}">${cells.join('')}</row>`);
    }
  });

  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

function relationshipsXml(links: readonly [string, string][]): string {
  return (
    XML_HEAD +
    `<Relationships xmlns="${NS_PKG_REL}">` +
    links.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/${type}" Target="${target}"/>`).join('') +
    '</Relationships>'
  );
}

export interface RehearsalXlsxInput {
  readonly scenario: RehearsalScenario;
  readonly expected: RehearsalRecount;
  readonly actual: MosaidVatActuals;
  readonly comparison: VatComparisonResult;
  readonly generatedAtIso: string;
  readonly payrollRunNumber?: string | null;
}

/**
 * Build the 4-sheet live-formula .xlsx recount workbook:
 *   1. Synthese_TVA (reconciliation vs Mosaid with =0 diff checks + Ali/accountant signature block)
 *   2. Ventes_TTC_TVA
 *   3. Achats_Depenses_TVA
 *   4. Encaissements_Decaissements
 */
export async function buildRehearsalXlsx(input: RehearsalXlsxInput): Promise<Buffer> {
  const { scenario, expected, actual, comparison, generatedAtIso } = input;
  const customerName = new Map(scenario.customers.map((c) => [c.key, c.name]));
  const supplierName = new Map(scenario.suppliers.map((s) => [s.key, s.name]));

  // ---- Sheet 2: Ventes_TTC_TVA ----
  const salesRows: (readonly CellSpec[])[] = [
    [
      tCell('Document', 1),
      tCell('Type', 1),
      tCell('Date', 1),
      tCell('Client', 1),
      tCell('Statut', 1),
      tCell('Ligne / Description', 1),
      tCell('Qte', 1),
      tCell('PU Liste HT (DH)', 1),
      tCell('Remise', 1),
      tCell('Base HT (DH)', 1),
      tCell('Taux TVA', 1),
      tCell('TVA (DH)', 1),
      tCell('Total TTC (DH)', 1),
      tCell('Inclus TVA', 1),
    ],
  ];

  for (const doc of expected.salesDocuments) {
    const sign = doc.kind === 'credit_note' ? -1 : 1;
    const typeLabel =
      doc.status === 'draft'
        ? 'Brouillon'
        : doc.kind === 'credit_note'
          ? doc.returnTo === 'stock'
            ? 'Avoir (retour stock)'
            : 'Avoir (commercial)'
          : 'Facture';
    const included = doc.status === 'posted' && doc.date >= scenario.period.from && doc.date <= scenario.period.to ? 'Oui' : 'Non';

    for (const line of doc.lines) {
      const r = salesRows.length + 1;
      const puBasis = line.listPriceCentimes ?? line.unitPriceCentimes;
      const discRatio = line.discountBp ? line.discountBp / 10_000 : 0;
      const signedQty = sign * line.qty;
      const signedHt = sign * line.htCentimes;
      const signedVat = sign * line.vatCentimes;
      const signedTtc = sign * line.ttcCentimes;
      const signedAdj = sign * line.perRateAdjCentimes;
      const adjSuffix =
        signedAdj > 0 ? `+${dhLiteral(signedAdj)}` : signedAdj < 0 ? `-${dhLiteral(Math.abs(signedAdj))}` : '';

      salesRows.push([
        tCell(doc.key),
        tCell(typeLabel),
        tCell(doc.date),
        tCell(customerName.get(doc.customerKey) ?? doc.customerKey),
        tCell(doc.status === 'posted' ? 'Validée' : 'Brouillon'),
        tCell(line.description),
        nCell(signedQty, 7),
        mCell(puBasis, 4),
        nCell(discRatio, 6),
        fCell(`ROUND(G${r}*H${r}*(1-I${r}),2)`, centimesToDhNumber(signedHt), 4),
        nCell(line.vatRateBp / 10_000, 6),
        fCell(`ROUND(J${r}*K${r},2)${adjSuffix}`, centimesToDhNumber(signedVat), 4),
        fCell(`J${r}+L${r}`, centimesToDhNumber(signedTtc), 4),
        tCell(included),
      ]);
    }
  }

  // Add customer opening item(s) clearly marked excluded from VAT.
  for (const op of scenario.openingItems.filter((o) => o.side === 'customer')) {
    salesRows.push([
      tCell(op.reference),
      tCell('Ouverture (kind=opening)'),
      tCell(op.date),
      tCell(customerName.get(op.partnerKey as 'C1' | 'C2') ?? op.partnerKey),
      tCell('Ouverture'),
      tCell('Solde ouverture antérieur — 0 TVA'),
      nCell(1, 7),
      mCell(0, 4),
      nCell(0, 6),
      mCell(0, 4),
      nCell(0, 6),
      mCell(0, 4),
      mCell(op.amountCentimes, 4),
      tCell('Non'),
    ]);
  }

  const salesLastDataRow = salesRows.length;
  const salesTotalRow = salesLastDataRow + 1;
  const debitSalesHtTotal = Object.values(expected.debitSummary.collectedByRate).reduce((s, r) => s + r.baseHtCentimes, 0);
  const debitSalesVatTotal = expected.debitSummary.collectedTotalCentimes;
  salesRows.push([
    tCell('TOTAL VENTES SOUMISES TVA (MAR 2026)', 9),
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    fCell(`SUMIF(N2:N${salesLastDataRow},"Oui",J2:J${salesLastDataRow})`, centimesToDhNumber(debitSalesHtTotal), 5),
    null,
    fCell(`SUMIF(N2:N${salesLastDataRow},"Oui",L2:L${salesLastDataRow})`, centimesToDhNumber(debitSalesVatTotal), 5),
    fCell(`SUMIF(N2:N${salesLastDataRow},"Oui",M2:M${salesLastDataRow})`, centimesToDhNumber(debitSalesHtTotal + debitSalesVatTotal), 5),
    tCell('Oui', 9),
  ]);

  const salesSheet: BuiltSheet = {
    name: 'Ventes_TTC_TVA',
    widths: [14, 22, 12, 30, 12, 38, 9, 16, 10, 15, 11, 14, 15, 12],
    freezeRow: 1,
    rows: salesRows,
  };

  // ---- Sheet 3: Achats_Depenses_TVA ----
  const purchRows: (readonly CellSpec[])[] = [
    [
      tCell('Document', 1),
      tCell('Type', 1),
      tCell('Date', 1),
      tCell('Fournisseur', 1),
      tCell('Réf. Fournisseur', 1),
      tCell('Description', 1),
      tCell('Base HT (DH)', 1),
      tCell('Taux TVA', 1),
      tCell('TVA (DH)', 1),
      tCell('Total TTC (DH)', 1),
      tCell('Règlement mars', 1),
      tCell('Inclus TVA Débits', 1),
    ],
  ];

  const billSpecMap = new Map(scenario.supplierBills.map((b) => [b.key, b]));
  for (const p of expected.purchaseDocuments) {
    const r = purchRows.length + 1;
    const billSpec = p.source === 'supplier_invoice' ? billSpecMap.get(p.key as 'BILL-1') : undefined;
    const payLabel =
      p.source === 'expense'
        ? 'Espèces (payée)'
        : !billSpec?.payment
          ? 'Impayée en mars'
          : billSpec.payment.method === 'cash'
            ? `Espèces ${dhLiteral(billSpec.payment.amountCentimes)} DH (Plafond Art. 106)`
            : billSpec.payment.amountCentimes < billSpec.ttcCentimes
              ? `Virement partiel ${dhLiteral(billSpec.payment.amountCentimes)} DH`
              : 'Virement intégral';
    purchRows.push([
      tCell(p.key),
      tCell(p.source === 'supplier_invoice' ? 'Facture fournisseur' : 'Dépense espèces'),
      tCell(p.date),
      tCell(supplierName.get(p.supplierKey) ?? p.supplierKey),
      tCell(p.supplierRef),
      tCell(p.description),
      mCell(p.htCentimes, 4),
      nCell(p.vatRateBp / 10_000, 6),
      fCell(`ROUND(G${r}*H${r},2)`, centimesToDhNumber(p.vatCentimes), 4),
      fCell(`G${r}+I${r}`, centimesToDhNumber(p.ttcCentimes), 4),
      tCell(payLabel),
      tCell('Oui'),
    ]);
  }

  // Supplier opening item(s) marked excluded from VAT.
  for (const op of scenario.openingItems.filter((o) => o.side === 'supplier')) {
    purchRows.push([
      tCell(op.reference),
      tCell('Ouverture (kind=opening)'),
      tCell(op.date),
      tCell(supplierName.get(op.partnerKey as 'S1' | 'S2') ?? op.partnerKey),
      tCell(op.supplierRef ?? op.reference),
      tCell('Solde ouverture antérieur — 0 TVA'),
      mCell(0, 4),
      nCell(0, 6),
      mCell(0, 4),
      mCell(op.amountCentimes, 4),
      tCell(`Virement ${op.settledOn} (hors TVA)`),
      tCell('Non'),
    ]);
  }

  const purchLastDataRow = purchRows.length;
  const purchTotalRow = purchLastDataRow + 1;
  const debitPurchHtTotal = Object.values(expected.debitSummary.deductibleByRate).reduce((s, r) => s + r.baseHtCentimes, 0);
  const debitPurchVatTotal = expected.debitSummary.deductibleTotalCentimes;
  purchRows.push([
    tCell('TOTAL ACHATS & DÉPENSES SOUMIS TVA (MAR 2026)', 9),
    null,
    null,
    null,
    null,
    null,
    fCell(`SUMIF(L2:L${purchLastDataRow},"Oui",G2:G${purchLastDataRow})`, centimesToDhNumber(debitPurchHtTotal), 5),
    null,
    fCell(`SUMIF(L2:L${purchLastDataRow},"Oui",I2:I${purchLastDataRow})`, centimesToDhNumber(debitPurchVatTotal), 5),
    fCell(`SUMIF(L2:L${purchLastDataRow},"Oui",J2:J${purchLastDataRow})`, centimesToDhNumber(debitPurchHtTotal + debitPurchVatTotal), 5),
    null,
    tCell('Oui', 9),
  ]);

  const purchSheet: BuiltSheet = {
    name: 'Achats_Depenses_TVA',
    widths: [14, 22, 12, 32, 18, 40, 15, 11, 14, 15, 34, 16],
    freezeRow: 1,
    rows: purchRows,
  };

  // ---- Sheet 4: Encaissements_Decaissements (one row per rate for multi-rate payments so SUMIFS works cleanly!) ----
  const settleRows: (readonly CellSpec[])[] = [
    [
      tCell('Référence', 1),
      tCell('Date Effet', 1),
      tCell('Flux', 1),
      tCell('Partenaire', 1),
      tCell('Document', 1),
      tCell('Mode', 1),
      tCell('Statut', 1),
      tCell('Inclus TVA', 1),
      tCell('Montant Règlement (DH)', 1),
      tCell('Éligible Art. 106 (DH)', 1),
      tCell('Taux TVA', 1),
      tCell('TVA Collectée (DH)', 1),
      tCell('TVA Déductible pré-plafond (DH)', 1),
      tCell('TVA Déductible Art. 106 (DH)', 1),
      tCell('TVA Perdue Art. 106 (DH)', 1),
      tCell('Observation', 1),
    ],
  ];

  const saleDocMap = new Map(expected.salesDocuments.map((d) => [d.key, d]));

  for (const ev of expected.settlements) {
    const partnerLabel =
      ev.partnerKey === 'C1' || ev.partnerKey === 'C2'
        ? (customerName.get(ev.partnerKey) ?? ev.partnerKey)
        : (supplierName.get(ev.partnerKey as 'S1' | 'S2') ?? ev.partnerKey);

    // Multi-rate cleared customer payment -> expand per VAT rate of the invoice so every row has an exact rate and live Excel formula!
    if (ev.source === 'customer_payment' && ev.countedForCashVat) {
      const inv = saleDocMap.get(ev.documentKey)!;
      if (inv.vatBreakdown.length > 1) {
        const isFull = ev.amountCentimes >= inv.ttcCentimes;
        for (const bucket of inv.vatBreakdown) {
          const r = settleRows.length + 1;
          const rateTtcShare = bucket.baseHtCentimes + bucket.vatCentimes;
          const rowPayAmt = isFull
            ? rateTtcShare
            : roundHalfAwayFromZero(BigInt(ev.amountCentimes) * BigInt(rateTtcShare), BigInt(inv.ttcCentimes));
          const rateVat = isFull
            ? bucket.vatCentimes
            : roundHalfAwayFromZero(BigInt(ev.amountCentimes) * BigInt(bucket.vatCentimes), BigInt(inv.ttcCentimes));
          const vatFormula = isFull
            ? `ROUND(I${r}*K${r}/(1+K${r}),2)`
            : `ROUND(${dhLiteral(ev.amountCentimes)}*${dhLiteral(bucket.vatCentimes)}/${dhLiteral(inv.ttcCentimes)},2)`;
          settleRows.push([
            tCell(`${ev.key} (${bucket.vatRateBp / 100}%)`),
            tCell(ev.date),
            tCell('Collectée'),
            tCell(partnerLabel),
            tCell(ev.documentKey),
            tCell(ev.method),
            tCell(ev.status),
            tCell('Oui'),
            mCell(rowPayAmt, 4),
            mCell(rowPayAmt, 4),
            nCell(bucket.vatRateBp / 10_000, 6),
            fCell(vatFormula, centimesToDhNumber(rateVat), 4),
            mCell(0, 4),
            mCell(0, 4),
            fCell(`M${r}-N${r}`, 0, 4),
            tCell(`${ev.note} — tranche ${bucket.vatRateBp / 100}%`),
          ]);
        }
        continue;
      }
    }

    const r = settleRows.length + 1;
    const fluxLabel = ev.side === 'collected' ? 'Collectée' : 'Déductible';
    const included = ev.countedForCashVat ? 'Oui' : 'Non';
    const rateNum = ev.vatRateBp !== null ? ev.vatRateBp / 10_000 : 0;

    const colFormula =
      ev.side === 'collected' && ev.countedForCashVat
        ? `ROUND(I${r}*K${r}/(1+K${r}),2)`
        : '0';
    const dedPreFormula =
      ev.side === 'deductible' && ev.countedForCashVat
        ? `ROUND(I${r}*K${r}/(1+K${r}),2)`
        : '0';
    const dedNetFormula =
      ev.side === 'deductible' && ev.countedForCashVat
        ? `IF(I${r}>0,ROUND(M${r}*J${r}/I${r},2),0)`
        : '0';

    settleRows.push([
      tCell(ev.key),
      tCell(ev.date),
      tCell(fluxLabel),
      tCell(partnerLabel),
      tCell(ev.documentKey),
      tCell(ev.method),
      tCell(ev.status),
      tCell(included),
      mCell(ev.amountCentimes, 4),
      mCell(ev.eligibleGrossCentimes, 4),
      nCell(rateNum, 6),
      fCell(colFormula, centimesToDhNumber(ev.collectedVatCentimes), 4),
      fCell(dedPreFormula, centimesToDhNumber(ev.deductiblePreCapVatCentimes), 4),
      fCell(dedNetFormula, centimesToDhNumber(ev.deductibleLedgerVatCentimes), 4),
      fCell(`M${r}-N${r}`, centimesToDhNumber(ev.lostCashCapVatCentimes), 4),
      tCell(ev.note),
    ]);
  }

  const settleLastDataRow = settleRows.length;
  const settleTotalRow = settleLastDataRow + 1;
  settleRows.push([
    tCell('TOTAL ENCAISSEMENTS & DÉCAISSEMENTS', 9),
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    fCell(`SUM(I2:I${settleLastDataRow})`, centimesToDhNumber(expected.settlements.reduce((s, e) => s + e.amountCentimes, 0)), 5),
    null,
    null,
    fCell(`SUM(L2:L${settleLastDataRow})`, centimesToDhNumber(expected.ledgerVatReturn.collectedTotalCentimes), 5),
    fCell(`SUM(M2:M${settleLastDataRow})`, centimesToDhNumber(expected.cashSummarySettled.deductiblePreCapCentimes), 5),
    fCell(`SUM(N2:N${settleLastDataRow})`, centimesToDhNumber(expected.ledgerVatReturn.deductibleTotalCentimes), 5),
    fCell(`SUM(O2:O${settleLastDataRow})`, centimesToDhNumber(expected.ledgerVatReturn.lostCashCapCentimes), 5),
    null,
  ]);

  const settleSheet: BuiltSheet = {
    name: 'Encaissements_Decaissements',
    widths: [24, 12, 12, 32, 16, 12, 11, 11, 18, 18, 10, 16, 22, 20, 18, 44],
    freezeRow: 1,
    rows: settleRows,
  };

  // ---- Sheet 1: Synthese_TVA ----
  const retActualTotal = (line: string) =>
    Number(actual.ledgerVatReturn.find((r) => r.side === 'total' && r.line === line)?.vatCentimes ?? '0');
  const retActualRate = (side: 'collected' | 'deductible', rateBp: number) =>
    actual.ledgerVatReturn
      .filter((r) => r.side === side && r.vatRateBp === rateBp)
      .reduce((s, r) => s + Number(r.vatCentimes), 0);
  const sumLinesActual = (side: 'collected' | 'deductible') =>
    actual.vatSummary.lines.filter((l) => l.side === side).reduce((s, l) => s + l.vatCentimes, 0);
  const settledActual = (side: 'collected' | 'deductible') =>
    actual.vatSummary.settled.find((s) => s.side === side)?.vatCentimes ?? 0;
  const openingActual = (side: 'collected' | 'deductible') =>
    actual.vatSummary.openingSettled?.find((o) => o.side === side)?.totalCentimes ?? 0;

  const synRows: (readonly CellSpec[])[] = [
    [tCell('MOSAID — GATE #7 : RECALCUL INDÉPENDANT TVA (MOIS SIMULÉ MARS 2026)', 2)],
    [tCell('Société (synthétique)', 9), tCell(scenario.company.name), tCell('ICE (mod-97 test)', 9), tCell(scenario.company.ice, 10), tCell('Période', 9), tCell(`${scenario.period.year}-${String(scenario.period.month).padStart(2, '0')}`)],
    [tCell('Régime TVA', 9), tCell('Encaissement (CGI Maroc)'), tCell('Mode prix / stock', 9), tCell('HT / HT'), tCell('Généré le', 9), tCell(generatedAtIso)],
    [tCell('Paie mars 2026', 9), tCell(input.payrollRunNumber ? `Validée (${input.payrollRunNumber})` : 'Exécutée'), tCell('Données', 9), tCell('100 % synthétiques'), tCell('Verdict Gate #7', 9), null], // F4 patched with live COUNTIF formula below!
    [],
    // Section A: ledger.vat_return
    [tCell('A. DÉCLARATION TVA — RÉGIME DES ENCAISSEMENTS (ledger.vat_return) vs RECALCUL EXCEL', 3), tCell('', 3), tCell('', 3), tCell('', 3), tCell('', 3), tCell('', 3)],
    [tCell('Indicateur', 1), tCell('Taux', 1), tCell('Recalcul Excel (DH)', 1), tCell('Mosaid API (DH)', 1), tCell('Écart (DH)', 1), tCell('Statut', 1)],
  ];

  const encRef = (col: string) => `Encaissements_Decaissements!${col}2:${col}${settleLastDataRow}`;
  const pushCheckRow = (
    label: string,
    rateLabel: string,
    excelFormula: string,
    expectedCentimes: number,
    actualCentimes: number,
    bold = false,
  ): number => {
    const r = synRows.length + 1;
    const diff = actualCentimes - expectedCentimes;
    const numStyle = bold ? 5 : 4;
    const lblStyle = bold ? 9 : 0;
    synRows.push([
      tCell(label, lblStyle),
      tCell(rateLabel, lblStyle),
      fCell(excelFormula, centimesToDhNumber(expectedCentimes), numStyle),
      mCell(actualCentimes, numStyle),
      fCell(`ROUND(D${r}-C${r},2)`, centimesToDhNumber(diff), numStyle),
      fCell(`IF(E${r}=0,"OK","ECART")`, diff === 0 ? 'OK' : 'ECART', diff === 0 ? 8 : 9),
    ]);
    return r;
  };

  const rCol20 = pushCheckRow(
    'TVA collectée encaissée — 20%',
    '20%',
    `SUMIFS(${encRef('L')},${encRef('H')},"Oui",${encRef('K')},0.2)`,
    expected.ledgerVatReturn.collectedByRate[2000]?.vatCentimes ?? 0,
    retActualRate('collected', 2000),
  );
  const rCol10 = pushCheckRow(
    'TVA collectée encaissée — 10%',
    '10%',
    `SUMIFS(${encRef('L')},${encRef('H')},"Oui",${encRef('K')},0.1)`,
    expected.ledgerVatReturn.collectedByRate[1000]?.vatCentimes ?? 0,
    retActualRate('collected', 1000),
  );
  const rCol0 = pushCheckRow(
    'TVA collectée encaissée — 0% (Art. 92)',
    '0%',
    `SUMIFS(${encRef('L')},${encRef('H')},"Oui",${encRef('K')},0)`,
    expected.ledgerVatReturn.collectedByRate[0]?.vatCentimes ?? 0,
    retActualRate('collected', 0),
  );
  const rColTot = pushCheckRow(
    'TOTAL TVA COLLECTÉE (ENCAISSEMENT)',
    'Tous',
    `SUM(C${rCol20}:C${rCol0})`,
    expected.ledgerVatReturn.collectedTotalCentimes,
    retActualTotal('collected'),
    true,
  );

  const rDed20 = pushCheckRow(
    'TVA déductible CGI Art. 106 — 20%',
    '20%',
    `SUMIFS(${encRef('N')},${encRef('H')},"Oui",${encRef('K')},0.2)`,
    expected.ledgerVatReturn.deductibleByRate[2000]?.vatCentimes ?? 0,
    retActualRate('deductible', 2000),
  );
  const rDed10 = pushCheckRow(
    'TVA déductible CGI Art. 106 — 10%',
    '10%',
    `SUMIFS(${encRef('N')},${encRef('H')},"Oui",${encRef('K')},0.1)`,
    expected.ledgerVatReturn.deductibleByRate[1000]?.vatCentimes ?? 0,
    retActualRate('deductible', 1000),
  );
  const rDedTot = pushCheckRow(
    'TOTAL TVA DÉDUCTIBLE (CGI ART. 106)',
    'Tous',
    `SUM(C${rDed20}:C${rDed10})`,
    expected.ledgerVatReturn.deductibleTotalCentimes,
    retActualTotal('deductible'),
    true,
  );

  const rLost = pushCheckRow(
    'TVA perdue plafond espèces 5 000 DH/j (CGI Art. 106)',
    '20%',
    `Encaissements_Decaissements!O${settleTotalRow}`,
    expected.ledgerVatReturn.lostCashCapCentimes,
    retActualTotal('lost'),
  );
  const rDue = pushCheckRow(
    'TVA NETTE À PAYER (DUE)',
    '-',
    `MAX(0,C${rColTot}-C${rDedTot})`,
    expected.ledgerVatReturn.dueCentimes,
    retActualTotal('due'),
    true,
  );
  const rCredit = pushCheckRow(
    'CRÉDIT DE TVA REPORTABLE',
    '-',
    `MAX(0,C${rDedTot}-C${rColTot})`,
    expected.ledgerVatReturn.creditCentimes,
    retActualTotal('credit'),
    true,
  );

  synRows.push([]);
  synRows.push([
    tCell('B. SYNTHÈSE TVA (vat.summary) — VUE DÉBITS, VUE ENCAISSÉE PRÉ-PLAFOND & OUVERTURES EXCLUES', 3),
    tCell('', 3),
    tCell('', 3),
    tCell('', 3),
    tCell('', 3),
    tCell('', 3),
  ]);
  synRows.push([tCell('Indicateur', 1), tCell('Vue', 1), tCell('Recalcul Excel (DH)', 1), tCell('Mosaid API (DH)', 1), tCell('Écart (DH)', 1), tCell('Statut', 1)]);

  const rDebCol = pushCheckRow(
    'Vue Débits — TVA collectée (factures - avoirs)',
    'Débits',
    `Ventes_TTC_TVA!L${salesTotalRow}`,
    expected.debitSummary.collectedTotalCentimes,
    sumLinesActual('collected'),
  );
  const rDebDed = pushCheckRow(
    'Vue Débits — TVA déductible (achats & dépenses)',
    'Débits',
    `Achats_Depenses_TVA!I${purchTotalRow}`,
    expected.debitSummary.deductibleTotalCentimes,
    sumLinesActual('deductible'),
  );
  const rDebNet = pushCheckRow(
    'Vue Débits — TVA nette',
    'Débits',
    `C${rDebCol}-C${rDebDed}`,
    expected.debitSummary.netVatCentimes,
    sumLinesActual('collected') - sumLinesActual('deductible'),
    true,
  );
  const rSetCol = pushCheckRow(
    'vat.summary.settled — TVA encaissée',
    'Encaissement',
    `Encaissements_Decaissements!L${settleTotalRow}`,
    expected.cashSummarySettled.collectedCentimes,
    settledActual('collected'),
  );
  const rSetDed = pushCheckRow(
    'vat.summary.settled — TVA décaissée (avant plafond Art. 106)',
    'Encaissement',
    `Encaissements_Decaissements!M${settleTotalRow}`,
    expected.cashSummarySettled.deductiblePreCapCentimes,
    settledActual('deductible'),
  );
  const rOpenCust = pushCheckRow(
    'Règlements ouvertures clients exclus TVA (openingSettled)',
    'Hors TVA',
    `SUMIFS(${encRef('I')},${encRef('C')},"Collectée",${encRef('H')},"Non",${encRef('G')},"cleared")`,
    expected.cashSummarySettled.openingSettled.collected.totalCentimes,
    openingActual('collected'),
  );
  const rOpenSupp = pushCheckRow(
    'Règlements ouvertures fournisseurs exclus TVA (openingSettled)',
    'Hors TVA',
    `SUMIFS(${encRef('I')},${encRef('C')},"Déductible",${encRef('H')},"Non",${encRef('G')},"cleared")`,
    expected.cashSummarySettled.openingSettled.deductible.totalCentimes,
    openingActual('deductible'),
  );

  // Patch live global verdict in cell F4 referencing all check status rows (A and B).
  const verdictFormula = `IF(AND(COUNTIF(F${rCol20}:F${rCredit},"ECART")=0,COUNTIF(F${rDebCol}:F${rOpenSupp},"ECART")=0),"VALIDE - 0,00 DH ECART","ECART DETECTE")`;
  const row4 = [...synRows[3]!];
  row4[5] = fCell(verdictFormula, comparison.exactMatch ? 'VALIDE - 0,00 DH ECART' : 'ECART DETECTE', comparison.exactMatch ? 8 : 9);
  synRows[3] = row4;

  // Keep references to unused row vars silent while confirming exact continuity.
  void rLost;
  void rDue;
  void rDebNet;
  void rSetCol;
  void rSetDed;
  void rOpenCust;

  // Section C: Sign-off block for Ali / Accountant
  synRows.push([]);
  synRows.push([
    tCell('C. VALIDATION & SIGNATURE — R6 GATE #7 (ALI / EXPERT-COMPTABLE)', 3),
    tCell('', 3),
    tCell('', 3),
    tCell('', 3),
    tCell('', 3),
    tCell('', 3),
  ]);
  synRows.push([tCell('Rôle', 1), tCell('Nom & Prénom', 1), tCell('Date', 1), tCell('Décision', 1), tCell('Commentaire', 1), tCell('Signature / Cachet', 1)]);
  synRows.push([tCell('Pilote / Fondateur (Ali)'), tCell(''), tCell(''), tCell('[ ] Validé (0,00 DH écart)  [ ] Réserves'), tCell(''), tCell('')]);
  synRows.push([tCell('Expert-Comptable / Réviseur'), tCell(''), tCell(''), tCell('[ ] Validé (0,00 DH écart)  [ ] Réserves'), tCell(''), tCell('')]);

  const synSheet: BuiltSheet = {
    name: 'Synthese_TVA',
    widths: [48, 16, 22, 22, 16, 26],
    freezeRow: 0,
    rows: synRows,
  };

  const sheets: readonly BuiltSheet[] = [synSheet, salesSheet, purchSheet, settleSheet];
  const sheetPaths = sheets.map((_, i) => `worksheets/sheet${i + 1}.xml`);

  const contentTypesXml =
    XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    [
      ['workbook.xml', 'sheet.main'],
      ['styles.xml', 'styles'],
      ...sheetPaths.map((p) => [p, 'worksheet'] as const),
    ]
      .map(([path, type]) => `<Override PartName="/xl/${path}" ContentType="${CT_SPREADSHEET}${type}+xml"/>`)
      .join('') +
    '</Types>';

  const workbookXml =
    XML_HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    '<bookViews><workbookView activeTab="0"/></bookViews>' +
    '<sheets>' +
    sheets.map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    '</sheets>' +
    '<calcPr fullCalcOnLoad="1"/>' +
    '</workbook>';

  return zip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relationshipsXml([['officeDocument', 'xl/workbook.xml']]) },
    { name: 'xl/workbook.xml', data: workbookXml },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: relationshipsXml([...sheetPaths.map((p): [string, string] => ['worksheet', p]), ['styles', 'styles.xml']]),
    },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...sheets.map((s, i) => ({
      name: `xl/${sheetPaths[i]}`,
      data: renderSheetXml(s, i === 0),
    })),
  ]);
}
