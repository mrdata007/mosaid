import { columnLetters } from '../imports/xlsx-write.js';
import { dirhams, localDate, type CellType, type Lang, type Sheet } from './columns.js';
import { zip } from './zip.js';

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const xml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const styleIds = { text: 0, enum: 0, code: 2, int: 0, qty: 3, money: 4, date: 5, datetime: 6 } as const;
const styles = `<styleSheet xmlns="${main}"><numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="0.###"/><numFmt numFmtId="166" formatCode="dd/mm/yyyy"/><numFmt numFmtId="167" formatCode="dd/mm/yyyy hh:mm:ss"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7">${[
  0, 0, 49, 165, 164, 166, 167,
]
  .map(
    (fmt, i) =>
      `<xf numFmtId="${fmt}" fontId="${i === 1 ? 1 : 0}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>`,
  )
  .join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

// An inline string cell (t="inlineStr") is always text: Excel and LibreOffice never evaluate "=1+1" or "@cmd"
// there, so no apostrophe (the CSV writer keeps safeCell: CSV has no cell types). Only the characters XML 1.0
// forbids are dropped, and the cell is cut at Excel's 32,767-character limit.
const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const xlsxText = (value: unknown) => String(value).replace(XML_INVALID, '').slice(0, 32_767);
const textCell = (ref: string, value: unknown, style: number) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(xlsxText(value))}</t></is></c>`;

function cell(ref: string, type: CellType, value: unknown) {
  if (value == null || value === '') return '';
  const style = styleIds[type];
  if (type === 'text' || type === 'code' || type === 'enum') return textCell(ref, value, style);
  let digits = String(value);
  if (type === 'money') digits = dirhams(value);
  if (type === 'date' || type === 'datetime') {
    if (type === 'datetime') {
      const [day, time] = localDate(value, true).split(' ');
      digits = day!.split('/').reverse().join('-') + 'T' + time + 'Z';
    }
    digits = String(25569 + Date.parse(digits) / 86_400_000);
  }
  if (!/^-?\d+(\.\d+)?$/.test(digits)) throw new Error('Invalid numeric export cell: ' + ref);
  return `<c r="${ref}" s="${style}"><v>${digits}</v></c>`;
}

async function* worksheet(sheet: Sheet, lang: Lang) {
  const cols = sheet.columns;
  const letters = cols.map((_, i) => columnLetters(i));
  const money = cols.flatMap((c, i) => (c.type === 'money' ? [letters[i]!] : []));
  yield `<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0" rightToLeft="${lang === 'ar' ? 1 : 0}"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>` +
    cols
      .map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(18, c[lang].length + 3)}" customWidth="1"/>`)
      .join('') +
    '</cols><sheetData><row r="1">' +
    cols.map((c, i) => textCell(letters[i] + '1', c[lang], 1)).join('') +
    '</row>';
  let n = 1;
  for await (const row of sheet.rows) {
    n++;
    yield `<row r="${n}">${cols.map((c, i) => cell(letters[i]! + n, c.type, c.get(row, lang))).join('')}</row>`;
  }
  if (sheet.subtotals !== false && money.length && n > 1) {
    yield `<row r="${n + 1}">${money.map((l) => `<c r="${l}${n + 1}" s="4"><f>SUBTOTAL(109,${l}2:${l}${n})</f></c>`).join('')}</row>`;
  }
  yield `</sheetData><autoFilter ref="A1:${letters.at(-1)}${n}"/></worksheet>`;
}
function relationships(links: readonly [string, string][]) {
  return (
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    links
      .map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${rels}/${type}" Target="${target}"/>`)
      .join('') +
    '</Relationships>'
  );
}
export async function workbook(sheets: readonly Sheet[], lang: Lang): Promise<Buffer> {
  const paths = sheets.map((_, i) => `worksheets/sheet${i + 1}.xml`);
  return zip([
    {
      name: '[Content_Types].xml',
      data:
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        [['workbook.xml', 'sheet.main'], ['styles.xml', 'styles'], ...paths.map((p) => [p, 'worksheet'])]
          .map(([path, type]) => `<Override PartName="/xl/${path}" ContentType="${types}${type}+xml"/>`)
          .join('') +
        '</Types>',
    },
    { name: '_rels/.rels', data: relationships([['officeDocument', 'xl/workbook.xml']]) },
    {
      name: 'xl/workbook.xml',
      data:
        `<workbook xmlns="${main}" xmlns:r="${rels}"><bookViews><workbookView/></bookViews><sheets>` +
        sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
        '</sheets><calcPr fullCalcOnLoad="1"/></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: relationships([...paths.map((p): [string, string] => ['worksheet', p]), ['styles', 'styles.xml']]),
    },
    { name: 'xl/styles.xml', data: styles },
    ...sheets.map((s, i) => ({ name: 'xl/' + paths[i], data: worksheet(s, lang) })),
  ]);
}
