// CNSS e-BDS (1120) on the layout of a real préétabli (cnss-real-format-fixture.ts: a real file's layout, mixed CRLF / LF
// line endings, every value invented). The importer reads it as the API and the phone do (bytes -> preetabliTextOf ->
// parsePreetabli), checks the A03 count and control sum, keeps the file name's AAAAMM period, and the BDS built from it
// passes the spec's own checks (readBds).
import { describe, expect, it } from 'vitest';
import {
  bdsFileName,
  cnssAffiliateValid,
  cnssInsuredValid,
  parsePreetabli,
  planBds,
  preetabliTextOf,
  readBds,
  type BdsInput,
  type BdsPersonInput,
} from '../src/index.js';
import {
  REAL_FORMAT_AFFILIATE,
  REAL_FORMAT_FILE_NAME,
  REAL_FORMAT_PEOPLE,
  REAL_FORMAT_PERIOD,
  realFormatBytes,
  realFormatLines,
  realFormatText,
} from './cnss-real-format-fixture.js';

const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const field = (l: string, pos: number, len: number) => l.slice(pos - 1, pos - 1 + len);

function parsed() {
  const r = parsePreetabli(preetabliTextOf(realFormatBytes()));
  if (!r.ok) throw new Error(`refused: ${r.error} line ${r.line}`);
  return r.value;
}

describe('a real préétabli layout (invented values)', () => {
  it('the fixture is what the real file is: 7 records of 260, CRLF after A00 and A01, LF after the rest, last LF', () => {
    const text = realFormatText();
    expect(text.length).toBe(7 * 260 + 2 * 2 + 5);
    expect(text.split('\r\n')).toHaveLength(3);
    expect(text.endsWith('\n') && !text.endsWith('\r\n')).toBe(true);
    for (const l of realFormatLines()) expect(l).toHaveLength(260);
    expect(cnssAffiliateValid(REAL_FORMAT_AFFILIATE)).toBe(true);
    for (const p of REAL_FORMAT_PEOPLE) expect(cnssInsuredValid(p.number)).toBe(true);
  });

  it('is accepted from its bytes with the mixed endings, every line kept as 260 characters without CR', () => {
    const v = parsed();
    expect(v).toMatchObject({
      transferId: `${REAL_FORMAT_AFFILIATE}2611007`, affiliate: REAL_FORMAT_AFFILIATE, period: REAL_FORMAT_PERIOD,
      companyName: 'STE FICTIVE EXEMPLE', emissionDate: '20261124', dueDate: '20261210',
    });
    expect(v.lines).toEqual(realFormatLines());
    for (const l of v.lines) expect(l).not.toMatch(/[\r\n]/);
    expect(v.persons.map((p) => [p.number, p.name.replace(/ +/g, ' '), p.children, p.afToPay, p.afToDeduct, p.afNet])).toEqual(
      REAL_FORMAT_PEOPLE.map((p) => [p.number, `${p.surname} ${p.firstName}`, 0, 0, 0, 0]),
    );
  });

  it('the same file is accepted with LF only, CRLF only, and a UTF-8 BOM: the same lines each time', () => {
    const lines = realFormatLines();
    const variants = [
      lines.map((l) => `${l}\n`).join(''),
      lines.map((l) => `${l}\r\n`).join(''),
      `ï»¿${realFormatText()}`,
      lines.join('\r\n'),
    ];
    for (const v of variants) {
      const r = parsePreetabli(preetabliTextOf(bytesOf(v)));
      expect(r.ok && r.value.lines).toEqual(lines);
    }
  });

  it('A03: the count of insured and the control sum (sum of the 9-digit numbers) are checked', () => {
    const v = parsed();
    expect(Number(field(v.a03, 17, 6))).toBe(REAL_FORMAT_PEOPLE.length);
    expect(BigInt(field(v.a03, 65, 15))).toBe(REAL_FORMAT_PEOPLE.reduce((s, p) => s + BigInt(p.number), 0n));
    const lines = realFormatLines();
    const a03 = lines[6]!;
    const withA03 = (l: string) => [...lines.slice(0, 6), l].map((x, i) => `${x}${i < 2 ? '\r\n' : '\n'}`).join('');
    const count = `${a03.slice(0, 16)}000005${a03.slice(22)}`;
    expect(parsePreetabli(withA03(count))).toEqual({ ok: false, error: 'recap_mismatch', line: 7 });
    const sum = BigInt(field(a03, 65, 15)) + 1n;
    const ctrl = `${a03.slice(0, 64)}${String(sum).padStart(15, '0')}${a03.slice(79)}`;
    expect(parsePreetabli(withA03(ctrl))).toEqual({ ok: false, error: 'recap_mismatch', line: 7 });
    // One insured number changed (still ascending): the control sum no longer matches.
    const moved = lines.map((l, i) => (i === 5 ? `${l.slice(0, 16)}198765435${l.slice(25)}` : l));
    expect(parsePreetabli(moved.map((x, i) => `${x}${i < 2 ? '\r\n' : '\n'}`).join(''))).toEqual({ ok: false, error: 'recap_mismatch', line: 7 });
  });

  it('the file name carries the period as AAAAMM; the BDS name keeps that order', () => {
    const token = /^AFFEBDS_([0-9]{7})_([0-9]{6})\.txt$/.exec(REAL_FORMAT_FILE_NAME);
    expect(token?.[1]).toBe(parsed().affiliate);
    expect(token?.[2]).toBe(parsed().period);
    expect(bdsFileName(REAL_FORMAT_AFFILIATE, REAL_FORMAT_PERIOD, REAL_FORMAT_FILE_NAME)).toBe(`DS_${REAL_FORMAT_AFFILIATE}_202611.txt`);
  });
});

describe('the BDS built from it', () => {
  // Invented monthly salaries, 26 days each (full month); the last two are above the 6 000 DH ceiling.
  const salaries = [3_400_00, 5_200_00, 9_100_00, 24_000_00];
  const people: BdsPersonInput[] = REAL_FORMAT_PEOPLE.map((p, i) => ({
    employeeId: `b0000000-0000-4000-8000-00000000000${i + 1}`, name: `${p.firstName} ${p.surname}`, cnssNumber: p.number, leftOn: null,
    payslips: 1, subject: true, days: 26, realCentimes: salaries[i]!, cappedCentimes: Math.min(salaries[i]!, 6_000_00),
  }));
  const input = (o: Partial<BdsInput> = {}): BdsInput => ({
    year: 2026, month: 11, companyAffiliate: REAL_FORMAT_AFFILIATE, preetabli: { fileName: REAL_FORMAT_FILE_NAME, lines: parsed().lines },
    people, postedRuns: 1, openRuns: 0,
    posted: {
      payslips: 4, days: 104, realCentimes: salaries.reduce((s, x) => s + x, 0),
      cappedCentimes: salaries.reduce((s, x) => s + Math.min(x, 6_000_00), 0),
    },
    ceilingCentimes: 6_000_00,
    ...o,
  });

  it('is valid per the spec: B00 B01 4 x B02 B03 B04 B05 B06, 260 + LF, totals and control sums right', () => {
    // Family allowances are all zero here: nothing to confirm, the file comes without the confirmation.
    const plan = planBds(input({ afConfirmed: false }));
    expect(plan.refusals).toEqual([]);
    expect(plan.fileName).toBe(`DS_${REAL_FORMAT_AFFILIATE}_202611.txt`);
    const content = plan.content!;
    expect(content).not.toContain('\r');
    const lines = content.slice(0, -1).split('\n');
    expect(lines.map((l) => l.slice(0, 3))).toEqual(['B00', 'B01', 'B02', 'B02', 'B02', 'B02', 'B03', 'B04', 'B05', 'B06']);
    for (const l of lines) expect(l).toHaveLength(260);
    expect(lines[0]).toBe(`B00${REAL_FORMAT_AFFILIATE}2611007B0`.padEnd(260, ' '));
    expect(lines[1]).toBe(`B01${realFormatLines()[1]!.slice(3)}`);
    // Each B02 repeats its A02 (positions 4 to 105) byte for byte, then: AF handed back 0, 26 days, real, capped, blank situation.
    realFormatLines().slice(2, 6).forEach((a02, i) => {
      const b02 = lines[2 + i]!;
      expect(b02.slice(3, 105)).toBe(a02.slice(3, 105));
      const real = salaries[i]!;
      const capped = Math.min(real, 6_000_00);
      expect(field(b02, 106, 6)).toBe('000000');
      expect(field(b02, 112, 2)).toBe('26');
      expect(Number(field(b02, 114, 13))).toBe(real);
      expect(Number(field(b02, 127, 9))).toBe(capped);
      expect(field(b02, 136, 2)).toBe('  ');
      expect(BigInt(field(b02, 138, 19))).toBe(BigInt(REAL_FORMAT_PEOPLE[i]!.number) + 26n + BigInt(real) + BigInt(capped));
    });
    // B03 repeats A03 (count 4, the control sum of the numbers), then the employer's totals.
    expect(lines[6]!.slice(3, 79)).toBe(realFormatLines()[6]!.slice(3, 79));
    expect(plan.totals).toEqual({ b02: 4, b04: 0, days: 104, realCentimes: 41_700_00, cappedCentimes: 20_600_00, afReverseCentimes: 0 });
    expect(readBds(content)).toEqual({ ok: true, totals: plan.totals });
  });

  it('a préétabli person with no Mosaid employee is refused by name, never dropped', () => {
    const plan = planBds(input({ people: people.slice(1), posted: { payslips: 3, days: 78, realCentimes: 38_300_00, cappedCentimes: 17_200_00 } }));
    expect(plan.content).toBeNull();
    expect(plan.refusals).toContainEqual(expect.objectContaining({ code: 'preetabli_person_unknown', number: REAL_FORMAT_PEOPLE[0]!.number }));
  });
});
