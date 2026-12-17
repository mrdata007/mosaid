// Generates 7 real, formula-backed .xlsx templates for mosaid.ma/modeles/files/.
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
      ['Mode de règlement :', 'Virement / Chèque / LCN / Espèces (droit de timbre 0,25 % si espèces)'],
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

// 2. Attachement, Situation de Travaux & Décompte Provisoire BTP
writeWorkbook('modele-situation-travaux-decompte-btp.xlsx', [
  {
    name: 'Décompte Provisoire BTP',
    widths: [10, 34, 8, 26, 14, 12, 26, 16, 16],
    rows: [
      [B('SITUATION DE TRAVAUX & DÉCOMPTE PROVISOIRE BTP — CCAG-T Maroc (mosaid.ma)')],
      ['Marché n° :', 'MP-2026-01', '', 'Montant Marché TTC (DH) :', 1500000, '', 'Plafond RG (montant) :', F('ROUND(E2*H3/100,2)', true)],
      ['Décompte n° :', 'DP n° 02', '', 'RG cumulée antérieure :', 35000, '', 'Taux plafond RG (%) :', 7],
      ['', '', '', 'Taux de TVA (%) :', 20, '', 'Taux RG par décompte (%) :', 10],
      [H('N° Prix'), H('Désignation des travaux'), H('Unité'), H('Qté Marché'), H('PU HT (DH)'), H('Qté antér.'), H('Qté période'), H('Cumul HT (DH)'), H('Période HT (DH)')],
      ['1.1', 'Terrassements généraux', 'm³', 500, 95, 300, 150, F('ROUND((F6+G6)*E6,2)'), F('ROUND(G6*E6,2)')],
      ['1.2', 'Béton armé fondations', 'm³', 220, 1450, 80, 90, F('ROUND((F7+G7)*E7,2)'), F('ROUND(G7*E7,2)')],
      ['1.3', 'Maçonnerie agglos 15 cm', 'm²', 800, 160, 0, 320, F('ROUND((F8+G8)*E8,2)'), F('ROUND(G8*E8,2)')],
      ['1.4', 'Enduit ciment intérieur/extérieur', 'm²', 1600, 75, 0, 400, F('ROUND((F9+G9)*E9,2)'), F('ROUND(G9*E9,2)')],
      [],
      ['', '', '', '', '', '', T('Total HT'), F('SUM(H6:H9)', true), F('SUM(I6:I9)', true)],
      ['', '', '', '', '', '', T('TVA (taux en E4)'), F('ROUND(H11*$E$4/100,2)', true), F('ROUND(I11*$E$4/100,2)', true)],
      ['', '', '', '', '', '', T('Total TTC'), F('H11+H12', true), F('I11+I12', true)],
      ['', '', '', '', '', '', T('RG prélevée (taux H4, plafond H2)'), '', F('MIN(ROUND(I13*$H$4/100,2),MAX(0,H2-E3))', true)],
      ['', '', '', '', '', '', T('Net à payer (DH)'), '', F('I13-I14', true)],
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

// 4. BPDE & Checklist Dossier Administratif (Marchés Publics)
writeWorkbook('modele-bpde-dossier-marches-publics.xlsx', [
  {
    name: 'BPDE',
    widths: [10, 42, 10, 12, 16, 18],
    rows: [
      [B('BORDEREAU DES PRIX — DÉTAIL ESTIMATIF (BPDE — Décret 2-22-431 — mosaid.ma)')],
      ['Appel d’offres n° :', 'AO-2026-XXX', '', 'Maître d’ouvrage :', 'Administration / Commune'],
      ['Taux de TVA (%) :', 20],
      [H('N° Prix'), H('Désignation des prestations'), H('Unité'), H('Quantité'), H('PU HT (DH)'), H('Prix Total HT (DH)')],
      ['1', 'Installation et repli de chantier', 'Forfait', 1, 25000, F('ROUND(D5*E5,2)')],
      ['2', 'Fourniture et pose menuiserie aluminium', 'm²', 180, 1150, F('ROUND(D6*E6,2)')],
      ['3', 'Peinture acrylique deux couches', 'm²', 950, 68, F('ROUND(D7*E7,2)')],
      ['4', 'Électricité et appareillage', 'Lot', 1, 64000, F('ROUND(D8*E8,2)')],
      [],
      ['', '', '', '', T('Total HT'), F('SUM(F5:F8)', true)],
      ['', '', '', '', T('TVA (taux en B3)'), F('ROUND(F10*$B$3/100,2)', true)],
      ['', '', '', '', T('Total TTC (DH)'), F('F10+F11', true)],
    ],
  },
  {
    name: 'Checklist Dossier Admin',
    widths: [8, 44, 24, 16],
    rows: [
      [B('CHECKLIST DOSSIER ADMINISTRATIF & TECHNIQUE (Arrêté 1689-23 / PMMP)')],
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
const N = (v) => ({ v, s: 0 });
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
