// node --test landing/tools/seo/modeles/xlsx-rounding.test.mjs
// #455: every shipped workbook keeps LIVE formulas and rounds every money line to the centime, so totals are the
// sum of the displayed lines. No external library: an .xlsx is a ZIP, read here with node:zlib.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const dir = join(import.meta.dirname, '../../../modeles/files');

function unzip(buf) {
  const files = {};
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const lnlen = buf.readUInt16LE(off + 26);
    const lxlen = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize);
    files[name] = (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    p += 46 + nlen + xlen + clen;
  }
  return files;
}
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// sheets of a workbook: [{ name, cells: Map(ref -> { f?: string, v?: number|string }) }]
function readWorkbook(file) {
  const z = unzip(readFileSync(join(dir, file)));
  const names = [...z['xl/workbook.xml'].matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => unesc(m[1]));
  return names.map((name, i) => {
    const xml = z[`xl/worksheets/sheet${i + 1}.xml`];
    const cells = new Map();
    for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const body = m[2] ?? '';
      const f = /<f>([\s\S]*?)<\/f>/.exec(body);
      const v = /<v>([\s\S]*?)<\/v>/.exec(body);
      const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
      const text = /^<c [^>]*\bt="str"/.test(m[0]); // a formula with a text result keeps its cached text
      cells.set(m[1], { f: f ? unesc(f[1]) : undefined, v: v ? (text ? unesc(v[1]) : Number(v[1])) : t ? unesc(t[1]) : undefined });
    }
    return { name, cells };
  });
}

// true when every * or / of the formula sits inside a ROUND( ... ) call
function everyOpRounded(f) {
  const stack = [];
  let i = 0;
  while (i < f.length) {
    const m = /^([A-Z]+)\(/.exec(f.slice(i));
    if (m) { stack.push(m[1]); i += m[0].length; continue; }
    const ch = f[i];
    if (ch === '(') stack.push('(');
    else if (ch === ')') stack.pop();
    else if ((ch === '*' || ch === '/') && !stack.includes('ROUND')) return false;
    i++;
  }
  return true;
}

// Excel ROUND (half away from zero, 15 significant digits) and a small evaluator for the formulas the files use.
const xround = (x, d) => {
  const a = Math.abs(Number(x.toPrecision(15)));
  return Math.sign(x) * Number(Math.round(Number(`${a}e${d}`)) + `e-${d}`);
};
function evaluate(sheet, overrides = {}) {
  const memo = new Map();
  const colIdx = (s) => [...s].reduce((c, ch) => c * 26 + ch.charCodeAt(0) - 64, 0);
  const colName = (n) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const cell = (ref) => {
    if (ref in overrides) return overrides[ref];
    if (memo.has(ref)) return memo.get(ref);
    const c = sheet.cells.get(ref);
    const v = !c ? 0 : c.f ? run(c.f) : typeof c.v === 'number' ? c.v : 0;
    memo.set(ref, v);
    return v;
  };
  const range = (a, b) => {
    const [, ca, ra] = /^([A-Z]+)(\d+)$/.exec(a);
    const [, cb, rb] = /^([A-Z]+)(\d+)$/.exec(b);
    const out = [];
    for (let r = +ra; r <= +rb; r++) for (let c = colIdx(ca); c <= colIdx(cb); c++) out.push(cell(`${colName(c)}${r}`));
    return out;
  };
  const SUM = (...a) => a.flat().reduce((s, x) => s + (typeof x === 'number' ? x : 0), 0);
  const run = (f) => {
    const js = f
      .replace(/\$/g, '')
      .replace(/([A-Z]+\d+):([A-Z]+\d+)/g, (_, a, b) => `R("${a}","${b}")`)
      .replace(/(?<![A-Z"])([A-Z]{1,2}\d+)(?![\d"(])/g, (_, a) => `C("${a}")`);
    return new Function('R', 'C', 'SUM', 'MIN', 'MAX', 'ROUND', `return (${js});`)(range, cell, SUM, Math.min, Math.max, xround);
  };
  return cell;
}

const files = readdirSync(dir).filter((f) => f.endsWith('.xlsx'));
// The only money-free formulas allowed to divide/multiply without ROUND: an hourly RATE (not an amount of a total).
const rateOnly = /^G\d+\/\$B\$3$/;

test('the site ships the twelve workbooks', () => {
  assert.equal(files.length, 12);
});

// SEO plan step 3: the cached values (what a viewer shows before recalculation, computed by build-xlsx.mjs with the same
// formulas) are the worked examples printed on the pages. Checked once in Microsoft Excel too (see the pull request).
const cached = (file, sheetIndex, refs) => {
  const sheet = readWorkbook(file)[sheetIndex];
  return Object.fromEntries(refs.map((r) => [r, sheet.cells.get(r)?.v]));
};
const formulaOf = (file, sheetIndex, ref) => readWorkbook(file)[sheetIndex].cells.get(ref)?.f;

test('attachement: month 218 450,00 DH HT, cumul 347 950,00 DH HT; the 3.4 quantity comes from the Metre sheet', () => {
  assert.deepEqual(cached('modele-attachement-travaux.xlsx', 0, ['H6', 'I6', 'I7', 'G8', 'K11', 'L11', 'M6']), { H6: 450, I6: 37.5, I7: 56.7, G8: 320, K11: 218450, L11: 347950, M6: 'OK' });
  assert.equal(formulaOf('modele-attachement-travaux.xlsx', 0, 'G8'), 'Metre!G9');
  assert.equal(cached('modele-attachement-travaux.xlsx', 1, ['G9']).G9, 320);
});

test('décompte provisoire: TTC 417 540, retenue 41 754 (10 %, cap 93 156), acompte to pay 235 926', () => {
  assert.deepEqual(
    cached('modele-situation-travaux-decompte-btp.xlsx', 0, ['G13', 'G16', 'G17', 'G18', 'G20', 'G22', 'G24', 'G25']),
    { G13: 347950, G16: 69590, G17: 417540, G18: 41754, G20: 375786, G22: 235926, G24: 93156, G25: 'Non' },
  );
  assert.match(formulaOf('modele-situation-travaux-decompte-btp.xlsx', 0, 'G18'), /^MIN\(ROUND\(G17\*\$G\$4\/100,2\),ROUND\(\$G\$2\*\$G\$5\/100,2\)\)$/);
  // the retenue stops growing at 7 % of the contract (CCAG-Travaux, article 64-2)
  const sheet = readWorkbook('modele-situation-travaux-decompte-btp.xlsx')[0];
  const cell = evaluate(sheet, { F8: 1200, F9: 300, F10: 2000 });
  assert.equal(cell('G17'), 1006800);
  assert.equal(cell('G18'), 93156);
});

test('BPDE: 1 109 000,00 HT, TVA 221 800,00, TTC 1 330 800,00 (same prices as the décompte)', () => {
  assert.deepEqual(cached('modele-bpde-dossier-marches-publics.xlsx', 0, ['F5', 'F6', 'F7', 'F8', 'F10', 'F11', 'F12', 'G5']), { F5: 54000, F6: 435000, F7: 320000, F8: 300000, F10: 1109000, F11: 221800, F12: 1330800, G5: 'OK' });
});

test('facture d’acompte: 30 % of 120 000 HT = 36 000 + 7 200 TVA; solde 84 000 HT, 16 800 TVA, 100 800 TTC', () => {
  assert.deepEqual(cached('modele-facture-acompte-maroc-2026.xlsx', 0, ['B13', 'B14', 'B15']), { B13: 36000, B14: 7200, B15: 43200 });
  assert.deepEqual(cached('modele-facture-acompte-maroc-2026.xlsx', 1, ['D6', 'B7', 'C7', 'B8', 'C8', 'D8']), { D6: 144000, B7: -36000, C7: -7200, B8: 84000, C8: 16800, D8: 100800 });
  assert.equal(formulaOf('modele-facture-acompte-maroc-2026.xlsx', 1, 'B7'), '-Acompte!B13');
});

test('facture d’avoir: 8 sacs x 72 + 5 barres x 96 = 1 056,00 HT, 211,20 TVA, 1 267,20 TTC', () => {
  assert.deepEqual(cached('modele-facture-avoir-maroc.xlsx', 0, ['G8', 'H8', 'I8', 'G12', 'H12', 'I12', 'J8']), { G8: 576, H8: 115.2, I8: 691.2, G12: 1056, H12: 211.2, I12: 1267.2, J8: 'OK' });
});

test('bordereau de remise: 4 chèques, 48 500,50 DH', () => {
  assert.deepEqual(cached('modele-bordereau-remise-cheques.xlsx', 0, ['F14', 'F15']), { F14: 4, F15: 48500.5 });
});

test('droit de timbre: 12,00 + 3,13 + 15,00 = 30,13 DH on 12 050 DH paid in cash (rate in B3)', () => {
  assert.deepEqual(cached('modele-droit-timbre-especes.xlsx', 0, ['B3', 'F6', 'F7', 'F8', 'E11', 'F11']), { B3: 0.25, F6: 12, F7: 3.13, F8: 15, E11: 12050, F11: 30.13 });
});

test('lettre de relance: a Word file with three letters (two page breaks) and the worked example', () => {
  const z = unzip(readFileSync(join(dir, 'modele-lettre-relance-facture-impayee.docx')));
  const xml = z['word/document.xml'];
  assert.equal(xml.split('w:type="page"').length - 1, 2);
  for (const s of ['[36 000,00] DH TTC', '[26 000,00] DH', 'Mise en demeure de payer', 'Deuxième relance']) assert.ok(xml.includes(s), s);
});

test('price revision model: live formulas across the two sheets give the worked example of the guide', () => {
  const [saisie, resultat] = readWorkbook('modele-revision-prix-index-bat6.xlsx');
  assert.equal(saisie.name, 'Saisie');
  assert.equal(resultat.name, 'Résultat');
  // inputs are typed values, results are formulas reading the input sheet
  assert.equal(saisie.cells.get('B7').v, 500000);
  assert.equal(saisie.cells.get('C11').v, 252.1);
  assert.equal(saisie.cells.get('D11').v, 251.9);
  for (const ref of ['B3', 'B6', 'B8', 'B9', 'B10']) assert.match(resultat.cells.get(ref).f, /Saisie!/, ref);
  // cached values (what a viewer shows before recalculation): 0,9992 ; 0,9993 ; 499 650 ; -350 (same as the calculator)
  assert.equal(resultat.cells.get('B3').v, 0.9992);
  assert.equal(resultat.cells.get('B6').v, 1);
  assert.match(resultat.cells.get('B7').f, /"OK"/); // text result (this reader keeps numbers only)
  assert.equal(resultat.cells.get('B8').v, 0.9993);
  assert.equal(resultat.cells.get('B9').v, 499650);
  assert.equal(resultat.cells.get('B10').v, -350);
});

for (const file of files) {
  test(`${file}: formulas are live and every product / percentage is rounded per line`, () => {
    let formulas = 0;
    for (const sheet of readWorkbook(file)) {
      for (const [ref, c] of sheet.cells) {
        if (!c.f) continue;
        formulas++;
        assert.ok(rateOnly.test(c.f) || everyOpRounded(c.f), `${file} ${sheet.name}!${ref}: ${c.f} multiplies/divides without ROUND`);
      }
    }
    assert.ok(formulas > 0 || file.startsWith('pack-bl'), `${file} has live formulas`);
  });
}

test('invoice and quote: 100.05 HT at 10 % on two lines = 110.06 + 110.06 = 220.12 TTC (#455)', () => {
  const sheets = readWorkbook('modele-facture-devis-maroc-2026.xlsx');
  const [facture, devis] = sheets;
  const cases = [
    [facture, [8, 9], 'F16', 'F14', 'F15'],
    [devis, [6, 7], 'F11', 'F10', null],
  ];
  for (const [sheet, lines, totalTtc, totalHt, totalTva] of cases) {
    const ov = {};
    for (const r of lines) Object.assign(ov, { [`C${r}`]: 1, [`D${r}`]: 100.05, [`E${r}`]: 10 });
    // the other lines carry quantity 0
    for (const [ref, c] of sheet.cells) if (/^C\d+$/.test(ref) && !(ref in ov) && c.f === undefined && typeof c.v === 'number') ov[ref] = 0;
    const cell = evaluate(sheet, ov);
    assert.equal(cell(`G${lines[0]}`), 110.06, sheet.name);
    assert.equal(cell(`G${lines[1]}`), 110.06, sheet.name);
    assert.equal(xround(cell(totalTtc), 2), 220.12, sheet.name);
    assert.equal(cell(totalHt), 200.1, sheet.name);
    if (totalTva) assert.equal(xround(cell(totalTva), 2), 20.02, sheet.name);
  }
});

test('invoice and quote sweep: the TTC total is always the sum of the rounded TTC lines', () => {
  const [facture, devis] = readWorkbook('modele-facture-devis-maroc-2026.xlsx');
  let seed = 5;
  const rnd = (m) => Math.floor(((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296) * m);
  for (const [sheet, lines, totalTtc] of [[facture, [8, 9, 10, 11, 12], 'F16'], [devis, [6, 7, 8], 'F11']]) {
    for (let i = 0; i < 500; i++) {
      const ov = {};
      for (const r of lines) Object.assign(ov, { [`C${r}`]: 1 + rnd(9), [`D${r}`]: (rnd(100000) + rnd(10) / 10) / 100 + 0.005 * rnd(2), [`E${r}`]: [20, 14, 10, 7, 0][rnd(5)] });
      const cell = evaluate(sheet, ov);
      const cents = (x) => Math.round(x * 100);
      const sumLines = lines.reduce((s, r) => s + cents(cell(`G${r}`)), 0);
      assert.equal(cents(cell(totalTtc)), sumLines, JSON.stringify(ov));
      for (const r of lines) {
        assert.ok(Math.abs(cents(cell(`F${r}`)) / 100 - cell(`F${r}`)) < 1e-9); // HT line already at 2 decimals
        assert.ok(Math.abs(cents(cell(`G${r}`)) / 100 - cell(`G${r}`)) < 1e-9); // TTC line already at 2 decimals
      }
    }
  }
});
