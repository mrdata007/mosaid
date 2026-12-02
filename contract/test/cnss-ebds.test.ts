// CNSS e-BDS (1120): the préétabli reader, the BDS writer and its read-back, on the spec's own worked example
// (docs/superpowers/specs/2026-12-01-cnss-ebds-edi.md §5). Invented people and figures only.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  CNSS_INTERNAL_OPS,
  CNSS_OPS,
  cnssAffiliateOf,
  cnssAffiliateValid,
  cnssInsuredOf,
  cnssInsuredValid,
  cnssNameOf,
  isPayrollOp,
  latin1Of,
  parsePreetabli,
  bdsFileName,
  planBds,
  preetabliTextOf,
  readBds,
  type BdsInput,
  type BdsPersonInput,
} from '../src/index.js';
import { preetabliLines, preetabliText } from './cnss-fixture.js';

const ALAMI = 'a0000000-0000-4000-8000-000000000001';
const BENNANI = 'a0000000-0000-4000-8000-000000000002';
const NEWBIE = 'a0000000-0000-4000-8000-000000000003';

const person = (o: Partial<BdsPersonInput> & Pick<BdsPersonInput, 'employeeId' | 'name'>): BdsPersonInput => ({
  cnssNumber: null, leftOn: null, payslips: 1, subject: true, days: 26, realCentimes: 0, cappedCentimes: 0, ...o,
});

/** The worked example: Alami 26 days 4 500 DH; Bennani 22 days 8 000 DH capped at 6 000 DH. */
function example(o: Partial<BdsInput> = {}): BdsInput {
  const people = o.people ?? [
    person({ employeeId: ALAMI, name: 'Zakaria Alami', cnssNumber: '123456785', days: 26, realCentimes: 450_000, cappedCentimes: 450_000 }),
    person({ employeeId: BENNANI, name: 'Fatima Bennani', cnssNumber: '150077249', days: 22, realCentimes: 800_000, cappedCentimes: 600_000 }),
  ];
  const paid = people.filter((p) => p.payslips > 0 && p.subject);
  return {
    year: 2026, month: 11, companyAffiliate: '2468107', preetabli: { fileName: 'AFFEBDS_2468107_202611.txt', lines: preetabliLines() },
    people, postedRuns: 1, openRuns: 0,
    posted: {
      payslips: paid.length, days: paid.reduce((s, p) => s + p.days, 0), realCentimes: paid.reduce((s, p) => s + p.realCentimes, 0),
      cappedCentimes: paid.reduce((s, p) => s + p.cappedCentimes, 0),
    },
    ceilingCentimes: 600_000,
    afConfirmed: true,
    ...o,
  };
}

const sp = (k: number) => ' '.repeat(k);

describe('numbers and names', () => {
  it('check digits as the spec computes them (§3.3, §5)', () => {
    expect(cnssAffiliateValid('2468107')).toBe(true);
    expect(cnssAffiliateValid('2468108')).toBe(false);
    expect(cnssInsuredValid('123456785')).toBe(true);
    expect(cnssInsuredValid('150077249')).toBe(true);
    expect(cnssInsuredValid('150077248')).toBe(false);
    expect(cnssInsuredValid('100000000')).toBe(false);
    expect(cnssInsuredValid('223456785')).toBe(false);
  });

  it('Mosaid numbers to CNSS numbers: digits only, left zeros', () => {
    expect(cnssInsuredOf('123 456 785')).toBe('123456785');
    expect(cnssInsuredOf('12345')).toBe('000012345');
    expect(cnssInsuredOf('TPOST0001')).toBeNull();
    expect(cnssInsuredOf(null)).toBeNull();
    expect(cnssAffiliateOf('246-8107')).toBe('2468107');
    expect(cnssAffiliateOf('12345678')).toBeNull();
  });

  it('an entrant name in capitals A-Z, digits and single spaces (accents dropped, 60 at most)', () => {
    expect(cnssNameOf('Zakaria El-Ouafi Aït Bénali')).toBe('ZAKARIA EL OUAFI AIT BENALI');
    expect(cnssNameOf('سعيد')).toBe('');
    expect(cnssNameOf('x'.repeat(80))).toHaveLength(60);
  });
});

describe('préétabli', () => {
  it('reads the fictitious file (LF or CRLF), keeps each line as received', () => {
    for (const eol of ['\n', '\r\n'] as const) {
      const r = parsePreetabli(preetabliText({ eol }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value).toMatchObject({ transferId: '20261115000001', affiliate: '2468107', period: '202611', companyName: 'ATELIER EXEMPLE SARL',
        emissionDate: '20261115', dueDate: '20261210' });
      expect(r.value.persons.map((p) => [p.number, p.name, p.children, p.afToPay, p.afNet])).toEqual([
        ['123456785', 'ALAMI ZAKARIA', 2, 30000, 30000], ['150077249', 'BENNANI FATIMA', 0, 0, 0]]);
      expect(r.value.lines).toEqual(preetabliLines());
    }
  });

  it('a line cut in its filler is padded back; a line cut in its data is refused', () => {
    const lines = preetabliLines();
    const cut = lines.map((l, i) => (i === 0 || i === 2 ? l.trimEnd() : l)).join('\n');
    const r = parsePreetabli(cut);
    expect(r.ok && r.value.lines).toEqual(lines);
    expect(parsePreetabli(lines.map((l, i) => (i === 1 ? l.slice(0, 200) : l)).join('\n'))).toEqual({ ok: false, error: 'line_too_long', line: 2 });
  });

  it('refuses what is not a préétabli, with the line', () => {
    const lines = preetabliLines();
    expect(parsePreetabli('')).toEqual({ ok: false, error: 'empty', line: null });
    expect(parsePreetabli(lines.slice(1).join('\n'))).toMatchObject({ ok: false, error: 'bad_structure', line: 1 });
    expect(parsePreetabli([lines[0], lines[2], lines[1], lines[3], lines[4]].join('\n'))).toMatchObject({ ok: false, error: 'bad_structure' });
    expect(parsePreetabli([lines[0], lines[1], lines[3], lines[2], lines[4]].join('\n'))).toEqual({ ok: false, error: 'unsorted', line: 4 });
    expect(parsePreetabli(preetabliText({ badRecap: true }))).toEqual({ ok: false, error: 'recap_mismatch', line: 5 });
    expect(parsePreetabli(lines.map((l, i) => (i === 2 ? `${l.slice(0, 10)}202612${l.slice(16)}` : l)).join('\n')))
      .toEqual({ ok: false, error: 'mixed_header', line: 3 });
    expect(parsePreetabli(lines.map((l, i) => (i === 2 ? `${l.slice(0, 85)}X${l.slice(86)}` : l)).join('\n')))
      .toEqual({ ok: false, error: 'bad_number', line: 3 });
    expect(parsePreetabli(lines.map((l, i) => (i === 2 ? `${l.slice(0, 30)}\u0001${l.slice(31)}` : l)).join('\n')))
      .toEqual({ ok: false, error: 'bad_character', line: 3 });
    expect(parsePreetabli(`${lines.join('\n')}${'x'.repeat(10)}`)).toMatchObject({ ok: false });
  });

  it('latin1: a byte above 127 stays one character', () => {
    expect(latin1Of(new Uint8Array([0x41, 0xc9, 0xff]))).toBe('AÉÿ');
  });
});

describe('BDS: round trip on the worked example', () => {
  it('fictitious préétabli in, BDS out: 8 records of 260 characters + LF, the spec\'s exact lines and totals', () => {
    const plan = planBds(example());
    expect(plan.refusals).toEqual([]);
    expect(plan.fileName).toBe('DS_2468107_202611.txt');
    const content = plan.content!;
    expect(content.endsWith('\n')).toBe(true);
    expect(content).not.toContain('\r');
    const lines = content.slice(0, -1).split('\n');
    expect(lines.map((l) => l.slice(0, 3))).toEqual(['B00', 'B01', 'B02', 'B02', 'B03', 'B04', 'B05', 'B06']);
    for (const l of lines) expect(l).toHaveLength(260);
    expect(content.length).toBe(8 * 261);
    // §5, character for character.
    expect(lines[0]).toBe(`B0020261115000001B0${sp(241)}`);
    expect(lines[1]).toBe(`B01${preetabliLines()[1]!.slice(3)}`);
    expect(lines[2]).toBe(`B022468107202611123456785ALAMI ZAKARIA${sp(47)}02030000000000030000030000260000000450000000450000  0000000000124386811${sp(104)}`);
    expect(lines[3]).toBe(`B022468107202611150077249BENNANI FATIMA${sp(46)}00000000000000000000000000220000000800000000600000  0000000000151477271${sp(104)}`);
    expect(lines[4]).toBe(`B03246810720261100000200000200000003000000000000000000000003000000000027353403400000003000000004800000000125000000000010500000000000000275864082${sp(116)}`);
    expect(lines[5]).toBe(`B042468107202611${sp(9)}${sp(60)}${sp(8)}00${'0'.repeat(13)}${'0'.repeat(9)}${'0'.repeat(19)}${sp(124)}`);
    expect(lines[6]).toBe(`B052468107202611000000${'0'.repeat(15)}000000${'0'.repeat(15)}${'0'.repeat(13)}${'0'.repeat(19)}${sp(170)}`);
    expect(lines[7]).toBe(`B06246810720261100000200000027353403400004800000000125000000000010500000000000000275864082${sp(170)}`);
    // Totals = the posted payslips; counts right.
    expect(plan.totals).toEqual({ b02: 2, b04: 0, days: 48, realCentimes: 1_250_000, cappedCentimes: 1_050_000, afReverseCentimes: 30_000 });
    expect(readBds(content)).toEqual({ ok: true, totals: plan.totals });
  });

  it('an entrant (paid, not on the préétabli) goes in B04 by number, B05 and B06 add up', () => {
    const people = [
      ...example().people,
      person({ employeeId: NEWBIE, name: 'Saïd Démo-Fictif', cnssNumber: '123456793', days: 10, realCentimes: 120_000, cappedCentimes: 120_000 }),
    ];
    expect(cnssInsuredValid('123456793')).toBe(true);
    const plan = planBds(example({ people }));
    expect(plan.refusals).toEqual([]);
    expect(plan.unmatched.employees).toEqual([{ employeeId: NEWBIE, name: 'Saïd Démo-Fictif', cnssNumber: '123456793' }]);
    const lines = plan.content!.slice(0, -1).split('\n');
    expect(lines).toHaveLength(8);
    const ctr = 123456793 + 10 + 120_000 + 120_000;
    expect(lines[5]).toBe(`B042468107202611123456793${'SAID DEMO FICTIF'.padEnd(60, ' ')}${sp(8)}10${'120000'.padStart(13, '0')}${'120000'.padStart(9, '0')}`
      + `${String(ctr).padStart(19, '0')}${sp(124)}`);
    expect(lines[6]).toBe(`B052468107202611000001${'123456793'.padStart(15, '0')}000010${'120000'.padStart(15, '0')}${'120000'.padStart(13, '0')}`
      + `${String(ctr).padStart(19, '0')}${sp(170)}`);
    expect(readBds(plan.content!)).toEqual({ ok: true, totals: { b02: 2, b04: 1, days: 58, realCentimes: 1_370_000, cappedCentimes: 1_170_000, afReverseCentimes: 30_000 } });
    expect(plan.totals.realCentimes).toBe(1_370_000);
  });

  it('a person on the préétabli who left and has no payslip is declared SO, zero days and salary, AF handed back', () => {
    const people = [example().people[0]!, person({ employeeId: BENNANI, name: 'Fatima Bennani', cnssNumber: '150077249', payslips: 0, days: 0, leftOn: '2026-10-31' })];
    const plan = planBds(example({ people }));
    expect(plan.refusals).toEqual([]);
    const b02 = plan.content!.split('\n')[3]!;
    expect(b02.slice(105, 156)).toBe(`000000000000000000000000000000SO${String(150077249 + 1).padStart(19, '0')}`);
  });

  it('the header and each préétabli field go back byte for byte (an accent in A01 stays the same byte)', () => {
    const lines = preetabliLines({ companyName: 'ATELIER ÉCOLE SARL' });
    const plan = planBds(example({ preetabli: { fileName: 'x.txt', lines } }));
    expect(plan.content!.split('\n')[1]).toBe(`B01${lines[1]!.slice(3)}`);
    expect(Buffer.from(plan.content!, 'latin1').includes(Buffer.from([0xc9]))).toBe(true);
    expect(Buffer.from(plan.content!, 'latin1')).toHaveLength(8 * 261);
  });
});

describe('BDS: named refusals', () => {
  const codes = (i: BdsInput) => planBds(i).refusals;

  it('no préétabli, another month, another affiliate, no company number', () => {
    expect(codes(example({ preetabli: null }))).toEqual([{ code: 'preetabli_missing' }]);
    expect(codes(example({ preetabli: { fileName: 'x', lines: preetabliLines({ period: '202610' }) } }))).toContainEqual({ code: 'preetabli_other_month' });
    expect(codes(example({ companyAffiliate: '1234567' }))).toContainEqual({ code: 'preetabli_other_affiliate' });
    expect(codes(example({ companyAffiliate: null }))).toContainEqual({ code: 'company_cnss_missing' });
    expect(planBds(example({ preetabli: null })).content).toBeNull();
  });

  it('runs: one still open, or none posted', () => {
    expect(codes(example({ openRuns: 1 }))).toContainEqual({ code: 'run_not_posted' });
    expect(codes(example({ postedRuns: 0, people: [] }))).toContainEqual({ code: 'no_posted_run' });
  });

  it('a paid person with no CNSS number, or a wrong one, is named', () => {
    const people = [...example().people, person({ employeeId: NEWBIE, name: 'Sans Numéro', days: 5, realCentimes: 50_000, cappedCentimes: 50_000 })];
    expect(codes(example({ people }))).toEqual([{ code: 'employee_cnss_missing', name: 'Sans Numéro' }]);
    const wrong = [...example().people, person({ employeeId: NEWBIE, name: 'Faux Numéro', cnssNumber: '123456789', days: 5, realCentimes: 50_000, cappedCentimes: 50_000 })];
    expect(codes(example({ people: wrong }))).toEqual([{ code: 'employee_cnss_invalid', name: 'Faux Numéro', number: '123456789' }]);
  });

  it('préétabli people: unknown to Mosaid, or known but unpaid and still employed; listed both ways', () => {
    const plan = planBds(example({ people: [example().people[0]!] }));
    expect(plan.refusals).toEqual([{ code: 'preetabli_person_unknown', name: 'BENNANI FATIMA', number: '150077249' }]);
    expect(plan.unmatched.preetabli).toEqual([{ number: '150077249', name: 'BENNANI FATIMA' }]);
    const unpaid = [example().people[0]!, person({ employeeId: BENNANI, name: 'Fatima Bennani', cnssNumber: '150077249', payslips: 0 })];
    expect(codes(example({ people: unpaid }))).toEqual([{ code: 'preetabli_person_unpaid', name: 'BENNANI FATIMA', number: '150077249' }]);
    // A gérant outside the CNSS (1011) counts as not declared.
    const gerant = [example().people[0]!, person({ employeeId: BENNANI, name: 'Fatima Bennani', cnssNumber: '150077249', subject: false, days: 0, realCentimes: 0 })];
    expect(codes(example({ people: gerant }))).toEqual([{ code: 'preetabli_person_unpaid', name: 'BENNANI FATIMA', number: '150077249' }]);
  });

  it('days over 26 or none, capped over real or over the ceiling, two employees on one number', () => {
    const p0 = example().people[0]!;
    const p1 = example().people[1]!;
    expect(codes(example({ people: [{ ...p0, days: 27 }, p1] }))).toEqual([{ code: 'days_over_26', name: 'Zakaria Alami', number: '123456785' }]);
    expect(codes(example({ people: [{ ...p0, days: 0 }, p1] }))).toEqual([{ code: 'days_missing', name: 'Zakaria Alami', number: '123456785' }]);
    expect(codes(example({ people: [p0, { ...p1, cappedCentimes: 900_000 }] }))).toEqual([
      { code: 'capped_over_real', name: 'Fatima Bennani', number: '150077249' }, { code: 'capped_over_ceiling', name: 'Fatima Bennani', number: '150077249' }]);
    const twin = person({ employeeId: NEWBIE, name: 'Jumeau Fictif', cnssNumber: '123456785', days: 1, realCentimes: 1, cappedCentimes: 1 });
    expect(codes(example({ people: [p0, p1, twin] }))).toContainEqual({ code: 'employee_cnss_duplicate', name: 'Jumeau Fictif', number: '123456785' });
  });

  it('totals mismatch: the file must equal the database\'s own sums of the posted payslips', () => {
    const i = example();
    expect(codes({ ...i, posted: { ...i.posted, realCentimes: i.posted.realCentimes + 1 } })).toEqual([{ code: 'totals_mismatch' }]);
    expect(codes({ ...i, posted: { ...i.posted, days: 47 } })).toEqual([{ code: 'totals_mismatch' }]);
  });

  it('a value too big for its field is refused, never cut', () => {
    const p0 = example().people[0]!;
    const big = { ...p0, realCentimes: 10 ** 13, cappedCentimes: 600_000 };
    const i = example({ people: [big, example().people[1]!] });
    expect(codes({ ...i, posted: { ...i.posted, realCentimes: 10 ** 13 + 800_000, cappedCentimes: 1_200_000 } })).toEqual([{ code: 'field_overflow' }]);
  });
});

describe('Fable review (#259)', () => {
  it('family allowances handed back are never a silent default: without the tick, a named refusal with the amount', () => {
    const plan = planBds(example({ afConfirmed: false }));
    expect(plan.refusals).toEqual([{ code: 'af_unconfirmed', amountCentimes: 30_000 }]);
    expect(plan.content).toBeNull();
    expect(plan.totals.afReverseCentimes).toBe(30_000);
    expect(planBds(example({ afConfirmed: true })).content).not.toBeNull();
    // Nothing handed back: nothing to confirm.
    const noAf = preetabliLines({ people: [{ number: '123456785', name: 'ALAMI ZAKARIA', children: 0, afToPay: 0, afToDeduct: 0 },
      { number: '150077249', name: 'BENNANI FATIMA', children: 0, afToPay: 0, afToDeduct: 0 }] });
    expect(planBds(example({ afConfirmed: false, preetabli: { fileName: 'x', lines: noAf } })).refusals).toEqual([]);
  });

  it('ceiling: none for the month is refused; capped must be min(real, ceiling) exactly (portal 1522)', () => {
    expect(planBds(example({ ceilingCentimes: null })).refusals).toEqual([{ code: 'ceiling_missing' }]);
    const p0 = example().people[0]!;
    const p1 = example().people[1]!;
    const i = example({ people: [p0, { ...p1, cappedCentimes: 599_999 }] });
    expect(planBds({ ...i, posted: { ...i.posted, cappedCentimes: 1_049_999 } }).refusals)
      .toEqual([{ code: 'capped_not_min', name: 'Fatima Bennani', number: '150077249' }]);
  });

  it('the BDS name takes the period order of the AFFEBDS name (MMAAAA in the cahier p.15), else AAAAMM', () => {
    expect(bdsFileName('2468107', '202611', 'AFFEBDS_2468107_112026.txt')).toBe('DS_2468107_112026.txt');
    expect(bdsFileName('2468107', '202611', 'AFFEBDS_2468107_202611.txt')).toBe('DS_2468107_202611.txt');
    expect(bdsFileName('2468107', '202611', 'mon fichier.txt')).toBe('DS_2468107_202611.txt');
    expect(planBds(example({ preetabli: { fileName: 'AFFEBDS_2468107_112026.txt', lines: preetabliLines() } })).fileName).toBe('DS_2468107_112026.txt');
  });

  it('a UTF-8 BOM is dropped at the byte level; U+FEFF is not stripped from text', () => {
    const bytes = Uint8Array.from(preetabliText(), (ch) => ch.charCodeAt(0));
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]);
    const r = parsePreetabli(preetabliTextOf(withBom));
    expect(r.ok && r.value.lines).toEqual(preetabliLines());
    expect(preetabliTextOf(new Uint8Array([0xef, 0xbb, 0x41]))).toBe('ï»A');
  });
});

describe('read back', () => {
  it('catches a broken file: a total, a control sum, a length, a CR, the order', () => {
    const good = planBds(example()).content!;
    const lines = good.slice(0, -1).split('\n');
    const join = (ls: string[]) => `${ls.join('\n')}\n`;
    expect(readBds(join(lines.map((l, i) => (i === 7 ? `${l.slice(0, 50)}9${l.slice(51)}` : l))))).toMatchObject({ ok: false, reason: 'b06' });
    expect(readBds(join(lines.map((l, i) => (i === 2 ? `${l.slice(0, 155)}2${l.slice(156)}` : l))))).toMatchObject({ ok: false, reason: 'b02_ctr' });
    expect(readBds(join(lines.map((l, i) => (i === 3 ? l.slice(0, 259) : l))))).toMatchObject({ ok: false, reason: 'length', line: 4 });
    expect(readBds(good.replace(/\n/g, '\r\n'))).toMatchObject({ ok: false });
    expect(readBds(join([lines[0]!, lines[1]!, lines[3]!, lines[2]!, ...lines.slice(4)]))).toMatchObject({ ok: false, reason: 'detail_order' });
    expect(readBds(good.slice(0, -1))).toMatchObject({ ok: false, reason: 'no_final_lf' });
  });
});

it('the ops are payroll ops, none for the shop phone, no PIN; the import and the download record are internal (not in ALL_OPS)', () => {
  expect([...CNSS_OPS, ...CNSS_INTERNAL_OPS].map((op) => [op.name, op.stepUp, op.shop, isPayrollOp(op.name)])).toEqual([
    ['payroll.cnss_month', false, false, true], ['payroll.cnss_preetabli_import', false, false, true], ['payroll.cnss_bds_record', false, false, true]]);
  expect(ALL_OPS.map((op) => op.name).filter((n) => n.startsWith('payroll.cnss_'))).toEqual(['payroll.cnss_month']);
});
