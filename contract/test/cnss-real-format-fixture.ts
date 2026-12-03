// A préétabli with the exact layout of a real AFFEBDS file a company downloaded from Damancom (November 2026), every
// value replaced by an invented one: affiliate 7654321, period 202611, four invented people with valid insured numbers
// (spec §3.3 check digit), the A03 count and control sum (sum of the insured numbers) recomputed.
// What the real file showed, kept here byte for byte:
//   * every record exactly 260 characters;
//   * MIXED line endings: A00 and A01 end with CRLF, the A02 and A03 records with LF, the last record too;
//   * A01: company name at 17, address at 97, city at 217, postal code at 237, a 2-digit code at 243, emission and due
//     dates at 245 and 253; the activity field (57) blank;
//   * A02: surname at 26 (30 characters) then first name at 56 (30), family allowances all zeros (the CNSS pays them
//     directly to this kind of company);
//   * the file name AFFEBDS_<affiliate>_<AAAAMM>.txt (year first).
// Invented names, numbers and dates only: nothing from the real file.

export const REAL_FORMAT_AFFILIATE = '7654321';
export const REAL_FORMAT_PERIOD = '202611';
export const REAL_FORMAT_FILE_NAME = `AFFEBDS_${REAL_FORMAT_AFFILIATE}_${REAL_FORMAT_PERIOD}.txt`;

export interface RealFormatPerson {
  number: string;
  surname: string;
  firstName: string;
}

/** Ascending by insured number, as the CNSS writes them. */
export const REAL_FORMAT_PEOPLE: RealFormatPerson[] = [
  { number: '112345676', surname: 'EXEMPLE', firstName: 'AMINA' },
  { number: '120398451', surname: 'FICTIF', firstName: 'YOUSSEF' },
  { number: '135702465', surname: 'MODELE', firstName: 'SANAA' },
  { number: '198765434', surname: 'ESSAI', firstName: 'KARIM' },
];

/** A record of 260 characters: each piece written at its 1-based position, spaces elsewhere. */
function record(pieces: [number, string][]): string {
  const chars = Array<string>(260).fill(' ');
  for (const [pos, s] of pieces) for (let i = 0; i < s.length; i++) chars[pos - 1 + i] = s[i]!;
  return chars.join('');
}

const n = (v: number | bigint, w: number) => String(v).padStart(w, '0');

/** The seven records, without their line endings. */
export function realFormatLines(): string[] {
  const head = `${REAL_FORMAT_AFFILIATE}${REAL_FORMAT_PERIOD}`;
  const people = REAL_FORMAT_PEOPLE;
  const sum = people.reduce((s, p) => s + BigInt(p.number), 0n);
  return [
    record([[1, `A00${REAL_FORMAT_AFFILIATE}2611007A0`]]),
    record([
      [1, `A01${head}`], [17, 'STE FICTIVE EXEMPLE'], [97, '7 AVENUE IMAGINAIRE ZONE TEST'], [217, 'VILLE FICTIVE'], [237, '99000'],
      [243, '07'], [245, '20261124'], [253, '20261210'],
    ]),
    ...people.map((p) => record([[1, `A02${head}${p.number}`], [26, p.surname], [56, p.firstName], [86, '0'.repeat(20)]])),
    record([[1, `A03${head}${n(people.length, 6)}${n(0, 6)}${n(0, 12)}${n(0, 12)}${n(0, 12)}${n(sum, 15)}`]]),
  ];
}

/** The file's text as the CNSS sent it: CRLF after A00 and A01, LF after every other record (the last one too). */
export function realFormatText(): string {
  return realFormatLines().map((l, i) => `${l}${i < 2 ? '\r\n' : '\n'}`).join('');
}

/** The file's bytes (one byte per character). */
export function realFormatBytes(): Uint8Array {
  return Uint8Array.from(realFormatText(), (c) => c.charCodeAt(0));
}
