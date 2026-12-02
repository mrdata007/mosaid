// Payroll C11: the XML of the annual salary declaration (DGI état 9421, Simpl-IR EDI v5.1), from the year the database
// answers (payroll.dts_year, integer centimes). Pure formatting: every figure is the database's; the only arithmetic here
// is the sums the file repeats (totals, headcount), and they are checked against the database's own before writing
// (DtsInconsistent: never a file whose totals disagree with the posted payslips).
//
// Structure: a file Simpl-IR ACCEPTED (2025, anonymised; api/test/fixtures/dts/accepted-structure.xml carries its
// structure with invented values), and the official sample EDI_DTS_Exemples_V5.1.xml for what that file does not show
// (occasional staff, IR payments). Root TraitementEtSalaire, no namespace, UTF-8: the XML declaration, CRLF, then the
// whole document on one line, as in the accepted file. Tag typos are the DGI's (totalmtAnuuelRevenuSalarial...).
// What the accepted file showed (2026-12-02), written the same way:
//   * the element order of the header and of a person; salaireBaseAnnuel (= mtRevenuBrutImposable) present;
//   * amounts in dirhams with a dot, no fixed decimals, no trailing zeros (35000, 4999.8, 0), from integer centimes;
//   * an unknown optional text is present with blanks: numeroCE, numeroFax, numeroTelephone, email, numCE, numPPR = two
//     spaces; ifu, datePermis, dateAutorisation = one space;
//   * an empty list is left out (occasional, trainees, CFC, beneficiaries, IR payments recap, listElementsExonere);
//   * header nom / prenom / numeroCIN = the legal representative, for every company (not only a sole proprietorship);
//   * numMatricule zero-padded to 6 digits; casSportif false (no isSocieteSportif).
// Still Mosaid's reading (not in the accepted file): the occasional payee (full name in nom, prenom empty, CIN in
// numCNI) and the IR payments recap, both from the official sample.
// Pay data: these bytes are streamed to the caller only, never stored (api/src/payroll/dts-routes.ts).
import { readFileSync } from 'node:fs';
import { DTS_VERSION, type DtsYear } from '@erp/contract';
import { validateXML } from 'xmllint-wasm';

export class DtsInconsistent extends Error {
  constructor(readonly what: string) {
    super(`dts_inconsistent: ${what}`);
  }
}

/** Integer centimes -> dirhams as the accepted file writes them: "1234.56", "4999.8", "35000", "0" (exact, no float). */
export function dh(centimes: number): string {
  if (!Number.isSafeInteger(centimes)) throw new DtsInconsistent('amount');
  const sign = centimes < 0 ? '-' : '';
  const abs = String(Math.abs(centimes)).padStart(3, '0');
  const cents = abs.slice(-2).replace(/0+$/, '');
  return `${sign}${abs.slice(0, -2)}${cents ? `.${cents}` : ''}`;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** XML text: escaped, trimmed, control characters dropped (never valid in XML 1.0). */
export function text(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').trim().replace(/[&<>"']/g, (c) => ESC[c]!);
}

/** An optional text the file keeps present: the value, or the blanks of the accepted file (one or two spaces). */
export function orBlank(v: string | null | undefined, spaces: 1 | 2): string {
  const t = text(v);
  return t === '' ? ' '.repeat(spaces) : t;
}

/** numMatricule: digits zero-padded to 6 ("000001"). A person without one gets the next number above the typed ones. */
export function matricules(people: readonly { employeeNumber: string | null }[]): string[] {
  let next = people.reduce((m, p) => (p.employeeNumber && /^[0-9]+$/.test(p.employeeNumber) ? Math.max(m, Number(p.employeeNumber)) : m), 0);
  return people.map((p) => text(p.employeeNumber ?? String(++next)).padStart(6, '0'));
}

const MARITAL: Record<string, string> = { celibataire: 'C', marie: 'M', veuf: 'V', divorce: 'D' };

type Person = DtsYear['people'][number];

/** Every sum the file repeats, from the rows; each must equal what the database summed itself. */
export function checkDtsYear(y: DtsYear): void {
  const sum = <T>(rows: readonly T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
  const fail = (what: string) => {
    throw new DtsInconsistent(what);
  };
  const pp = y.totals.permanent;
  if (sum(y.people, (p) => p.grossCentimes) !== pp.grossCentimes || pp.grossCentimes !== y.check.grossCentimes) fail('gross');
  if (sum(y.people, (p) => p.grossTaxableCentimes) !== pp.grossTaxableCentimes || pp.grossTaxableCentimes !== y.check.grossTaxableCentimes) fail('gross_taxable');
  if (sum(y.people, (p) => p.netTaxableCentimes) !== pp.netTaxableCentimes || pp.netTaxableCentimes !== y.check.netTaxableCentimes) fail('net_taxable');
  if (sum(y.people, (p) => p.irCentimes) !== pp.irCentimes || pp.irCentimes !== y.check.irCentimes) fail('ir');
  if (sum(y.people, (p) => p.totalDeductionsCentimes) !== pp.totalDeductionsCentimes) fail('deductions');
  if (sum(y.people, (p) => p.payslips) !== y.check.payslips) fail('payslips');
  if (sum(y.occasional, (o) => o.grossCentimes) !== y.totals.occasional.grossCentimes) fail('occasional_gross');
  if (sum(y.occasional, (o) => o.irCentimes) !== y.totals.occasional.irCentimes) fail('occasional_ir');
  if (y.totals.paidCentimes !== pp.grossCentimes + y.totals.occasional.grossCentimes) fail('paid');
  const h = y.headcount;
  // effectifTotal = nbrPersoPermanent: everyone paid as permanent staff in the year (the accepted file), not at 31/12.
  if (h.permanent !== y.people.length || h.occasional !== y.occasional.length || h.total !== y.people.length) fail('headcount');
  for (const p of y.people) {
    if (p.grossCentimes - p.exemptCentimes + p.allowancesCentimes + p.benefitsCentimes !== p.grossTaxableCentimes) fail(`person_gross:${p.employeeId}`);
    if (p.fraisProCentimes + p.retirementCentimes + p.otherDeductionsCentimes + p.instalmentsCentimes !== p.totalDeductionsCentimes) fail(`person_deductions:${p.employeeId}`);
    if (p.grossTaxableCentimes - p.totalDeductionsCentimes !== p.netTaxableCentimes) fail(`person_net:${p.employeeId}`);
    if (sum(p.exempt, (r) => r.centimes) !== p.exemptCentimes) fail(`person_exempt:${p.employeeId}`);
  }
  for (const m of y.payments) {
    if (sum(m.rows, (r) => r.totalCentimes) !== m.totalCentimes) fail(`payments:${m.month}`);
    for (const r of m.rows) if (r.principalCentimes + r.penaltyCentimes + r.majorationCentimes !== r.totalCentimes) fail(`payment:${m.month}`);
  }
}

/** The document on one line, as the accepted file. */
class W {
  private out: string[] = [];
  leaf(tag: string, value: string) {
    this.out.push(`<${tag}>${value}</${tag}>`);
  }
  open(tag: string) {
    this.out.push(`<${tag}>`);
  }
  close(tag: string) {
    this.out.push(`</${tag}>`);
  }
  code(tag: string, value: string) {
    this.open(tag);
    this.leaf('code', text(value));
    this.close(tag);
  }
  /** A list and its rows; an empty list is left out (the accepted file writes none). */
  list<T>(tag: string, item: string, rows: readonly T[], body: (r: T, i: number) => void) {
    if (rows.length === 0) return;
    this.open(tag);
    rows.forEach((r, i) => {
      this.open(item);
      body(r, i);
      this.close(item);
    });
    this.close(tag);
  }
  toString() {
    return this.out.join('');
  }
}

function person(w: W, p: Person, matricule: string): void {
  if (!p.lastName || !p.firstName || !p.idDocType || !p.idNumber || !p.address || !p.maritalStatus || !p.rateCode) {
    throw new DtsInconsistent(`person_incomplete:${p.employeeId}`);
  }
  w.leaf('nom', text(p.lastName));
  w.leaf('prenom', text(p.firstName));
  w.leaf('adressePersonnelle', text(p.address));
  w.leaf('numCNI', p.idDocType === 'cin' ? text(p.idNumber) : '');
  w.leaf('numCE', p.idDocType === 'carte_sejour' ? text(p.idNumber) : '  ');
  w.leaf('numPPR', orBlank(p.pprNumber, 2));
  w.leaf('numCNSS', text(p.cnssNumber));
  w.leaf('ifu', orBlank(p.taxId, 1));
  w.leaf('salaireBaseAnnuel', dh(p.grossTaxableCentimes));
  w.leaf('mtBrutTraitementSalaire', dh(p.grossCentimes));
  w.leaf('periode', String(p.days));
  w.leaf('mtExonere', dh(p.exemptCentimes));
  w.leaf('mtEcheances', dh(p.instalmentsCentimes));
  w.leaf('nbrReductions', String(p.reductions));
  w.leaf('mtIndemnite', dh(p.allowancesCentimes));
  w.leaf('mtAvantages', dh(p.benefitsCentimes));
  w.leaf('mtRevenuBrutImposable', dh(p.grossTaxableCentimes));
  w.leaf('mtFraisProfess', dh(p.fraisProCentimes));
  w.leaf('mtCotisationAssur', dh(p.retirementCentimes));
  w.leaf('mtAutresRetenues', dh(p.otherDeductionsCentimes));
  w.leaf('mtRevenuNetImposable', dh(p.netTaxableCentimes));
  w.leaf('mtTotalDeduction', dh(p.totalDeductionsCentimes));
  w.leaf('irPreleve', dh(p.irCentimes));
  w.leaf('casSportif', 'false');
  w.leaf('numMatricule', matricule);
  w.leaf('datePermis', ' ');
  w.leaf('dateAutorisation', ' ');
  w.code('refSituationFamiliale', MARITAL[p.maritalStatus]!);
  w.code('refTaux', p.rateCode);
  w.list('listElementsExonere', 'ElementExonerePP', p.exempt, (r) => {
    w.leaf('montantExonere', dh(r.centimes));
    w.code('refNatureElementExonere', r.code);
  });
}

/** The XML of a year. Throws DtsInconsistent when something the file needs is absent or a sum disagrees. */
export function dtsXml(y: DtsYear): string {
  if (y.dtsVersion !== DTS_VERSION) throw new DtsInconsistent('version');
  if (y.missing.length > 0) throw new DtsInconsistent('missing');
  checkDtsYear(y);
  const d = y.declarant;
  if (!d.taxId || !d.communeCode || !d.address) throw new DtsInconsistent('declarant');
  // Header nom / prenom / numeroCIN: the legal representative (the owner of a sole proprietorship), for every company.
  if (!d.lastName || !d.firstName || !d.idDocType || !d.idNumber) throw new DtsInconsistent('declarant_representative');
  const pp = y.totals.permanent;
  const po = y.totals.occasional;
  const w = new W();
  w.open('TraitementEtSalaire xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="traitementSalaire.xsd"');
  w.leaf('identifiantFiscal', text(d.taxId));
  w.leaf('nom', text(d.lastName));
  w.leaf('prenom', text(d.firstName));
  w.leaf('raisonSociale', text(d.legalName));
  w.leaf('exerciceFiscalDu', `${y.year}-01-01`);
  w.leaf('exerciceFiscalAu', `${y.year}-12-31`);
  w.leaf('annee', String(y.year));
  w.code('commune', d.communeCode);
  w.leaf('adresse', text(d.address));
  w.leaf('numeroCIN', d.idDocType === 'cin' ? text(d.idNumber) : '');
  w.leaf('numeroCNSS', text(d.cnssNumber));
  w.leaf('numeroCE', d.idDocType === 'carte_sejour' ? text(d.idNumber) : '  ');
  w.leaf('numeroRC', text(d.tradeRegister));
  w.leaf('identifiantTP', text(d.professionalTax));
  w.leaf('numeroFax', orBlank(d.fax, 2));
  w.leaf('numeroTelephone', orBlank(d.phone, 2));
  w.leaf('email', orBlank(d.email, 2));
  w.leaf('effectifTotal', String(y.headcount.total));
  w.leaf('nbrPersoPermanent', String(y.headcount.permanent));
  w.leaf('nbrPersoOccasionnel', String(y.headcount.occasional));
  w.leaf('nbrStagiaires', String(y.headcount.trainees));
  w.leaf('totalMtRevenuBrutImposablePP', dh(pp.grossTaxableCentimes));
  w.leaf('totalMtRevenuNetImposablePP', dh(pp.netTaxableCentimes));
  w.leaf('totalMtTotalDeductionPP', dh(pp.totalDeductionsCentimes));
  w.leaf('totalMtIrPrelevePP', dh(pp.irCentimes));
  w.leaf('totalMtBrutSommesPO', dh(po.grossCentimes));
  w.leaf('totalIrPrelevePO', dh(po.irCentimes));
  w.leaf('totalMtBrutTraitSalaireSTG', dh(0));
  w.leaf('totalMtBrutIndemnitesSTG', dh(0));
  w.leaf('totalMtRetenuesSTG', dh(0));
  w.leaf('totalMtRevenuNetImpSTG', dh(0));
  // totalSommePayeRTS = montantPermanent = Σ mtBrutTraitementSalaire (the accepted file).
  w.leaf('totalSommePayeRTS', dh(pp.grossCentimes));
  w.leaf('totalmtAnuuelRevenuSalarial', dh(0));
  w.leaf('totalmtAbondement', dh(0));
  w.leaf('montantPermanent', dh(pp.grossCentimes));
  w.leaf('montantOccasionnel', dh(po.grossCentimes));
  w.leaf('montantStagiaire', dh(0));
  const numbers = matricules(y.people);
  w.list('listPersonnelPermanent', 'PersonnelPermanent', y.people, (p, i) => person(w, p, numbers[i]!));
  w.list('listPersonnelOccasionnel', 'PersonnelOccasionnel', y.occasional, (o) => {
    w.leaf('nom', text(o.fullName));
    w.leaf('prenom', '');
    w.leaf('adressePersonnelle', text(o.address));
    w.leaf('numCNI', text(o.cin));
    w.leaf('numCE', '  ');
    w.leaf('ifu', ' ');
    w.leaf('mtBrutSommes', dh(o.grossCentimes));
    w.leaf('irPreleve', dh(o.irCentimes));
    w.leaf('profession', '');
  });
  w.list('listVersements', 'VersementTraitementSalaire', y.payments, (m) => {
    w.leaf('mois', String(m.month));
    w.leaf('totalVersement', dh(m.totalCentimes));
    w.leaf('dateDerniereVersment', text(m.lastPaidOn));
    w.list('listDetailPaiement', 'DetailPaiementTraitementSalaire', m.rows, (r) => {
      w.leaf('reference', text(r.reference));
      w.leaf('totalVerse', dh(r.totalCentimes));
      w.leaf('principal', dh(r.principalCentimes));
      w.leaf('penalite', dh(r.penaltyCentimes));
      w.leaf('majorations', dh(r.majorationCentimes));
      w.leaf('dateVersement', text(r.paidOn));
      w.code('refMoyenPaiement', r.means);
      w.leaf('numQuittance', text(r.receiptNumber));
    });
  });
  w.close('TraitementEtSalaire');
  return `<?xml version="1.0" encoding="UTF-8"?>\r\n${w.toString()}\r\n`;
}

const SCHEMA = { fileName: 'dts-v5.1-mosaid.xsd', contents: readFileSync(new URL('./dts-v5.1-mosaid.xsd', import.meta.url), 'utf8') };

/** Mosaid's structural schema (NOT the DGI's: none is published), read from the accepted file and the official sample. */
export async function validateDtsStructure(xml: string): Promise<{ valid: boolean; errors: string[] }> {
  const r = await validateXML({ xml: { fileName: 'dts.xml', contents: xml }, schema: SCHEMA, maxMemoryPages: 2048 });
  return { valid: r.valid, errors: r.errors.map((e) => e.message) };
}
