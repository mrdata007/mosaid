// One cell of an imported file, as the server hands it on after parsing (plan D3). XLSX date cells
// arrive as plain days 'YYYY-MM-DD' (strings); formulas are never evaluated (their saved value is
// read as data). Blank cells are null.
export type ImportCell = string | number | boolean | null;

/** Why an uploaded file was refused before any row was looked at. */
export const IMPORT_FILE_ERRORS = [
  'too_large',
  'old_xls',
  'unsupported_type',
  'unsafe_file',
  'too_many_rows',
  'too_many_columns',
  'cell_too_long',
  'parse_timeout',
  'parser_busy',
  'empty_file',
  'bad_encoding',
] as const;

export type ImportFileErrorCode = (typeof IMPORT_FILE_ERRORS)[number];
