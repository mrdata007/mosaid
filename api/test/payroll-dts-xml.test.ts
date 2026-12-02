// Payroll C11: the état 9421 XML writer (no database: it only formats what payroll.dts_year answers). Invented company and
// people only. Two references: a file Simpl-IR ACCEPTED (2025), whose structure is kept with invented values in
// fixtures/dts/accepted-structure.xml (element order, blanks, lists left out, number format; no value of the real file),
// and the official sample (fixtures/dts, EDI_DTS_Exemples_V5.1.xml, DGI dummy values) for the parts the accepted file does
// not show (occasional staff, IR payments). Both validate against Mosaid's structural schema, and so does every file
// Mosaid writes; a year shaped like the accepted file is written byte for byte as that file.
import { readFileSync } from 'node:fs';
import { DtsYear, dtsFileName, type DtsYear as Year } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { DtsInconsistent, checkDtsYear, dh, dtsXml, matricules, orBlank, text, validateDtsStructure } from '../src/payroll/dts-xml.js';

const SAMPLE = readFileSync(new URL('./fixtures/dts/EDI_DTS_Exemples_V5.1.xml', import.meta.url), 'utf8');
const ACCEPTED = readFileSync(new URL('./fixtures/dts/accepted-structure.xml', import.meta.url), 'utf8');
/** Line ends as git checked the fixture out (LF or CRLF) do not matter: compare on LF. */
const lf = (s: string) => s.replace(/\r\n/g, '\n');

/** Element paths in document order (first occurrence), e.g. TraitementEtSalaire/listPersonnelPermanent/PersonnelPermanent/nom. */
function paths(xml: string): string[] {
  const stack: string[] = [];
  const seen: string[] = [];
  for (const m of xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z][\w]*)[^>]*?(\/?)>/g)) {
    const [, closing, name, selfClosing] = m;
    if (closing) {
      stack.pop();
      continue;
    }
    stack.push(name!);
    const p = stack.join('/');
    if (!seen.includes(p)) seen.push(p);
    if (selfClosing) stack.pop();
  }
  return seen;
}

/** The shape of a document: every tag in order, a value shown as "=v", blanks as their count, empty as nothing. */
function skeleton(xml: string): string[] {
  return [...xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z]\w*)[^>]*>([^<]*)/g)].map(([, close, name, v]) =>
    `${close}${name}${v === '' || /^[\r\n]+$/.test(v!) ? '' : /^ +$/.test(v!) ? `[${v!.length} sp]` : '=v'}`);
}

// ---- a year shaped like the accepted file (the fixture's invented values) ------------------------------------------
const id = (n: number) => `00000000-0000-4000-8000-0000000004${String(n).padStart(2, '0')}`;
type P = Year['people'][number];
const base = (over: Partial<P>): P => ({
  employeeId: id(1), displayName: 'x', lastName: 'x', firstName: 'x', idDocType: 'cin', idNumber: 'ZZ000000', address: 'x', cnssNumber: 'x',
  taxId: null, pprNumber: null, employeeNumber: null, payslips: 12, days: 312, presentAtYearEnd: true, grossCentimes: 0, exemptCentimes: 0,
  instalmentsCentimes: 0, allowancesCentimes: 0, benefitsCentimes: 0, grossTaxableCentimes: 0, fraisProCentimes: 0, retirementCentimes: 0,
  otherDeductionsCentimes: 0, totalDeductionsCentimes: 0, netTaxableCentimes: 0, irCentimes: 0, dependents: 0, reductions: 0,
  maritalStatus: 'celibataire', fraisProRateBp: 3500, rateCode: 'TPP.35.2009', exempt: [], ...over,
});

function yearOf(people: P[], over: Partial<Year> = {}): Year {
  const sum = (f: (p: P) => number) => people.reduce((s, p) => s + f(p), 0);
  const occasional = over.occasional ?? [];
  const occGross = occasional.reduce((s, o) => s + o.grossCentimes, 0);
  const occIr = occasional.reduce((s, o) => s + o.irCentimes, 0);
  const y: Year = {
    year: 2026, dtsVersion: '5.1',
    declarant: { taxId: '40404040', legalName: 'STE INVENTEE TEST', naturalPerson: false, lastName: 'GERANTE', firstName: 'SANAE', idDocType: 'cin',
      idNumber: 'ZZ000009', communeCode: '141.01.01', address: '7 RUE INVENTEE QUARTIER TEST', cnssNumber: '7654321', tradeRegister: '55555',
      professionalTax: '22223333', phone: null, fax: null, email: null },
    headcount: { permanent: people.length, occasional: occasional.length, trainees: 0, total: people.length },
    people,
    occasional,
    payments: [],
    totals: {
      permanent: { grossCentimes: sum((p) => p.grossCentimes), grossTaxableCentimes: sum((p) => p.grossTaxableCentimes),
        totalDeductionsCentimes: sum((p) => p.totalDeductionsCentimes), netTaxableCentimes: sum((p) => p.netTaxableCentimes), irCentimes: sum((p) => p.irCentimes) },
      occasional: { grossCentimes: occGross, irCentimes: occIr },
      paidCentimes: sum((p) => p.grossCentimes) + occGross,
    },
    check: { payslips: sum((p) => p.payslips), grossCentimes: sum((p) => p.grossCentimes), grossTaxableCentimes: sum((p) => p.grossTaxableCentimes),
      netTaxableCentimes: sum((p) => p.netTaxableCentimes), irCentimes: sum((p) => p.irCentimes) },
    missing: [],
    warnings: [],
    ...over,
  };
  return DtsYear.parse(y);
}

/** The fixture's three people: three exempt rows, two, none; 25 % then 35 % rates; 286, 260, 156 declared days. */
const ACCEPTED_PEOPLE: P[] = [
  base({ employeeId: id(1), lastName: 'MAQUETTE', firstName: 'HAMZA', address: 'ADRESSE INVENTEE 1', idNumber: 'ZZ000101', cnssNumber: 'TFIX00001',
    employeeNumber: '411', days: 286, grossCentimes: 15_000_000, exemptCentimes: 1_020_000, grossTaxableCentimes: 13_980_000,
    fraisProCentimes: 3_500_000, otherDeductionsCentimes: 520_040, totalDeductionsCentimes: 4_020_040, netTaxableCentimes: 9_959_960,
    irCentimes: 2_100_055, fraisProRateBp: 2500, rateCode: 'TPP.25.2009',
    exempt: [{ code: 'NAT_ELEM_EXO_14', centimes: 300_000 }, { code: 'NAT_ELEM_EXO_5', centimes: 120_000 }, { code: 'NAT_ELEM_EXO_9', centimes: 600_000 }] }),
  base({ employeeId: id(2), lastName: 'PROBANT', firstName: 'SOUAD', address: 'ADRESSE INVENTEE 2', idNumber: 'ZZ000102', cnssNumber: 'TFIX00002',
    employeeNumber: '412', days: 260, grossCentimes: 6_000_000, exemptCentimes: 240_000, grossTaxableCentimes: 5_760_000,
    fraisProCentimes: 2_016_000, otherDeductionsCentimes: 300_000, totalDeductionsCentimes: 2_316_000, netTaxableCentimes: 3_444_000, irCentimes: 150_010,
    exempt: [{ code: 'NAT_ELEM_EXO_14', centimes: 180_000 }, { code: 'NAT_ELEM_EXO_5', centimes: 60_000 }] }),
  base({ employeeId: id(3), lastName: 'TEMOIN', firstName: 'IDRISS', address: 'ADRESSE INVENTEE 3', idNumber: 'ZZ000103', cnssNumber: 'TFIX00003',
    employeeNumber: '413', days: 156, grossCentimes: 3_600_000, grossTaxableCentimes: 3_600_000, fraisProCentimes: 1_260_000,
    otherDeductionsCentimes: 240_000, totalDeductionsCentimes: 1_500_000, netTaxableCentimes: 2_100_000 }),
];

const tag = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]);

describe('the accepted structure, the official sample and Mosaid’s structural schema', () => {
  it('the structure of the file Simpl-IR accepted validates, and so does the DGI sample', async () => {
    expect(await validateDtsStructure(ACCEPTED)).toEqual({ valid: true, errors: [] });
    expect(await validateDtsStructure(SAMPLE)).toEqual({ valid: true, errors: [] });
  });

  it('a year shaped like the accepted file is written as that file, byte for byte (order, blanks, numbers, lists left out)', async () => {
    const xml = dtsXml(yearOf(ACCEPTED_PEOPLE));
    expect(skeleton(xml)).toEqual(skeleton(ACCEPTED));
    expect(lf(xml)).toBe(lf(ACCEPTED));
    expect(await validateDtsStructure(xml)).toEqual({ valid: true, errors: [] });
  });

  it('the layout of the accepted file: the declaration, CRLF, the whole document on one line, CRLF', () => {
    const xml = dtsXml(yearOf(ACCEPTED_PEOPLE));
    const [decl, body, end] = xml.split('\r\n');
    expect(decl).toBe('<?xml version="1.0" encoding="UTF-8"?>');
    expect(body!.startsWith('<TraitementEtSalaire xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="traitementSalaire.xsd"><identifiantFiscal>')).toBe(true);
    expect(body!.endsWith('</TraitementEtSalaire>')).toBe(true);
    expect(body).not.toMatch(/[\r\n]/);
    expect(end).toBe('');
  });

  it('one element out of order, a missing salaireBaseAnnuel order or a bad amount does not validate', async () => {
    const xml = dtsXml(yearOf(ACCEPTED_PEOPLE));
    const swapped = xml.replace('<nom>GERANTE</nom><prenom>SANAE</prenom>', '<prenom>SANAE</prenom><nom>GERANTE</nom>');
    expect(swapped).not.toBe(xml);
    expect((await validateDtsStructure(swapped)).valid).toBe(false);
    const late = xml.replace('<salaireBaseAnnuel>139800</salaireBaseAnnuel><mtBrutTraitementSalaire>150000</mtBrutTraitementSalaire>',
      '<mtBrutTraitementSalaire>150000</mtBrutTraitementSalaire><salaireBaseAnnuel>139800</salaireBaseAnnuel>');
    expect(late).not.toBe(xml);
    expect((await validateDtsStructure(late)).valid).toBe(false);
    expect((await validateDtsStructure(xml.replace('<totalMtIrPrelevePP>', '<totalMtIrPrelevePP>x'))).valid).toBe(false);
    expect((await validateDtsStructure(xml.replace('<datePermis> </datePermis>', '<datePermis>demain</datePermis>'))).valid).toBe(false);
  });

  it('the parts the accepted file does not show (occasional staff, IR payments) keep the official sample’s paths and order', async () => {
    const y = full();
    const xml = dtsXml(y);
    expect(await validateDtsStructure(xml)).toEqual({ valid: true, errors: [] });
    const sample = paths(SAMPLE);
    const ours = paths(xml);
    const NOT_IN_SAMPLE = ['salaireBaseAnnuel', 'listElementsExonere', 'ElementExonerePP', 'montantExonere', 'refNatureElementExonere'];
    expect(ours.filter((p) => !sample.includes(p)).every((p) => NOT_IN_SAMPLE.some((t) => p.includes(`/${t}`)))).toBe(true);
    const shared = ours.filter((p) => sample.includes(p));
    expect(shared).toEqual(sample.filter((p) => shared.includes(p)));
    // Never written: the sample's isSocieteSportif (absent from the accepted file) and the states Mosaid does not build.
    expect(xml).not.toMatch(/isSocieteSportif|dateObtentionStatusCFC|listSalariesCFC|listStagiaires|listBeneficiaires/);
  });
});

/** A year with an occasional payee and an IR payment, a person with a carte de séjour, an IF, a PPR, no matricule. */
function full(): Year {
  return yearOf([
    ACCEPTED_PEOPLE[0]!,
    base({ employeeId: id(9), lastName: 'FICTIF', firstName: 'KARIM', address: '5 avenue Inventée, Fès', idDocType: 'carte_sejour', idNumber: 'BE123456',
      cnssNumber: null, taxId: '1000003', pprNumber: 'P77', employeeNumber: null, payslips: 2, days: 44, presentAtYearEnd: false,
      grossCentimes: 900_000, grossTaxableCentimes: 900_000, fraisProCentimes: 315_000, retirementCentimes: 40_320, otherDeductionsCentimes: 20_340,
      totalDeductionsCentimes: 375_660, netTaxableCentimes: 524_340 }),
  ], {
    occasional: [{ payeeId: '00000000-0000-4000-8000-0000000000b1', fullName: 'Prestataire Fictif', cin: 'ZX123456', address: 'Adresse fictive, Rabat',
      payments: 1, grossCentimes: 100_000, irCentimes: 30_000 }],
    payments: [{ month: 1, totalCentimes: 101_500, lastPaidOn: '2026-02-10', rows: [{ reference: 'REF-FICTIVE-1', receiptNumber: 'Q-0001',
      totalCentimes: 101_500, principalCentimes: 100_000, penaltyCentimes: 1_000, majorationCentimes: 500, paidOn: '2026-02-10', means: 'SIR' }] }],
  });
}

describe('dtsXml', () => {
  it('effectifTotal = nbrPersoPermanent = everyone paid as permanent staff, even someone gone before 31 December', () => {
    const y = full();
    expect(y.people[1]!.presentAtYearEnd).toBe(false);
    const xml = dtsXml(y);
    expect([tag(xml, 'effectifTotal'), tag(xml, 'nbrPersoPermanent'), tag(xml, 'nbrPersoOccasionnel'), tag(xml, 'nbrStagiaires')])
      .toEqual([['2'], ['2'], ['1'], ['0']]);
    // The 1111 reading (present at 31 December) is now inconsistent.
    expect(() => checkDtsYear({ ...y, headcount: { ...y.headcount, total: 1 } })).toThrow('dts_inconsistent: headcount');
  });

  it('periode is the declared days given by the database; salaireBaseAnnuel = mtRevenuBrutImposable', () => {
    const xml = dtsXml(full());
    expect(tag(xml, 'periode')).toEqual(['286', '44']);
    expect(tag(xml, 'salaireBaseAnnuel')).toEqual(tag(xml, 'mtRevenuBrutImposable'));
    expect(tag(xml, 'salaireBaseAnnuel')).toEqual(['139800', '9000']);
  });

  it('blanks: unknown optional texts are present with one or two spaces; a known value replaces them', () => {
    const xml = dtsXml(full());
    expect([tag(xml, 'numeroCE'), tag(xml, 'numeroFax'), tag(xml, 'numeroTelephone'), tag(xml, 'email')]).toEqual([['  '], ['  '], ['  '], ['  ']]);
    // Person 1 (CIN, nothing optional), person 2 (carte de séjour, IF, PPR), then the occasional payee (numCE, ifu).
    expect(tag(xml, 'numCNI')).toEqual(['ZZ000101', '', 'ZX123456']);
    expect(tag(xml, 'numCE')).toEqual(['  ', 'BE123456', '  ']);
    expect(tag(xml, 'numPPR')).toEqual(['  ', 'P77']);
    expect(tag(xml, 'ifu')).toEqual([' ', '1000003', ' ']);
    expect([tag(xml, 'datePermis'), tag(xml, 'dateAutorisation')]).toEqual([[' ', ' '], [' ', ' ']]);
    const known = dtsXml(yearOf(ACCEPTED_PEOPLE, { declarant: { ...yearOf(ACCEPTED_PEOPLE).declarant, fax: '0522000001', phone: '0522000000',
      email: 'paie@fictif.test', idDocType: 'carte_sejour', idNumber: 'CE998877' } }));
    expect([tag(known, 'numeroFax'), tag(known, 'numeroTelephone'), tag(known, 'email')]).toEqual([['0522000001'], ['0522000000'], ['paie@fictif.test']]);
    expect([tag(known, 'numeroCIN'), tag(known, 'numeroCE')]).toEqual([[''], ['CE998877']]);
  });

  it('a company names its legal representative in nom, prenom, numeroCIN; without one, no file', () => {
    const y = yearOf(ACCEPTED_PEOPLE);
    expect(y.declarant.naturalPerson).toBe(false);
    const xml = dtsXml(y);
    expect([tag(xml, 'nom')[0], tag(xml, 'prenom')[0], tag(xml, 'raisonSociale')[0], tag(xml, 'numeroCIN')[0]])
      .toEqual(['GERANTE', 'SANAE', 'STE INVENTEE TEST', 'ZZ000009']);
    expect(() => dtsXml({ ...y, declarant: { ...y.declarant, lastName: null, firstName: null } })).toThrow('declarant_representative');
    expect(() => dtsXml({ ...y, declarant: { ...y.declarant, idDocType: null, idNumber: null } })).toThrow('declarant_representative');
  });

  it('deductions as given: mtCotisationAssur (retirement only), mtAutresRetenues, mtTotalDeduction = their sum with the frais', () => {
    const xml = dtsXml(full());
    expect(tag(xml, 'mtFraisProfess')).toEqual(['35000', '3150']);
    expect(tag(xml, 'mtCotisationAssur')).toEqual(['0', '403.2']);
    expect(tag(xml, 'mtAutresRetenues')).toEqual(['5200.4', '203.4']);
    expect(tag(xml, 'mtTotalDeduction')).toEqual(['40200.4', '3756.6']);
    expect(tag(xml, 'mtRevenuNetImposable')).toEqual(['99599.6', '5243.4']);
  });

  it('empty lists are left out; totalSommePayeRTS = montantPermanent = Σ mtBrutTraitementSalaire', () => {
    const lone = dtsXml(yearOf([ACCEPTED_PEOPLE[2]!]));
    expect(lone).not.toMatch(/listPersonnelOccasionnel|listVersements|listElementsExonere|listStagiaires/);
    const xml = dtsXml(full());
    expect(xml.match(/<listElementsExonere>/g)).toHaveLength(1);
    expect([tag(xml, 'montantPermanent'), tag(xml, 'totalSommePayeRTS'), tag(xml, 'montantOccasionnel'), tag(xml, 'montantStagiaire')])
      .toEqual([['159000'], ['159000'], ['1000'], ['0']]);
    expect(tag(xml, 'mtBrutTraitementSalaire').reduce((s, v) => s + Number(v), 0)).toBe(159000);
  });

  it('numMatricule zero-padded to 6 digits; casSportif false; the occasional payee and the IR payments recap when there are some', () => {
    const xml = dtsXml(full());
    expect(tag(xml, 'numMatricule')).toEqual(['000411', '000412']);
    expect(tag(xml, 'casSportif')).toEqual(['false', 'false']);
    expect(tag(xml, 'mtBrutSommes')).toEqual(['1000']);
    expect([tag(xml, 'mois'), tag(xml, 'totalVersement'), tag(xml, 'dateDerniereVersment')]).toEqual([['1'], ['1015'], ['2026-02-10']]);
    expect([tag(xml, 'principal'), tag(xml, 'penalite'), tag(xml, 'majorations')]).toEqual([['1000'], ['10'], ['5']]);
    expect(xml).toContain('<refMoyenPaiement><code>SIR</code></refMoyenPaiement>');
  });

  it('refuses a year with something missing or whose sums disagree with the posted payslips', () => {
    expect(() => dtsXml(yearOf(ACCEPTED_PEOPLE, { missing: [{ code: 'company_commune', subject: 'company' }] }))).toThrow(DtsInconsistent);
    const y = full();
    expect(() => checkDtsYear({ ...y, check: { ...y.check, irCentimes: y.check.irCentimes + 1 } })).toThrow('dts_inconsistent: ir');
    expect(() => checkDtsYear({ ...y, check: { ...y.check, payslips: 13 } })).toThrow('dts_inconsistent: payslips');
    const bent = { ...y, people: [{ ...y.people[0]!, netTaxableCentimes: y.people[0]!.netTaxableCentimes + 1 }, y.people[1]!] };
    expect(() => checkDtsYear(bent)).toThrow(DtsInconsistent);
    expect(() => dtsXml({ ...y, people: [{ ...y.people[0]!, rateCode: null }, y.people[1]!] })).toThrow('person_incomplete');
  });
});

describe('formatting', () => {
  it('amounts from integer centimes: a dot, no fixed decimals, no trailing zeros, no float', () => {
    expect([dh(0), dh(5), dh(50), dh(99), dh(100), dh(123456), dh(788_810), dh(3_500_000), dh(12_345_670), dh(-1500), dh(9_007_199_254_740_991)])
      .toEqual(['0', '0.05', '0.5', '0.99', '1', '1234.56', '7888.1', '35000', '123456.7', '-15', '90071992547409.91']);
    expect(() => dh(1.5)).toThrow(DtsInconsistent);
  });

  it('matricules: typed digits padded to 6; a person without one gets the next number above the typed ones', () => {
    expect(matricules([{ employeeNumber: '1' }, { employeeNumber: null }, { employeeNumber: '0042' }, { employeeNumber: null }]))
      .toEqual(['000001', '000043', '000042', '000044']);
    expect(matricules([{ employeeNumber: '12345678' }])).toEqual(['12345678']);
  });

  it('text is escaped, trimmed, without control characters; blanks; the file name of the accepted file', () => {
    expect(text(` <a & 'b'> "c"\u0001 `)).toBe('&lt;a &amp; &apos;b&apos;&gt; &quot;c&quot;');
    expect(text(null)).toBe('');
    expect([orBlank(null, 2), orBlank('  ', 1), orBlank(' x ', 2)]).toEqual(['  ', ' ', 'x']);
    expect(dtsFileName('40 404-040', 2026, 'xml')).toBe('TraitementEtSalaire_40404040_2026.xml');
    expect(dtsFileName('40404040', 2026, 'zip')).toBe('TraitementEtSalaire_40404040_2026.zip');
  });
});
