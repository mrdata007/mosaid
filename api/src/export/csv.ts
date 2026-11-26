import { safeCell } from '../imports/xlsx-write.js';
import { display, type Lang, type Table } from './columns.js';

const quote = (s: string) => (/[;"\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s);

export async function* csv(table: Table, lang: Lang): AsyncGenerator<string> {
  yield '\ufeff' + table.columns.map((c) => quote(safeCell(c[lang]))).join(';') + '\r\n';
  for await (const row of table.rows) {
    yield table.columns
      .map((c) => {
        const value = display(c.get(row, lang), c.type);
        return quote(['text', 'code', 'enum'].includes(c.type) ? safeCell(value) : value);
      })
      .join(';') + '\r\n';
  }
}
