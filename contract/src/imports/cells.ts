// One cell of an imported file, as the server hands it on after parsing (plan D3). XLSX date cells
// arrive as plain days 'YYYY-MM-DD' (strings); formulas are never evaluated (their saved value is
// read as data). Blank cells are null.
import { z } from 'zod';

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

/**
 * BUG-7: put by the file reader in the place of a cell that holds a formula with no saved value (a file
 * written by a program and never saved by Excel). Never a real value: a line with it in a MAPPED column is
 * refused formula_no_value on that column; in a column mapped to nothing it counts as blank. Screens and
 * the refused-lines file never show it as typed.
 */
export const FORMULA_NO_VALUE = '⁣#FORMULE';
export const isFormulaNoValue = (c: unknown): boolean => c === FORMULA_NO_VALUE;

/** BUG-1: the first rows looked at for the header (title rows, merged cells, empty rows above it). */
export const HEADER_SCAN_ROWS = 10;

/** BUG-2: one sheet of an uploaded workbook, as the screen lists them. */
export const ImportSheetInfo = z.strictObject({ name: z.string(), hidden: z.boolean(), empty: z.boolean() });
export type ImportSheetInfo = z.infer<typeof ImportSheetInfo>;

/**
 * What the upload answers about the file besides the job (POST /v1/imports; added to ImportUploadAnswer):
 * the sheets (none for a CSV), the header line chosen and the lines the person may choose instead (each with
 * its first cells), and the hidden columns left out (their headers).
 */
export const ImportUploadFileInfo = z.strictObject({
  sheets: z.array(ImportSheetInfo),
  headerRow: z.number().int(),
  headerChoices: z.array(z.strictObject({ row: z.number().int(), text: z.string() })),
  hiddenColumns: z.array(z.string()),
});
export type ImportUploadFileInfo = z.infer<typeof ImportUploadFileInfo>;

/** Upload query additions: read this sheet / take this line as the header (the screen's "read again"). */
export const ImportUploadReparse = z.strictObject({
  sheet: z.string().min(1).max(100).optional(),
  headerRow: z
    .string()
    .regex(/^\d{1,2}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(HEADER_SCAN_ROWS))
    .optional(),
});
