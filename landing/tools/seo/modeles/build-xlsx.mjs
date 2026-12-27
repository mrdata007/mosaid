// Generates 12 real, formula-backed .xlsx templates and 1 Word letter (.docx) for mosaid.ma/modeles/files/.
// Pure Node (node:zlib + minimal OOXML ZIP writer), zero external dependencies.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { BULLETINS, CHECKED, OFFICIAL_PAGE, valueOf } from '../guides/revision-index-data.mjs';

const outDir = resolve(import.meta.dirname, '../../../modeles/files');
mkdirSync(outDir, { recursive: true });

// --- Minimal ZIP writer (CRC-32 + DEFLATE) ---
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = deflateRawSync(dataBuf);
    const crc = crc32(dataBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(dataBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

const xmlEsc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const colName = (idx) => {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

// Styles: 0=normal, 1=title(bold 13), 2=header(bold white on indigo), 3=bold/total, 4=currency(#,##0.00), 5=bold currency
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><color rgb="FF0E0E14"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0E0E14"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF3B2BF5"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFDADBE6"/></left>
      <right style="thin"><color rgb="FFDADBE6"/></right>
      <top style="thin"><color rgb="FFDADBE6"/></top>
      <bottom style="thin"><color rgb="FFDADBE6"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0"/>
    <xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0"/>
  </cellXfs>
</styleSheet>`;

// Tiny evaluator for the formulas used below (+ - * / comparisons, SUM, MIN, MAX, IF, ROUND, A1 refs, ranges,
// Sheet!A1 refs to another sheet of the same workbook), so every formula also carries a cached value: previews and
// Protected View do not show empty cells.
const refToIdx = (ref) => {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, c - 1];
};
function evaluateSheet(sheet, book = [sheet], cache = new Map()) {
  if (cache.has(sheet.name)) return cache.get(sheet.name);
  const memo = new Map();
  const cellAt = (ref) => {
    if (memo.has(ref)) return memo.get(ref);
    const [r, c] = refToIdx(ref);
    const cell = (sheet.rows[r] ?? [])[c];
    let v = 0;
    memo.set(ref, 0); // guards against loops
    if (cell && typeof cell === 'object' && cell.f) v = run(cell.f);
    else if (cell && typeof cell === 'object') v = cell.v ?? 0;
    else if (cell !== undefined && cell !== null && cell !== '') v = cell;
    memo.set(ref, v);
    return v;
  };
  const range = (a, b) => {
    const [r1, c1] = refToIdx(a);
    const [r2, c2] = refToIdx(b);
    const out = [];
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) out.push(cellAt(`${colName(c)}${r + 1}`));
    return out;
  };
  const flat = (args) => args.flat().filter((x) => typeof x === 'number');
  const fns = {
    SUM: (...a) => flat(a).reduce((s, x) => s + x, 0),
    MIN: (...a) => Math.min(...flat(a)),
    MAX: (...a) => Math.max(...flat(a)),
    IF: (c, t, f) => (c ? t : f),
    // Excel ROUND: half away from zero on the 15-significant-digit value (so 10.005 gives 10.01).
    ROUND: (x, d) => {
      const a = Math.abs(Number(x.toPrecision(15)));
      const r = Number(Math.round(Number(`${a}e${d}`)) + `e-${d}`);
      return Number.isFinite(r) ? Math.sign(x) * r : 0;
    },
  };
  const run = (f) => {
    const js = f
      .replace(/\$/g, '')
      .replace(/([A-Za-z\u00c0-\u00ff]+)!([A-Z]+\d+)/g, (_, s, a) => `X("${s}","${a}")`)
      .replace(/([A-Z]+\d+):([A-Z]+\d+)/g, (_, a, b) => `R("${a}","${b}")`)
      .replace(/(?<![A-Z"])([A-Z]{1,2}\d+)(?![\d"(])/g, (_, a) => `C("${a}")`);
    return new Function('R', 'C', 'X', 'SUM', 'MIN', 'MAX', 'IF', 'ROUND', `return (${js});`)(range, cellAt, other, fns.SUM, fns.MIN, fns.MAX, fns.IF, fns.ROUND);
  };
  const other = (name, ref) => {
    const target = book.find((s) => s.name === name);
    if (!target) throw new Error(`formula refers to an unknown sheet: ${name}`);
    return evaluateSheet(target, book, cache).cellAt(ref);
  };
  const out = { cellAt };
  cache.set(sheet.name, out);
  return out;
}

function buildSheetXml(sheet, book, cache) {
  const calc = evaluateSheet(sheet, book, cache);
  const cols = (sheet.widths ?? [])
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');
  const rowsXml = sheet.rows
    .map((row, rIdx) => {
      const rNum = rIdx + 1;
      const cells = row
        .map((cell, cIdx) => {
          if (cell === null || cell === undefined || cell === '') return '';
          const ref = `${colName(cIdx)}${rNum}`;
          if (typeof cell === 'object') {
            const s = cell.s ?? 0;
            if (cell.f) {
              const val = calc.cellAt(ref);
              if (typeof val === 'string') return `<c r="${ref}" t="str" s="${s}"><f>${xmlEsc(cell.f)}</f><v>${xmlEsc(val)}</v></c>`;
              return `<c r="${ref}" s="${s}"><f>${xmlEsc(cell.f)}</f><v>${Math.round(val * 1e8) / 1e8}</v></c>`;
            }
            if (typeof cell.v === 'number') return `<c r="${ref}" s="${s}"><v>${cell.v}</v></c>`;
            return `<c r="${ref}" t="inlineStr" s="${s}"><is><t>${xmlEsc(cell.v)}</t></is></c>`;
          }
          if (typeof cell === 'number') return `<c r="${ref}" s="4"><v>${cell}</v></c>`;
          return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(cell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cells}</row>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${cols ? `<cols>${cols}</cols>` : ''}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

const NOTE = 'Estimation indicative, à vérifier avec votre comptable. Modèle à adapter à votre situation (mosaid.ma).';

function writeWorkbook(filename, rawSheets) {
  const sheets = rawSheets.map((s) => ({ ...s, rows: [...s.rows, [], [NOTE]] }));
  const cache = new Map();
  const entries = [
    [
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n  ')}
</Types>`,
    ],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n    ')}
  </sheets>
  <calcPr fullCalcOnLoad="1"/>
</workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n  ')}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    ],
    ['xl/styles.xml', STYLES_XML],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, buildSheetXml(s, sheets, cache)]),
  ];
  const buf = makeZip(entries);
  writeFileSync(join(outDir, filename), buf);
  console.log(`wrote modeles/files/${filename} (${buf.length} bytes)`);
}

const H = (v) => ({ v, s: 2 });
const B = (v) => ({ v, s: 1 });
const T = (v) => ({ v, s: 3 });
const F = (f, bold = false) => ({ f, s: bold ? 5 : 4 });
// A plain number (General format): counts, rates and coefficients, not money.
const N = (v) => ({ v, s: 0 });

// 1. Facture et Devis Maroc 2026
writeWorkbook('modele-facture-devis-maroc-2026.xlsx', [
  {
    name: 'Facture Maroc 2026',
    widths: [14, 38, 10, 14, 10, 16, 16],
    rows: [
      [B('FACTURE — Reprend les mentions de l’article 145 du CGI (Maroc 2026 — mosaid.ma)')],
      ['Votre société :', 'SARL Exemple', '', 'N° Facture :', 'FA-2026-0001'],
      ['ICE (15 chiffres) :', '000000000000000', '', 'Date :', '06/12/2026'],
      ['IF / RC / Patente :', 'IF 00000000 — RC 00000 — TP 00000000', '', 'Client :', 'Client Exemple SARL'],
      ['Adresse :', 'Casablanca, Maroc', '', 'ICE Client :', '000000000000000'],
      [],
      [H('Référence'), H('Désignation'), H('Qté'), H('PU HT (DH)'), H('TVA %'), H('Total HT (DH)'), H('Total TTC (DH)')],
      ['ART-001', 'Fourniture ou prestation exemple 1', 10, 450, 20, F('ROUND(C8*D8,2)'), F('F8+ROUND(F8*E8/100,2)')],
      ['ART-002', 'Fourniture ou prestation exemple 2', 5, 1200, 20, F('ROUND(C9*D9,2)'), F('F9+ROUND(F9*E9/100,2)')],
      ['ART-003', 'Prestation taux réduit (si applicable)', 2, 800, 10, F('ROUND(C10*D10,2)'), F('F10+ROUND(F10*E10/100,2)')],
      ['', '', 0, 0, 20, F('ROUND(C11*D11,2)'), F('F11+ROUND(F11*E11/100,2)')],
      ['', '', 0, 0, 20, F('ROUND(C12*D12,2)'), F('F12+ROUND(F12*E12/100,2)')],
      [],
      ['', '', '', '', T('Total HT'), F('SUM(F8:F12)', true)],
      ['', '', '', '', T('Total TVA'), F('SUM(G8:G12)-SUM(F8:F12)', true)],
      ['', '', '', '', T('Total TTC (DH)'), F('SUM(G8:G12)', true)],
      [],
      ['Mode de règlement :', 'Virement / Chèque / LCN / Espèces (droit de timbre 0,25 % si espèces, selon votre régime : mosaid.ma/outils/calculateur-droit-de-timbre-maroc.html)'],
      ['Arrêtée la présente facture à la somme de :', '(Utilisez mosaid.ma/outils/convertisseur-montant-lettres-ice-tva.html)'],
    ],
  },
  {
    name: 'Devis Maroc 2026',
    widths: [14, 38, 10, 14, 10, 16, 16],
    rows: [
      [B('DEVIS — Modèle Maroc 2026 (mosaid.ma)')],
      ['N° Devis :', 'DV-2026-0001', '', 'Validité :', '30 jours'],
      ['Client :', 'Client Exemple SARL', '', 'ICE Client :', '000000000000000'],
      [],
      [H('Référence'), H('Désignation'), H('Qté'), H('PU HT (DH)'), H('TVA %'), H('Total HT (DH)'), H('Total TTC (DH)')],
      ['LOT-01', 'Prestation ou article 1', 1, 15000, 20, F('ROUND(C6*D6,2)'), F('F6+ROUND(F6*E6/100,2)')],
      ['LOT-02', 'Prestation ou article 2', 1, 8500, 20, F('ROUND(C7*D7,2)'), F('F7+ROUND(F7*E7/100,2)')],
      ['', '', 0, 0, 20, F('ROUND(C8*D8,2)'), F('F8+ROUND(F8*E8/100,2)')],
      [],
      ['', '', '', '', T('Total HT'), F('SUM(F6:F8)', true)],
      ['', '', '', '', T('Total TTC (DH)'), F('SUM(G6:G8)', true)],
    ],
  },
]);

// 2. Décompte provisoire BTP (situation de travaux), cumulative as in the CCAG-Travaux (articles 62 and 64).
// Worked example of modeles/modele-situation-travaux-decompte-btp-excel.html: the quantities of attachement n° 2
// (modele-attachement-travaux.xlsx) at the prices of the BPDE (modele-bpde-dossier-marches-publics.xlsx).
writeWorkbook('modele-situation-travaux-decompte-btp.xlsx', [
  {
    name: 'Décompte provisoire',
    widths: [10, 34, 8, 12, 12, 40, 18],
    rows: [
      [B('DÉCOMPTE PROVISOIRE (SITUATION DE TRAVAUX) — CCAG-Travaux, articles 62 et 64 (mosaid.ma)')],
      ['Marché n° :', 'MP-2026-014', '', '', '', 'Montant initial du marché TTC, avenants compris (DH) :', 1330800],
      ['Décompte n° :', N(2), '', '', '', 'Taux de TVA (%) :', N(20)],
      ['Période :', 'novembre 2026', '', '', '', 'Retenue de garantie par acompte (%) :', N(10)],
      ['Attachement n° :', N(2), '', '', '', 'Plafond de la retenue (% du marché) :', N(7)],
      [],
      [H('N° prix'), H('Désignation des travaux'), H('Unité'), H('Qté marché'), H('PU HT (DH)'), H('Qté cumulée (attachements)'), H('Montant cumulé HT (DH)')],
      ['1.1', 'Terrassements en déblai', 'm³', 1200, 45, 450, F('ROUND(F8*E8,2)')],
      ['2.1', 'Béton armé pour fondations', 'm³', 300, 1450, 170, F('ROUND(F9*E9,2)')],
      ['3.4', 'Maçonnerie en agglos de 15 cm', 'm²', 2000, 160, 320, F('ROUND(F10*E10,2)')],
      ['4.2', 'Enduit au mortier de ciment', 'm²', 4000, 75, 400, F('ROUND(F11*E11,2)')],
      [],
      ['', '', '', '', '', T('Travaux cumulés HT'), F('SUM(G8:G11)', true)],
      ['', '', '', '', '', T('Révision des prix cumulée HT (montant saisi)'), 0],
      ['', '', '', '', '', T('Total HT'), F('G13+G14', true)],
      ['', '', '', '', '', T('TVA (taux en G3)'), F('ROUND(G15*$G$3/100,2)', true)],
      ['', '', '', '', '', T('Total TTC cumulé'), F('G15+G16', true)],
      ['', '', '', '', '', T('Retenue de garantie cumulée (taux G4, plafond G5)'), F('MIN(ROUND(G17*$G$4/100,2),ROUND($G$2*$G$5/100,2))', true)],
      ['', '', '', '', '', T('Pénalités cumulées (montant saisi)'), 0],
      ['', '', '', '', '', T('Montant cumulé dû'), F('G17-G18-G19', true)],
      ['', '', '', '', '', T('Acomptes déjà payés (décomptes précédents)'), 139860],
      ['', '', '', '', '', T('Acompte à payer sur ce décompte (DH)'), F('G20-G21', true)],
      [],
      ['', '', '', '', '', 'Plafond de la retenue de garantie (DH)', F('ROUND($G$2*$G$5/100,2)')],
      ['', '', '', '', '', 'Plafond atteint ?', { f: 'IF(ROUND(G17*$G$4/100,2)>=G24,"Oui : la retenue ne croît plus","Non")', s: 0 }],
      [],
      ['Base TTC de la retenue et du plafond : hypothèse du modèle (l’article 64 ne dit pas HT ou TTC). Le CPS peut fixer d’autres taux ou une autre base : adaptez les cellules G3 à G5. Les approvisionnements, l’avance et son remboursement ne sont pas calculés ici.'],
    ],
  },
]);

// 3. Feuille de Pointage Ouvriers (Chantier / Atelier)
writeWorkbook('modele-feuille-pointage-ouvriers.xlsx', [
  {
    name: 'Pointage Mensuel',
    widths: [24, 18, 12, 12, 12, 12, 12, 14, 14],
    rows: [
      [B('FEUILLE DE POINTAGE MENSUELLE — CHANTIER / ATELIER (Maroc — mosaid.ma)')],
      ['Chantier / Atelier :', 'Chantier Résidence Atlas', '', 'Mois :', 'Décembre 2026'],
      ['Heures par jour :', 8, '', 'Coef. HS jour (+25 %) :', 1.25, '', 'Coef. HS nuit (+50 %) :', 1.5],
      [H('Nom et Prénom'), H('Poste / Métier'), H('Jours norm.'), H('Demi-journ.'), H('HS +25 % (h)'), H('HS +50 % (h)'), H('Taux jour (DH)'), H('Taux h. (DH)'), H('Brut estimé (DH)')],
      ['Ahmed Benali', 'Chef d’équipe', 24, 0, 8, 0, 260, F('G5/$B$3'), F('ROUND((C5+D5*0.5)*G5+E5*H5*$E$3+F5*H5*$H$3,2)')],
      ['Youssef Idrissi', 'Maçon qualifié', 22, 2, 4, 2, 190, F('G6/$B$3'), F('ROUND((C6+D6*0.5)*G6+E6*H6*$E$3+F6*H6*$H$3,2)')],
      ['Karim Tazi', 'Manœuvre', 25, 0, 0, 0, 145, F('G7/$B$3'), F('ROUND((C7+D7*0.5)*G7+E7*H7*$E$3+F7*H7*$H$3,2)')],
      ['Omar Chraibi', 'Menuisier alu', 23, 1, 6, 0, 210, F('G8/$B$3'), F('ROUND((C8+D8*0.5)*G8+E8*H8*$E$3+F8*H8*$H$3,2)')],
      [],
      [T('TOTAL ÉQUIPE'), '', F('SUM(C5:C8)', true), F('SUM(D5:D8)', true), F('SUM(E5:E8)', true), F('SUM(F5:F8)', true), '', '', F('SUM(I5:I8)', true)],
    ],
  },
]);

// 4. BPDE & Checklist Dossier Administratif (Marchés Publics). Worked example of
// modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html (same prices as the décompte model).
writeWorkbook('modele-bpde-dossier-marches-publics.xlsx', [
  {
    name: 'BPDE',
    widths: [10, 42, 10, 12, 16, 18, 22],
    rows: [
      [B('BORDEREAU DES PRIX — DÉTAIL ESTIMATIF (BPDE) — décret n° 2-22-431, articles 4 et 30 (mosaid.ma)')],
      ['Appel d’offres n° :', 'AO-2026-XXX', '', 'Maître d’ouvrage :', 'Administration / Commune'],
      ['Taux de TVA (%) :', N(20)],
      [H('N° prix'), H('Désignation des prestations'), H('Unité'), H('Quantité'), H('PU HT (DH)'), H('Prix total HT (DH)'), H('Contrôle')],
      ['1.1', 'Terrassements en déblai', 'm³', 1200, 45, F('ROUND(D5*E5,2)'), { f: 'IF(E5>0,"OK","Prix unitaire manquant")', s: 0 }],
      ['2.1', 'Béton armé pour fondations', 'm³', 300, 1450, F('ROUND(D6*E6,2)'), { f: 'IF(E6>0,"OK","Prix unitaire manquant")', s: 0 }],
      ['3.4', 'Maçonnerie en agglos de 15 cm', 'm²', 2000, 160, F('ROUND(D7*E7,2)'), { f: 'IF(E7>0,"OK","Prix unitaire manquant")', s: 0 }],
      ['4.2', 'Enduit au mortier de ciment', 'm²', 4000, 75, F('ROUND(D8*E8,2)'), { f: 'IF(E8>0,"OK","Prix unitaire manquant")', s: 0 }],
      [],
      ['', '', '', '', T('Total HT'), F('SUM(F5:F8)', true)],
      ['', '', '', '', T('TVA (taux en B3)'), F('ROUND(F10*$B$3/100,2)', true)],
      ['', '', '', '', T('Total TTC (DH)'), F('F10+F11', true)],
      [],
      ['Montant TTC en toutes lettres (acte d’engagement) :', 'mosaid.ma/outils/convertisseur-montant-lettres-ice-tva.html'],
      ['Le BPDE officiel du dossier d’appel d’offres fait foi : recopiez-y vos prix unitaires en chiffres (article 30 du décret n° 2-22-431).'],
    ],
  },
  {
    name: 'Checklist Dossier Admin',
    widths: [8, 44, 24, 16],
    rows: [
      [B('CHECKLIST DOSSIER ADMINISTRATIF & TECHNIQUE — pièces usuelles, à vérifier dans le règlement de consultation')],
      [],
      [H('#'), H('Pièce à préparer'), H('Validité / Source'), H('Statut')],
      [1, 'Déclaration sur l’honneur (modèle réglementaire)', 'Signée et cachetée', 'À vérifier'],
      [2, 'Original ou récépissé de la caution provisoire', 'Banque / CDG', 'À vérifier'],
      [3, 'Attestation fiscale (régularité DGI)', 'Moins d’un an', 'À vérifier'],
      [4, 'Attestation CNSS (régularité Damancom)', 'Moins d’un an', 'À vérifier'],
      [5, 'Certificat d’immatriculation au Registre de Commerce (Modèle 7)', 'Tribunal de commerce', 'À vérifier'],
      [6, 'Certificat de qualification et classification (si exigé par le RC)', 'Ministère / Équipement', 'À vérifier'],
      [7, 'Acte d’engagement + BPDE signés électroniquement (Barid eSign)', 'Portail PMMP', 'À vérifier'],
    ],
  },
]);

// 5. Échéancier Chèques & LCN
writeWorkbook('modele-echeancier-cheques-lcn.xlsx', [
  {
    name: 'Échéancier Chèques & LCN',
    widths: [14, 12, 16, 26, 14, 14, 16, 16],
    rows: [
      [B('ÉCHÉANCIER CHÈQUES & LCN — REÇUS ET ÉMIS (Maroc — mosaid.ma)')],
      [],
      [H('Sens'), H('Type'), H('N° Titre'), H('Client / Fournisseur'), H('Date émission'), H('Date échéance'), H('Montant (DH)'), H('Statut')],
      ['Reçu', 'LCN', 'LCN-458201', 'Client Atlas Négoce', '01/11/2026', '30/12/2026', 48500, 'En coffre'],
      ['Reçu', 'Chèque', 'CHQ-992104', 'Entreprise Souss Travaux', '15/11/2026', '15/12/2026', 22000, 'Remis en banque'],
      ['Reçu', 'LCN', 'LCN-458219', 'Société Rif Matériaux', '20/11/2026', '20/01/2027', 36000, 'En coffre'],
      ['Émis', 'Chèque', 'CHQ-001422', 'Fournisseur Acier Maroc', '02/12/2026', '10/12/2026', 31200, 'Remis fournisseur'],
      ['Émis', 'LCN', 'LCN-000815', 'Fournisseur Aluminium', '05/12/2026', '05/02/2027', 64000, 'En circulation'],
      [],
      ['', '', '', '', '', T('Total portefeuille'), F('SUM(G4:G8)', true)],
    ],
  },
]);

// 6. Pack Bon de Livraison (BL), Bon de Commande & Fiche de Stock
writeWorkbook('pack-bl-bc-fiche-stock-maroc.xlsx', [
  {
    name: 'Bon de Livraison',
    widths: [14, 38, 10, 12, 12, 22],
    rows: [
      [B('BON DE LIVRAISON (BL) — Modèle Maroc (mosaid.ma)')],
      ['N° BL :', 'BL-2026-0001', '', 'Date :', '06/12/2026'],
      ['Client :', 'Client Exemple SARL', '', 'N° Commande :', 'BC-2026-0001'],
      [],
      [H('Référence'), H('Désignation'), H('Unité'), H('Qté cmd.'), H('Qté livrée'), H('Observations / Lot')],
      ['MAT-01', 'Ciment CPJ 45 (sac 50 kg)', 'Sac', 200, 200, 'Lot 2026-11'],
      ['MAT-02', 'Fer à béton Ø10 (barre 12 m)', 'Barre', 150, 150, 'Reçu en bon état'],
      [],
      ['Cachet et signature livreur :', '', '', 'Cachet et signature client :'],
    ],
  },
  {
    name: 'Bon de Commande',
    widths: [14, 38, 10, 14, 16],
    rows: [
      [B('BON DE COMMANDE FOURNISSEUR (BC) — Modèle Maroc (mosaid.ma)')],
      ['N° BC :', 'BC-2026-0001', '', 'Fournisseur :', 'Fournisseur Exemple'],
      ['Taux de TVA (%) :', 20],
      [H('Référence'), H('Désignation'), H('Qté'), H('PU HT (DH)'), H('Total HT (DH)')],
      ['MAT-01', 'Ciment CPJ 45 (sac 50 kg)', 200, 72, F('ROUND(C5*D5,2)')],
      ['MAT-02', 'Fer à béton Ø10 (barre 12 m)', 150, 96, F('ROUND(C6*D6,2)')],
      [],
      ['', '', '', T('Total HT (DH)'), F('SUM(E5:E6)', true)],
      ['', '', '', T('Total TTC (TVA en B3)'), F('E8+ROUND(E8*$B$3/100,2)', true)],
    ],
  },
  {
    name: 'Fiche de Stock',
    widths: [14, 16, 26, 12, 12, 14, 14],
    rows: [
      [B('FICHE DE STOCK MULTI-DÉPÔTS — Modèle Maroc (mosaid.ma)')],
      ['Article :', 'Ciment CPJ 45 (sac 50 kg)', '', 'Stock minimum :', 100],
      [],
      [H('Date'), H('Dépôt'), H('Document / Motif'), H('Entrée'), H('Sortie'), H('Stock dispo'), H('Alerte')],
      ['01/12/2026', 'Dépôt Principal', 'Stock initial', 300, 0, F('D5-E5'), F('IF(F5<E2,"Bas","OK")')],
      ['03/12/2026', 'Dépôt Principal', 'BL-2026-0001', 0, 180, F('F5+D6-E6'), F('IF(F6<E2,"Bas","OK")')],
      ['05/12/2026', 'Dépôt Principal', 'BL-2026-0002', 0, 50, F('F6+D7-E7'), F('IF(F7<E2,"Bas","OK")')],
      ['06/12/2026', 'Dépôt Principal', 'Réception BC-001', 200, 0, F('F7+D8-E8'), F('IF(F8<E2,"Bas","OK")')],
    ],
  },
]);

// 7. Révision des prix (arrêté n° 3-302-15, articles 4, 7 and 8), linked from guides/revision-prix-marches-btp-index-bat6.html.
// One input sheet, one result sheet; the example index values come from the official barème (revision-index-data.mjs).
// Coefficients, index values, ratios and the coefficient use the General format (s: 0) so their 4 decimals show.
const G = (f) => ({ f, s: 0 });
const num = (fr) => Number(fr.replace(',', '.'));
const checkedFr = CHECKED.split('-').reverse().join('/');
writeWorkbook('modele-revision-prix-index-bat6.xlsx', [
  {
    name: 'Saisie',
    widths: [50, 16, 22, 18, 56],
    rows: [
      [B('RÉVISION DES PRIX D’UN DÉCOMPTE — P = P0 × [k + a × (I / I0) + b × (J / J0) + c × (K / K0)] (mosaid.ma)')],
      ['Marché n° :', 'MP-2026-01'],
      ['Décompte n° :', 'DP n° 03'],
      ['Mois d’exécution des prestations :', 'septembre 2026'],
      [],
      [H('Donnée'), H('Valeur'), H('Explication')],
      ['Montant initial HT des prestations du mois, P0 (DH)', 500000, 'Aux prix du marché, hors taxes'],
      ['Partie fixe k', N(0.15), 'Fixée par le CPS ; au moins 0,15 (article 4 de l’arrêté n° 3-302-15)'],
      [],
      [H('Index (symbole)'), H('Coefficient'), H('Index de référence I0'), H('Index du mois I'), H('Mois et barème des valeurs')],
      ['BAT6', N(0.85), N(num(valueOf('BAT6', '2026-08'))), N(num(valueOf('BAT6', '2026-09'))), 'I0 : août 2026, définitif (barème du 19/11/2026) ; I : septembre 2026, définitif (barème du 27/11/2026)'],
      ['', N(0), N(0), N(0), 'Ligne libre (formule à plusieurs index)'],
      ['', N(0), N(0), N(0), 'Ligne libre (formule à plusieurs index)'],
      [],
      ['I0 : index du mois de la date limite de remise des offres (ou de la signature pour un marché négocié), article 7.'],
      ['I : index du mois des prestations ; la révision se calcule avec les valeurs définitives de ce mois (article 12).'],
      ['Avec un index encore provisoire, la révision devra être régularisée quand la valeur définitive sera publiée (article 12).'],
      [`Valeurs de l’exemple lues le ${checkedFr} sur : ${BULLETINS.aout.fr} et ${BULLETINS.septembre.fr}.`],
      [`Source officielle des index : ${OFFICIAL_PAGE}`],
    ],
  },
  {
    name: 'Résultat',
    widths: [46, 18, 60],
    rows: [
      [B('RÉSULTAT DE LA RÉVISION DES PRIX (calcul automatique à partir de l’onglet Saisie)')],
      [H('Étape'), H('Valeur'), H('Règle')],
      ['Rapport ligne 1 (I / I0)', G('IF(Saisie!C11>0,ROUND(Saisie!D11/Saisie!C11,4),0)'), 'Arrêté à la 4e décimale (article 8), arrondi au plus proche'],
      ['Rapport ligne 2', G('IF(Saisie!C12>0,ROUND(Saisie!D12/Saisie!C12,4),0)'), 'Arrêté à la 4e décimale (article 8)'],
      ['Rapport ligne 3', G('IF(Saisie!C13>0,ROUND(Saisie!D13/Saisie!C13,4),0)'), 'Arrêté à la 4e décimale (article 8)'],
      ['Somme des coefficients k + a + b + c', G('Saisie!B8+Saisie!B11+Saisie!B12+Saisie!B13'), 'Doit être égale à 1 (articles 4 et 7)'],
      ['Contrôle', G('IF(ROUND(B6,4)>1,"À vérifier : la somme des coefficients doit être égale à 1",IF(ROUND(B6,4)<1,"À vérifier : la somme des coefficients doit être égale à 1",IF(Saisie!B8<0.15,"À vérifier : k doit être au moins égal à 0,15","OK")))')],
      [T('Coefficient de révision P / P0'), G('ROUND(Saisie!B8+Saisie!B11*B3+Saisie!B12*B4+Saisie!B13*B5,4)'), 'k + somme des coefficients × rapports, arrêté à la 4e décimale'],
      [T('Montant révisé P (DH HT)'), F('ROUND(Saisie!B7*B8,2)', true), 'P0 × coefficient, au centime'],
      [T('Révision des prix P − P0 (DH HT)'), F('ROUND(B9-Saisie!B7,2)', true), 'Montant à reporter sur le décompte (hors taxes)'],
      [],
      ['Ce modèle arrondit à la 4e décimale. Si le maître d’ouvrage tronque, le résultat peut différer : utilisez l’option « Troncature » du calculateur en ligne (mosaid.ma) et comparez avec sa note de calcul (article 13).'],
    ],
  },
]);

// ---- SEO plan step 3 (2026-12-17): one model per template page. Every example figure is the worked example of its page.
const IF_ = (f) => ({ f, s: 0 }); // text or count result (General format)

// 8. Attachement des travaux (CCAG-Travaux, article 61): modeles/modele-attachement-travaux-excel.html.
// The month quantity of price 3.4 comes from the Metre sheet; the other lines are typed.
writeWorkbook('modele-attachement-travaux.xlsx', [
  {
    name: 'Attachement',
    widths: [9, 32, 7, 13, 11, 11, 11, 11, 10, 11, 16, 16, 26],
    rows: [
      [B('ATTACHEMENT DES TRAVAUX — relevé des quantités exécutées (CCAG-Travaux, article 61) — mosaid.ma')],
      ['Marché n° :', 'MP-2026-014', '', 'Attachement n° :', N(2), '', 'Période :', 'novembre 2026'],
      ['Entreprise :', 'Votre société', '', 'Maître d’ouvrage :', 'Administration / Commune', '', 'Remis le :', '30/11/2026'],
      [],
      [H('N° prix'), H('Désignation (poste du BPDE)'), H('Unité'), H('Partie'), H('Qté marché'), H('Qté antérieure'), H('Qté du mois'), H('Qté cumulée'), H('% exécuté'), H('PU HT (DH)'), H('Montant du mois HT'), H('Montant cumulé HT'), H('Contrôle')],
      ['1.1', 'Terrassements en déblai', 'm³', 'Non terminé', 1200, 300, 150, F('F6+G6'), IF_('IF(E6>0,ROUND(H6/E6*100,1),0)'), 45, F('ROUND(G6*J6,2)'), F('ROUND(H6*J6,2)'), IF_('IF(H6>E6,"Dépasse la quantité du marché","OK")')],
      ['2.1', 'Béton armé pour fondations', 'm³', 'Non terminé', 300, 80, 90, F('F7+G7'), IF_('IF(E7>0,ROUND(H7/E7*100,1),0)'), 1450, F('ROUND(G7*J7,2)'), F('ROUND(H7*J7,2)'), IF_('IF(H7>E7,"Dépasse la quantité du marché","OK")')],
      ['3.4', 'Maçonnerie en agglos de 15 cm (feuille Metre)', 'm²', 'Non terminé', 2000, 0, F('Metre!G9'), F('F8+G8'), IF_('IF(E8>0,ROUND(H8/E8*100,1),0)'), 160, F('ROUND(G8*J8,2)'), F('ROUND(H8*J8,2)'), IF_('IF(H8>E8,"Dépasse la quantité du marché","OK")')],
      ['4.2', 'Enduit au mortier de ciment', 'm²', 'Non terminé', 4000, 0, 400, F('F9+G9'), IF_('IF(E9>0,ROUND(H9/E9*100,1),0)'), 75, F('ROUND(G9*J9,2)'), F('ROUND(H9*J9,2)'), IF_('IF(H9>E9,"Dépasse la quantité du marché","OK")')],
      [],
      ['', '', '', '', '', '', '', '', '', T('Totaux HT'), F('SUM(K6:K9)', true), F('SUM(L6:L9)', true)],
      [],
      ['Partie : Terminé, Non terminé ou Approvisionnement (les trois parties de l’article 61). Qté antérieure = Qté cumulée de l’attachement précédent.'],
      ['Établi par l’entrepreneur (nom, date, signature) :', '', '', '', 'Vérifié et signé par l’agent chargé du suivi (date) :'],
    ],
  },
  {
    name: 'Metre',
    widths: [9, 40, 10, 14, 14, 14, 16],
    rows: [
      [B('MÉTRÉ DU MOIS — prix 3.4, maçonnerie en agglos de 15 cm (m²)')],
      ['Mettez 1 dans une colonne inutile (par exemple la largeur pour une surface de mur).'],
      [],
      [H('N° prix'), H('Ouvrage et localisation'), H('Nombre'), H('Longueur (m)'), H('Largeur (m)'), H('Hauteur (m)'), H('Quantité')],
      ['3.4', 'Murs de façade, niveau RDC', N(2), N(20), N(1), N(3), IF_('ROUND(C5*D5*E5*F5,3)')],
      ['3.4', 'Murs pignons, niveau RDC', N(2), N(12.5), N(1), N(3), IF_('ROUND(C6*D6*E6*F6,3)')],
      ['3.4', 'Murs de refend, niveau RDC', N(5), N(5), N(1), N(3), IF_('ROUND(C7*D7*E7*F7,3)')],
      ['3.4', 'Cloisons du local technique', N(2), N(10), N(1), N(2.5), IF_('ROUND(C8*D8*E8*F8,3)')],
      ['', T('Total du mois, reporté sur l’attachement'), '', '', '', '', IF_('SUM(G5:G8)')],
    ],
  },
]);

// 9. Facture d'acompte et facture de solde: modeles/modele-facture-acompte-excel.html.
writeWorkbook('modele-facture-acompte-maroc-2026.xlsx', [
  {
    name: 'Acompte',
    widths: [40, 30, 4, 20, 28],
    rows: [
      [B('FACTURE D’ACOMPTE — modèle Maroc 2026 (mosaid.ma)')],
      ['Votre société :', 'SARL Exemple', '', 'Facture n° :', 'FA-2026-0101'],
      ['IF / Taxe professionnelle :', 'IF 00000000 — TP 00000000', '', 'Date :', '02/11/2026'],
      ['ICE :', '000000000000000', '', 'Client :', 'Client Exemple SARL'],
      ['Adresse :', 'Casablanca', '', 'ICE client :', '000000000000000'],
      ['Devis ou commande :', 'DV-2026-0012 du 28/10/2026', '', 'Mode de paiement :', 'Virement'],
      [],
      [H('Donnée'), H('Valeur')],
      ['Montant de la commande HT (DH)', 120000],
      ['Taux de TVA (%)', N(20)],
      ['Acompte demandé (% de la commande HT)', N(30)],
      [],
      [T('Acompte HT (DH)'), F('ROUND(B9*B11/100,2)', true)],
      [T('TVA sur l’acompte (DH)'), F('ROUND(B13*B10/100,2)', true)],
      [T('Acompte TTC à payer (DH)'), F('B13+B14', true)],
      [],
      ['Désignation à porter sur la facture : « Acompte de 30 % sur le devis DV-2026-0012 » (adaptez le texte).'],
    ],
  },
  {
    name: 'Solde',
    widths: [36, 18, 18, 18],
    rows: [
      [B('FACTURE DE SOLDE — déduction de l’acompte (calcul automatique depuis l’onglet Acompte)')],
      ['Facture n° :', 'FA-2026-0127', '', 'Date : 15/12/2026'],
      ['Acompte déduit :', 'FA-2026-0101 du 02/11/2026'],
      [],
      [H(''), H('HT (DH)'), H('TVA (DH)'), H('TTC (DH)')],
      ['Total de la commande', F('Acompte!B9'), F('ROUND(B6*Acompte!B10/100,2)'), F('B6+C6')],
      ['Moins l’acompte déjà facturé', F('-Acompte!B13'), F('-Acompte!B14'), F('B7+C7')],
      [T('Reste à payer'), F('B6+B7', true), F('C6+C7', true), F('D6+D7', true)],
      [],
      ['Plusieurs taux de TVA sur la commande : faites une facture d’acompte par taux, puis déduisez chaque acompte à son taux.'],
    ],
  },
]);

// 10. Facture d'avoir: modeles/modele-facture-avoir-excel.html.
const avoirLine = (r, ref, label, billed, credited, pu) => [
  ref, label, billed, credited, pu, N(20), F(`ROUND(D${r}*E${r},2)`), F(`ROUND(G${r}*F${r}/100,2)`), F(`G${r}+H${r}`), IF_(`IF(D${r}>C${r},"Dépasse la facture","OK")`),
];
writeWorkbook('modele-facture-avoir-maroc.xlsx', [
  {
    name: 'Avoir',
    widths: [10, 32, 11, 11, 12, 8, 15, 14, 15, 18],
    rows: [
      [B('FACTURE D’AVOIR — modèle Maroc (mosaid.ma)')],
      ['Votre société :', 'SARL Exemple', '', '', 'Avoir n° :', 'AV-2026-0007'],
      ['IF / TP / ICE :', 'IF 00000000 — TP 00000000 — ICE 000000000000000', '', '', 'Date :', '20/12/2026'],
      ['Client :', 'Client Exemple SARL', '', '', 'ICE client :', '000000000000000'],
      ['Facture d’origine :', 'FA-2026-0042 du 05/12/2026', '', '', 'Motif :', 'Retour de marchandise abîmée'],
      [],
      [H('Réf.'), H('Désignation'), H('Qté facturée'), H('Qté de l’avoir'), H('PU HT (DH)'), H('TVA %'), H('Montant HT (DH)'), H('TVA (DH)'), H('Total TTC (DH)'), H('Contrôle')],
      avoirLine(8, 'MAT-01', 'Ciment CPJ 45 (sac de 50 kg)', 200, 8, 72),
      avoirLine(9, 'MAT-02', 'Fer à béton Ø10 (barre de 12 m)', 150, 5, 96),
      avoirLine(10, '', '', 0, 0, 0),
      [],
      ['', '', '', '', '', T('Totaux'), F('SUM(G8:G10)', true), F('SUM(H8:H10)', true), F('SUM(I8:I10)', true)],
      [],
      ['Reprenez les prix et le taux de TVA de la facture d’origine. Le total TTC de l’avoir vient en déduction de ce que le client doit.'],
    ],
  },
]);

// 11. Bordereau de remise de chèques: modeles/modele-bordereau-remise-cheques-excel.html.
const chq = (r, n, num, drawer, bank, date, amount) => [n, num, drawer, bank, date, amount, IF_(`IF(F${r}>0,1,0)`)];
writeWorkbook('modele-bordereau-remise-cheques.xlsx', [
  {
    name: 'Bordereau de remise',
    widths: [6, 16, 30, 18, 14, 16, 10],
    rows: [
      [B('BORDEREAU DE REMISE DE CHÈQUES — modèle (mosaid.ma)')],
      ['Banque :', 'Votre banque', '', 'Bordereau n° :', 'REM-2026-0031'],
      ['Agence :', 'Agence Casablanca Centre', '', 'Date de remise :', '17/12/2026'],
      ['Titulaire du compte :', 'SARL Exemple', '', 'N° de compte (RIB) :', '000 000 0000000000000000 00'],
      [],
      [H('N°'), H('N° du chèque'), H('Tireur (client)'), H('Banque tirée'), H('Date du chèque'), H('Montant (DH)'), H('Compté')],
      chq(7, 1, '4589012', 'Atlas Négoce SARL', 'Banque A', '10/12/2026', 12500),
      chq(8, 2, '0073415', 'Entreprise Souss Travaux', 'Banque B', '11/12/2026', 8740.5),
      chq(9, 3, '1120987', 'Rif Matériaux SARL', 'Banque A', '12/12/2026', 23000),
      chq(10, 4, '5501236', 'Client comptoir (M. Alami)', 'Banque C', '15/12/2026', 4260),
      chq(11, '', '', '', '', '', 0),
      chq(12, '', '', '', '', '', 0),
      [],
      ['', '', '', '', T('Nombre de chèques'), IF_('SUM(G7:G12)')],
      ['', '', '', '', T('Total de la remise (DH)'), F('SUM(F7:F12)', true)],
      [],
      ['Montant total en lettres :', 'mosaid.ma/outils/convertisseur-montant-lettres-ice-tva.html'],
      ['Signature du déposant :', '', '', 'Cachet de la banque :'],
    ],
  },
]);

// 12. Registre du droit de timbre sur les paiements en espèces (CGI 2026, articles 252-I-B and 254-II):
// outils/calculateur-droit-de-timbre-maroc.html. Same figures as the calculator's worked example.
const tb = (r, date, doc, client, total, cash) => [date, doc, client, total, cash, F(`ROUND(E${r}*$B$3/100,2)`), IF_(`IF(E${r}>D${r},"Espèces > facture","OK")`)];
writeWorkbook('modele-droit-timbre-especes.xlsx', [
  {
    name: 'Droit de timbre',
    widths: [12, 16, 24, 18, 18, 16, 18],
    rows: [
      [B('DROIT DE TIMBRE SUR LES PAIEMENTS EN ESPÈCES — CGI 2026, article 252-I-B (mosaid.ma)')],
      ['Mois :', 'novembre 2026'],
      ['Taux (%) :', N(0.25)],
      [],
      [H('Date'), H('Facture / ticket n°'), H('Client'), H('Montant TTC (DH)'), H('Réglé en espèces (DH)'), H('Droit de timbre (DH)'), H('Contrôle')],
      tb(6, '03/11/2026', 'FA-2026-0110', 'Client A', 4800, 4800),
      tb(7, '12/11/2026', 'TK-2026-0458', 'Client comptoir', 1250, 1250),
      tb(8, '25/11/2026', 'FA-2026-0121', 'Client B', 18000, 6000),
      tb(9, '', '', '', 0, 0),
      [],
      ['', '', T('Totaux du mois'), F('SUM(D6:D9)', true), F('SUM(E6:E9)', true), F('SUM(F6:F9)', true)],
      [],
      ['Ne notez que la part réglée en espèces : les quittances réglées par chèque, virement ou mandat sont exonérées sous conditions (article 250-II-2°).'],
      ['Droits d’un mois à verser avant la fin du mois suivant (article 254-II), sur déclaration (article 179-II-2°). À vérifier avec votre comptable.'],
      ['Montants calculés au centime. L’article 167 du CGI pose une règle générale d’arrondi (base à la dizaine de dirhams supérieure, versement au dirham supérieur) : son application à ce droit est à confirmer avec votre comptable.'],
    ],
  },
]);

// 13. Lettre de relance pour facture impayée (Word): modeles/modele-lettre-relance-impaye.html. Three letters, one per page.
// Minimal WordprocessingML: one paragraph per line, bold runs for the subject line, a page break between letters.
function writeDocx(filename, letters) {
  const run = (text, bold = false) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
  const para = (line) => {
    if (line === '') return '<w:p/>';
    const bold = line.startsWith('**');
    return `<w:p>${run(bold ? line.slice(2) : line, bold)}</w:p>`;
  };
  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const body = letters.map((lines) => lines.map(para).join('')).join(pageBreak);
  const entries = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`],
    ['word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="fr-FR"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
</w:styles>`],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body>
</w:document>`],
  ];
  const buf = makeZip(entries);
  writeFileSync(join(outDir, filename), buf);
  console.log(`wrote modeles/files/${filename} (${buf.length} bytes)`);
}

const HEAD = [
  '[Votre société] — [adresse] — ICE [000000000000000] — IF [00000000]',
  '[Téléphone] — [e-mail]',
  '',
  '[Nom ou raison sociale du client]',
  '[Adresse du client]',
  '',
  '[Ville], le [date]',
  '',
];
const FACTS = 'la facture n° [FA-2026-0118] du [16/10/2026], d’un montant de [36 000,00] DH TTC, arrivée à échéance le [15/11/2026]';
const PAID = 'Nous avons reçu un règlement partiel de [10 000,00] DH le [20/11/2026] ; le montant restant dû s’élève à [26 000,00] DH.';
const SIGN = ['', 'Nous vous prions d’agréer, Madame, Monsieur, nos salutations distinguées.', '', '[Nom, fonction et signature]', '', 'Pièce jointe : copie de la facture.'];
writeDocx('modele-lettre-relance-facture-impayee.docx', [
  [
    ...HEAD,
    '**Objet : Relance — facture n° [FA-2026-0118] du [16/10/2026]',
    '',
    'Madame, Monsieur,',
    `Sauf erreur ou omission de notre part, ${FACTS}, n’a pas encore été entièrement réglée. ${PAID}`,
    'Nous vous remercions de bien vouloir procéder au règlement de ce solde dans les meilleurs délais, par virement sur notre compte [RIB] ou par chèque à l’ordre de [Votre société].',
    'Si votre règlement a été effectué entre-temps, nous vous prions de ne pas tenir compte de ce courrier. Pour toute question sur cette facture, vous pouvez nous joindre au [téléphone].',
    ...SIGN,
  ],
  [
    ...HEAD,
    '**Objet : Deuxième relance — facture n° [FA-2026-0118] du [16/10/2026]',
    '',
    'Madame, Monsieur,',
    `Malgré notre courrier du [01/12/2026], ${FACTS}, reste impayée pour partie. ${PAID}`,
    'Nous vous demandons de régler cette somme dans un délai de [8] jours à compter de la réception de la présente lettre, par virement sur notre compte [RIB] ou par chèque à l’ordre de [Votre société].',
    'Si un désaccord sur cette facture explique ce retard, merci de nous le faire savoir par écrit dans ce même délai afin que nous puissions l’examiner.',
    ...SIGN,
  ],
  [
    ...HEAD,
    'Lettre recommandée avec accusé de réception',
    '',
    '**Objet : Mise en demeure de payer — facture n° [FA-2026-0118] du [16/10/2026]',
    '',
    'Madame, Monsieur,',
    `Nos courriers du [01/12/2026] et du [15/12/2026] sont restés sans effet : ${FACTS}, n’est toujours pas entièrement réglée. ${PAID}`,
    'Par la présente, nous vous mettons en demeure de nous payer la somme de [26 000,00] DH dans un délai de [8] jours à compter de la réception de cette lettre.',
    'À défaut de règlement dans ce délai, nous nous réservons le droit d’engager toute action utile au recouvrement de notre créance, sans autre avis.',
    ...SIGN,
  ],
]);

// 14. Modèle d'avenant pour travaux supplémentaires (Word): modeles/modele-avenant-marche-public.html.
// General Moroccan public-procurement template based on CCAG-Travaux (décret n° 2-14-394, articles 12 et 55).
writeDocx('modele-avenant-travaux-supplementaires.docx', [
  [
    '**AVENANT N° [N°] AU MARCHÉ N° [N° du marché / année]',
    'Relatif à : [Objet exact du marché initial]',
    'Travaux supplémentaires (articles 12 et 55 du CCAG-Travaux — modèle indicatif à adapter au CPS)',
    '',
    '**ROYAUME DU MAROC**',
    '[Nom du maître d’ouvrage : administration, collectivité territoriale ou établissement public]',
    '[Direction / Service / Délégation concerné(e)]',
    '',
    '**Article 1 : Identification des parties contractantes**',
    'Entre :',
    'Le maître d’ouvrage : [Dénomination complète], représenté par [Nom, prénom et qualité de l’ordonnateur ou autorité compétente], domicilié à [Adresse complète], ci-après désigné « le Maître d’ouvrage », d’une part,',
    'Et :',
    'L’entreprise titulaire : [Raison sociale], [Forme juridique : SARL, SA, etc.] au capital de [Montant] DH, représentée par [Nom, prénom et qualité], inscrite au RC de [Ville] sous le n° [N°], IF n° [N°], ICE n° [15 chiffres], CNSS n° [N°], taxe professionnelle n° [N°], compte bancaire (RIB 24 chiffres) n° [RIB] ouvert auprès de [Banque et agence], faisant élection de domicile à [Adresse], ci-après désignée « l’Entrepreneur », d’autre part.',
    '(Si groupement : préciser le nom du mandataire et de chaque membre.)',
    '',
    '**Article 2 : Rappel du marché initial**',
    'Vu le marché n° [N° / année], ayant pour objet [Objet exact], exécuté à [Lieu exact d’exécution], conclu à la suite de [Mode de passation et référence], approuvé le [Date] et notifié le [Date] par ordre de service n° [N°].',
    'Montant initial du marché : [Montant HT] DH HT, TVA ([Taux] %) : [Montant TVA] DH, soit [Montant TTC] DH TTC.',
    'Avenants antérieurs déjà approuvés (le cas échéant) : [Néant / Avenant n° 1 de X DH HT].',
    'Délai d’exécution initial : [Nombre] jours calendaires / mois (ordre de service de commencement n° [N°] du [Date]).',
    'Cahier des charges applicable : CCAG-Travaux (décret n° 2-14-394 du 13 mai 2016) et CPS du marché.',
    '',
    '**Article 3 : Objet et motivation de l’avenant**',
    'Le présent avenant n° [N°] a pour objet de constater la nature, les prix et, le cas échéant, le délai d’exécution des travaux supplémentaires imprévus prescrits par ordre de service n° [N°] du [Date], conformément aux articles 12 et 55 du CCAG-Travaux et à l’article 89 du décret n° 2-22-431.',
    'Motif technique détaillé : [Décrire le fait imprévu, l’origine technique, la référence du plan modifié ou du rapport du maître d’œuvre / bureau de contrôle].',
    'Il est attesté que ces travaux : (1) sont accessoires et ne modifient ni l’objet ni le lieu d’exécution du marché initial ; (2) utilisent du matériel déjà mobilisé sur place ; (3) présentent un intérêt de délai ou de bonne exécution à être confiés à l’Entrepreneur ; (4) n’excèdent pas, cumulés avec les éventuels avenants précédents relevant de l’article 55, dix pour cent (10 %) du montant du marché initial.',
    '',
    '**Article 4 : Détail des travaux supplémentaires et prix nouveaux**',
    'Prix n° [Réf.] | Désignation : [Description précise] | Unité : [U] | Quantité : [Q] | PU HT (DH) : [PU] | Total HT (DH) : [Total] | Base du prix : [Analogue art. 55 / Nouveau négocié]',
    'Prix n° [Réf.] | Désignation : [Description précise] | Unité : [U] | Quantité : [Q] | PU HT (DH) : [PU] | Total HT (DH) : [Total] | Base du prix : [Analogue art. 55 / Nouveau négocié]',
    'Total des travaux supplémentaires HT : [Montant HT] DH — TVA ([Taux] %) : [Montant TVA] DH — Total TTC : [Montant TTC] DH.',
    'Part par rapport au montant initial HT : [Pourcentage] % (plafond réglementaire de l’article 55 : 10 %).',
    '',
    '**Article 5 : Nouveau montant total du marché**',
    'Montant initial du marché HT : [Montant] DH HT | TVA : [Montant] DH | TTC : [Montant] DH TTC.',
    'Montant des avenants antérieurs (le cas échéant) HT : [Montant] DH HT.',
    'Montant du présent avenant n° [N°] HT : [Montant] DH HT | TVA : [Montant] DH | TTC : [Montant] DH TTC.',
    'Nouveau montant total du marché arrêté à : [Total HT] DH HT, [Total TVA] DH de TVA, soit [Total TTC] DH TTC.',
    'Arrêté en toutes lettres à la somme de : [Montant TTC en toutes lettres] dirhams toutes taxes comprises.',
    '',
    '**Article 6 : Délai d’exécution supplémentaire**',
    '[Option A : Le délai d’exécution du marché initial reste inchangé.]',
    '[Option B : Un délai supplémentaire de [Nombre] jours calendaires / mois est accordé pour l’exécution des travaux objet du présent avenant. Le délai global du marché est ainsi porté à [Nouveau total] jours calendaires / mois.]',
    '',
    '**Article 7 : Cautionnement définitif et retenue de garantie**',
    'Les dispositions relatives aux garanties pécuniaires prévues par le CPS et le CCAG-Travaux demeurent applicables. [Préciser ici, selon votre CPS, la constitution éventuelle d’un complément de cautionnement définitif et la mise à jour du plafond de la retenue de garantie calculée sur le montant initial augmenté des avenants.]',
    '',
    '**Article 8 : Clauses inchangées**',
    'Toutes les autres clauses, charges et conditions du marché initial n° [N°] non modifiées par le présent avenant demeurent pleinement applicables et produisent tous leurs effets.',
    '',
    '**Article 9 : Approbation, visa et entrée en vigueur**',
    'Conformément à l’article 12 du CCAG-Travaux, le présent avenant ne sera valable et définitif qu’après son approbation par l’autorité compétente et, lorsqu’il est requis, son visa de contrôle préalable. Il sera notifié à l’Entrepreneur par ordre de service.',
    '',
    '**Article 10 : Enregistrement et droits de timbre**',
    'Les formalités et droits d’enregistrement éventuels applicables au présent avenant sont accomplis conformément à la législation fiscale en vigueur et aux stipulations du CPS [À vérifier auprès du service comptable / fiscal].',
    '',
    'Fait à [Ville], le [Date]',
    '',
    'L’Entrepreneur titulaire (Lu et accepté, cachet et signature) : [Nom, qualité]',
    'Le Maître d’ouvrage (Signature et cachet) : [Nom, qualité]',
    'L’Autorité compétente — Approbation (Date, signature et cachet) : [Nom, qualité]',
  ],
]);

