// Payroll C11: the état 9421 XML writer (no database: it only formats what payroll.dts_year answers). Invented company and
// people only. The DGI publishes no XSD; the official sample (fixtures/dts, EDI_DTS_Exemples_V5.1.xml, DGI dummy values)
// is the reference: it validates against Mosaid's structural schema, and so does every file Mosaid writes; every element
// path Mosaid writes exists in the sample (or is an Annexe-1-only tag named here) and keeps the sample's order.
import { readFileSync } from 'node:fs';
import { DtsYear, dtsFileName, type DtsYear as Year } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { DtsInconsistent, checkDtsYear, dh, dtsXml, text, validateDtsStructure } from '../src/payroll/dts-xml.js';

const SAMPLE = readFileSync(new URL('./fixtures/dts/EDI_DTS_Exemples_V5.1.xml', import.meta.url), 'utf8');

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

const E1 = '00000000-0000-4000-8000-0000000000a1';
const E2 = '00000000-0000-4000-8000-0000000000a2';
const person = (over: Partial<Year['people'][number]>): Year['people'][number] => ({
  employeeId: E1, displayName: 'Salma Fictive', lastName: 'FICTIVE', firstName: 'SALMA', idDocType: 'cin', idNumber: 'ZT504048',
  address: '3 rue Imaginaire, Casablanca', cnssNumber: 'TDTS00001', taxId: null, pprNumber: null, employeeNumber: 'M-001',
  payslips: 12, days: 365, presentAtYearEnd: true, grossCentimes: 9_600_000, exemptCentimes: 120_000, instalmentsCentimes: 0, allowancesCentimes: 0,
  benefitsCentimes: 0, grossTaxableCentimes: 9_480_000, fraisProCentimes: 2_370_000, retirementCentimes: 322_560,
  otherDeductionsCentimes: 214_248, totalDeductionsCentimes: 2_906_808, netTaxableCentimes: 6_573_192, irCentimes: 1_012_345,
  dependents: 2, reductions: 2, maritalStatus: 'marie', fraisProRateBp: 2500, rateCode: 'TPP.25.2009',
  exempt: [{ code: 'NAT_ELEM_EXO_14', centimes: 100_000 }, { code: 'NAT_ELEM_EXO_25', centimes: 20_000 }],
  ...over,
});

function year(over: Partial<Year> = {}): Year {
  const people = [
    person({}),
    person({ employeeId: E2, displayName: 'Karim Fictif', lastName: 'FICTIF', firstName: 'KARIM', idDocType: 'carte_sejour', idNumber: 'BE123456',
      cnssNumber: null, taxId: '1000003', employeeNumber: null, payslips: 2, days: 44, presentAtYearEnd: false, grossCentimes: 900_000, exemptCentimes: 0,
      grossTaxableCentimes: 900_000, fraisProCentimes: 315_000, retirementCentimes: 40_320, otherDeductionsCentimes: 20_340,
      totalDeductionsCentimes: 375_660, netTaxableCentimes: 524_340, irCentimes: 0, dependents: 0, reductions: 0, maritalStatus: 'celibataire',
      fraisProRateBp: 3500, rateCode: 'TPP.35.2009', exempt: [] }),
  ];
  const sum = (f: (p: Year['people'][number]) => number) => people.reduce((s, p) => s + f(p), 0);
  const base: Year = {
    year: 2026, dtsVersion: '5.1',
    declarant: { taxId: '40404040', legalName: 'Atelier Fictif & Fils SARL', naturalPerson: false, lastName: null, firstName: null, idDocType: null,
      idNumber: null, communeCode: '141.01.01', address: '12 rue des Essais, Casablanca', cnssNumber: '7654321', tradeRegister: '99999',
      professionalTax: null, phone: '0522000000', fax: null, email: 'paie@fictif.test' },
    // effectifTotal: present at 31 December only (Karim left during the year; the payee never counts).
    headcount: { permanent: 2, occasional: 1, trainees: 0, total: 1 },
    people,
    occasional: [{ payeeId: '00000000-0000-4000-8000-0000000000b1', fullName: 'Prestataire Fictif', cin: 'ZX123456', address: 'Adresse fictive, Rabat',
      payments: 1, grossCentimes: 100_000, irCentimes: 30_000 }],
    payments: [{ month: 1, totalCentimes: 101_500, lastPaidOn: '2026-02-10', rows: [{ reference: 'REF-FICTIVE-1', receiptNumber: 'Q-0001',
      totalCentimes: 101_500, principalCentimes: 100_000, penaltyCentimes: 1_000, majorationCentimes: 500, paidOn: '2026-02-10', means: 'SIR' }] }],
    totals: {
      permanent: { grossCentimes: sum((p) => p.grossCentimes), grossTaxableCentimes: sum((p) => p.grossTaxableCentimes),
        totalDeductionsCentimes: sum((p) => p.totalDeductionsCentimes), netTaxableCentimes: sum((p) => p.netTaxableCentimes), irCentimes: sum((p) => p.irCentimes) },
      occasional: { grossCentimes: 100_000, irCentimes: 30_000 },
      paidCentimes: sum((p) => p.grossCentimes) + 100_000,
    },
    check: { payslips: 14, grossCentimes: sum((p) => p.grossCentimes), grossTaxableCentimes: sum((p) => p.grossTaxableCentimes),
      netTaxableCentimes: sum((p) => p.netTaxableCentimes), irCentimes: sum((p) => p.irCentimes) },
    missing: [],
    warnings: [],
  };
  return DtsYear.parse({ ...base, ...over });
}

const tag = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]);

describe('the official sample and Mosaid’s structural schema', () => {
  it('the DGI sample validates (the schema is read from it)', async () => {
    expect(await validateDtsStructure(SAMPLE)).toEqual({ valid: true, errors: [] });
  });

  it('a Mosaid file validates; one element out of order or a bad amount does not', async () => {
    const xml = dtsXml(year());
    expect(await validateDtsStructure(xml)).toEqual({ valid: true, errors: [] });
    const swapped = xml.replace('<nom></nom>\n  <prenom></prenom>', '<prenom></prenom>\n  <nom></nom>');
    expect(swapped).not.toBe(xml);
    expect((await validateDtsStructure(swapped)).valid).toBe(false);
    expect((await validateDtsStructure(xml.replace('<totalMtIrPrelevePP>', '<totalMtIrPrelevePP>x'))).valid).toBe(false);
  });

  it('every path Mosaid writes is in the sample (or Annexe 1 only), in the sample’s order; what it leaves out is named', () => {
    const sample = paths(SAMPLE);
    const ours = paths(dtsXml(year()));
    const ANNEXE1_ONLY = ['listElementsExonere', 'ElementExonerePP', 'montantExonere', 'refNatureElementExonere'];
    const extra = ours.filter((p) => !sample.includes(p));
    expect(extra.every((p) => ANNEXE1_ONLY.some((t) => p.includes(`/${t}`)))).toBe(true);
    const shared = ours.filter((p) => sample.includes(p));
    expect(shared).toEqual(sample.filter((p) => shared.includes(p)));
    // Left out on purpose: the states Mosaid does not build (CFC, trainees, stock options, savings plan: empty lists),
    // and the dates it does not know.
    const left = sample.filter((p) => !ours.includes(p)).map((p) => p.split('/').slice(1).join('/'));
    expect(left.filter((p) => !/^list(SalariesCFC|Stagiaires|Beneficiaires|BeneficiairesPlanEpargne)\//.test(p))).toEqual([
      'dateObtentionStatusCFC',
      'listPersonnelPermanent/PersonnelPermanent/datePermis',
      'listPersonnelPermanent/PersonnelPermanent/dateAutorisation',
    ]);
  });
});

describe('dtsXml', () => {
  it('the header: IF, raison sociale (escaped), year, commune, the headcount and the totals of the rows', () => {
    const y = year();
    const xml = dtsXml(y);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<TraitementEtSalaire xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="traitementSalaire.xsd">')).toBe(true);
    expect(tag(xml, 'identifiantFiscal')).toEqual(['40404040']);
    expect(tag(xml, 'raisonSociale')).toEqual(['Atelier Fictif &amp; Fils SARL']);
    expect([tag(xml, 'exerciceFiscalDu'), tag(xml, 'exerciceFiscalAu'), tag(xml, 'annee')]).toEqual([['2026-01-01'], ['2026-12-31'], ['2026']]);
    expect(xml).toContain('<commune>\n    <code>141.01.01</code>\n  </commune>');
    expect([tag(xml, 'effectifTotal'), tag(xml, 'nbrPersoPermanent'), tag(xml, 'nbrPersoOccasionnel'), tag(xml, 'nbrStagiaires')])
      .toEqual([['1'], ['2'], ['1'], ['0']]);
    expect(tag(xml, 'totalMtRevenuBrutImposablePP')).toEqual([dh(9_480_000 + 900_000)]);
    expect(tag(xml, 'totalMtRevenuBrutImposablePP')).toEqual(['103800.00']);
    expect(tag(xml, 'totalMtTotalDeductionPP')).toEqual(['32824.68']);
    expect(tag(xml, 'totalMtRevenuNetImposablePP')).toEqual(['70975.32']);
    expect(tag(xml, 'totalMtIrPrelevePP')).toEqual(['10123.45']);
    expect([tag(xml, 'totalMtBrutSommesPO'), tag(xml, 'totalIrPrelevePO')]).toEqual([['1000.00'], ['300.00']]);
    expect([tag(xml, 'montantPermanent'), tag(xml, 'montantOccasionnel'), tag(xml, 'montantStagiaire'), tag(xml, 'totalSommePayeRTS')])
      .toEqual([['105000.00'], ['1000.00'], ['0.00'], ['106000.00']]);
    // A company: no nom / prénom / CIN of a person.
    expect([tag(xml, 'numeroCIN'), tag(xml, 'numeroCE')]).toEqual([[''], ['']]);
    expect(xml).toContain('<listStagiaires></listStagiaires>');
  });

  it('each person: CIN in numCNI, carte de séjour in numCE, the columns, the codes, the exempt rows', () => {
    const xml = dtsXml(year());
    expect(tag(xml, 'numCNI')).toEqual(['ZT504048', '', 'ZX123456']);
    expect(tag(xml, 'numCE')).toEqual(['', 'BE123456', '']);
    expect(tag(xml, 'mtBrutTraitementSalaire')).toEqual(['96000.00', '9000.00']);
    expect(tag(xml, 'mtExonere')).toEqual(['1200.00', '0.00']);
    expect(tag(xml, 'mtRevenuNetImposable')).toEqual(['65731.92', '5243.40']);
    expect(tag(xml, 'periode')).toEqual(['365', '44']);
    expect(tag(xml, 'nbrReductions')).toEqual(['2', '0']);
    expect(tag(xml, 'ifu')).toEqual(['', '1000003', '']);
    expect(tag(xml, 'numMatricule')).toEqual(['M-001', '']);
    expect(tag(xml, 'casSportif')).toEqual(['false', 'false']);
    expect(xml).toContain('<refSituationFamiliale>\n        <code>M</code>');
    expect(xml).toContain('<refSituationFamiliale>\n        <code>C</code>');
    expect(xml).toContain('<refTaux>\n        <code>TPP.25.2009</code>');
    expect(tag(xml, 'montantExonere')).toEqual(['1000.00', '200.00']);
    expect(xml).toContain('<refNatureElementExonere>\n            <code>NAT_ELEM_EXO_14</code>');
    expect(xml.match(/<listElementsExonere>/g)).toHaveLength(1);
  });

  it('the occasional payee and the IR payments recap', () => {
    const xml = dtsXml(year());
    expect(tag(xml, 'mtBrutSommes')).toEqual(['1000.00']);
    expect(tag(xml, 'irPreleve')).toEqual(['10123.45', '0.00', '300.00']);
    expect([tag(xml, 'mois'), tag(xml, 'totalVersement'), tag(xml, 'dateDerniereVersment')]).toEqual([['1'], ['1015.00'], ['2026-02-10']]);
    expect([tag(xml, 'reference'), tag(xml, 'numQuittance'), tag(xml, 'principal'), tag(xml, 'penalite'), tag(xml, 'majorations')])
      .toEqual([['REF-FICTIVE-1'], ['Q-0001'], ['1000.00'], ['10.00'], ['5.00']]);
    expect(xml).toContain('<refMoyenPaiement>\n            <code>SIR</code>');
  });

  it('a natural-person employer: nom, prénom and the owner’s document in the header', () => {
    const y = year({ declarant: { ...year().declarant, naturalPerson: true, lastName: 'PROPRIO', firstName: 'AMINE', idDocType: 'carte_sejour', idNumber: 'CE998877' } });
    const xml = dtsXml(y);
    expect(tag(xml, 'nom').slice(0, 1)).toEqual(['PROPRIO']);
    expect(tag(xml, 'prenom').slice(0, 1)).toEqual(['AMINE']);
    expect([tag(xml, 'numeroCIN'), tag(xml, 'numeroCE')]).toEqual([[''], ['CE998877']]);
  });

  it('refuses a year with something missing or whose sums disagree with the posted payslips', () => {
    expect(() => dtsXml(year({ missing: [{ code: 'company_commune', subject: 'company' }] }))).toThrow(DtsInconsistent);
    const y = year();
    expect(() => checkDtsYear({ ...y, check: { ...y.check, irCentimes: y.check.irCentimes + 1 } })).toThrow('dts_inconsistent: ir');
    expect(() => checkDtsYear({ ...y, check: { ...y.check, payslips: 13 } })).toThrow('dts_inconsistent: payslips');
    const bent = { ...y, people: [{ ...y.people[0]!, netTaxableCentimes: y.people[0]!.netTaxableCentimes + 1 }, y.people[1]!] };
    expect(() => checkDtsYear(bent)).toThrow(DtsInconsistent);
    expect(() => checkDtsYear({ ...y, headcount: { ...y.headcount, total: 3 } })).toThrow('dts_inconsistent: headcount');
    expect(() => dtsXml({ ...y, people: [{ ...y.people[0]!, rateCode: null }, y.people[1]!] })).toThrow('person_incomplete');
  });
});

describe('formatting', () => {
  it('amounts from integer centimes, two decimals, no float', () => {
    expect([dh(0), dh(5), dh(99), dh(100), dh(123456), dh(-1500), dh(9_007_199_254_740_991)])
      .toEqual(['0.00', '0.05', '0.99', '1.00', '1234.56', '-15.00', '90071992547409.91']);
    expect(() => dh(1.5)).toThrow(DtsInconsistent);
  });

  it('text is escaped, trimmed, without control characters; file names show IF and year', () => {
    expect(text(` <a & 'b'> "c"\u0001 `)).toBe('&lt;a &amp; &apos;b&apos;&gt; &quot;c&quot;');
    expect(text(null)).toBe('');
    expect(dtsFileName('40 404-040', 2026, 'zip')).toBe('DTS_40404040_2026.zip');
  });
});
