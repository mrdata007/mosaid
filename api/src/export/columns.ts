export type Lang = 'fr' | 'ar';
export type ExportRow = Record<string, unknown>;
export type CellType = 'text' | 'code' | 'int' | 'qty' | 'money' | 'date' | 'datetime' | 'enum';
export interface Column {
  id: string;
  fr: string;
  ar: string;
  type: CellType;
  get(row: ExportRow, lang: Lang): unknown;
  needs?: readonly string[];
}
export interface Table {
  columns: readonly Column[];
  rows: Iterable<ExportRow> | AsyncIterable<ExportRow>;
}
export interface Sheet extends Table {
  name: string;
  subtotals?: boolean;
}

export function column(
  id: string,
  fr: string,
  ar: string,
  type: CellType = 'text',
  field: string | Column['get'] = id,
  needs?: readonly string[],
): Column {
  return { id, fr, ar, type, needs, get: typeof field === 'function' ? field : (row) => row[field] };
}

/** Convert integer centimes to decimal digits without binary floating point. */
export function dirhams(value: unknown): string {
  const n = BigInt(String(value));
  const digits = (n < 0n ? -n : n).toString().padStart(3, '0');
  return (n < 0n ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
}

const dateTime = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Casablanca',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
export function localDate(value: unknown, time = false): string {
  const iso = String(value);
  if (time) return dateTime.format(new Date(iso)).replace(',', '');
  return iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
}
export function display(value: unknown, type: CellType): string {
  if (value == null) return '';
  if (type === 'money') return dirhams(value).replace('.', ',');
  if (type === 'qty') return String(value).replace('.', ',');
  if (type === 'date' || type === 'datetime') return localDate(value, type === 'datetime');
  return String(value);
}
