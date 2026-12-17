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
      cells.set(m[1], { f: f ? unesc(f[1]) : undefined, v: v ? Number(v[1]) : t ? unesc(t[1]) : undefined });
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

test('the site ships the seven workbooks', () => {
  assert.equal(files.length, 7);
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
