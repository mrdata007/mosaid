// Payroll C11: the XML of the annual salary declaration (DGI état 9421, Simpl-IR EDI v5.1), from the year the database
// answers (payroll.dts_year, integer centimes). Pure formatting: every figure is the database's; the only arithmetic here
// is the sums the file repeats (totals, headcount), and they are checked against the database's own before writing
// (DtsInconsistent: never a file whose totals disagree with the posted payslips).
//
// Structure: the official sample EDI_DTS_Exemples_V5.1.xml (element order, every sample tag, root TraitementEtSalaire,
// no namespace, UTF-8). Tag typos are the DGI's and are kept (dateDerniereVersment, totalmtAnuuelRevenuSalarial...).
// Amounts in dirhams with a dot and two decimals, written from integer centimes as text (no floating point).
// Choices (to check on the first file Simpl-IR accepts; spec docs/superpowers/specs/2026-12-01-dts-9421-edi.md §6):
//   * a date Mosaid does not know (dateObtentionStatusCFC, datePermis, dateAutorisation) is left out, not empty;
//   * an empty list is written as an empty element; salaireBaseAnnuel (Annexe 1 only) is not written;
//   * listElementsExonere (Annexe 1 only) is written after refTaux, only when the person has exempt amounts;
//   * an occasional payee's full name goes in nom (Mosaid keeps one name for them), prenom empty; the CIN in numCNI.
// Pay data: these bytes are streamed to the caller only, never stored (api/src/payroll/dts-routes.ts).
import { readFileSync } from 'node:fs';
import { DTS_VERSION, type DtsYear } from '@erp/contract';
import { validateXML } from 'xmllint-wasm';

export class DtsInconsistent extends Error {
  constructor(readonly what: string) {
    super(`dts_inconsistent: ${what}`);
  }
}

/** Integer centimes -> "1234.56" (exact, from the integer). */
export function dh(centimes: number): string {
  if (!Number.isSafeInteger(centimes)) throw new DtsInconsistent('amount');
  const sign = centimes < 0 ? '-' : '';
  const abs = String(Math.abs(centimes)).padStart(3, '0');
  return `${sign}${abs.slice(0, -2)}.${abs.slice(-2)}`;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** XML text: escaped, trimmed, control characters dropped (never valid in XML 1.0). */
export function text(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').trim().replace(/[&<>"']/g, (c) => ESC[c]!);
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
  // effectifTotal: the permanent staff present at 31 December (Annexe 1), not the sum of the lists.
  if (h.permanent !== y.people.length || h.occasional !== y.occasional.length || h.total !== y.people.filter((p) => p.presentAtYearEnd).length) fail('headcount');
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

class W {
  private out: string[] = [];
  private depth = 0;
  line(s: string) {
    this.out.push('  '.repeat(this.depth) + s);
  }
  leaf(tag: string, value: string) {
    this.line(value === '' ? `<${tag}></${tag}>` : `<${tag}>${value}</${tag}>`);
  }
  open(tag: string) {
    this.line(`<${tag}>`);
    this.depth++;
  }
  close(tag: string) {
    this.depth--;
    this.line(`</${tag}>`);
  }
  code(tag: string, value: string) {
    this.open(tag);
    this.leaf('code', text(value));
    this.close(tag);
  }
  list<T>(tag: string, item: string, rows: readonly T[], body: (r: T) => void) {
    if (rows.length === 0) return this.line(`<${tag}></${tag}>`);
    this.open(tag);
    for (const r of rows) {
      this.open(item);
      body(r);
      this.close(item);
    }
    this.close(tag);
  }
  toString() {
    return this.out.join('\n') + '\n';
  }
}

function person(w: W, p: Person): void {
  if (!p.lastName || !p.firstName || !p.idDocType || !p.idNumber || !p.address || !p.maritalStatus || !p.rateCode) {
    throw new DtsInconsistent(`person_incomplete:${p.employeeId}`);
  }
  w.leaf('nom', text(p.lastName));
  w.leaf('prenom', text(p.firstName));
  w.leaf('adressePersonnelle', text(p.address));
  w.leaf('numCNI', p.idDocType === 'cin' ? text(p.idNumber) : '');
  w.leaf('numCE', p.idDocType === 'carte_sejour' ? text(p.idNumber) : '');
  w.leaf('numPPR', text(p.pprNumber));
  w.leaf('numCNSS', text(p.cnssNumber));
  w.leaf('ifu', text(p.taxId));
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
  w.leaf('isSocieteSportif', 'false');
  w.leaf('numMatricule', text(p.employeeNumber));
  w.code('refSituationFamiliale', MARITAL[p.maritalStatus]!);
  w.code('refTaux', p.rateCode);
  if (p.exempt.length > 0) {
    w.list('listElementsExonere', 'ElementExonerePP', p.exempt, (r) => {
      w.leaf('montantExonere', dh(r.centimes));
      w.code('refNatureElementExonere', r.code);
    });
  }
}

/** The XML of a year. Throws DtsInconsistent when something the file needs is absent or a sum disagrees. */
export function dtsXml(y: DtsYear): string {
  if (y.dtsVersion !== DTS_VERSION) throw new DtsInconsistent('version');
  if (y.missing.length > 0) throw new DtsInconsistent('missing');
  checkDtsYear(y);
  const d = y.declarant;
  if (!d.taxId || !d.communeCode || !d.address) throw new DtsInconsistent('declarant');
  const natural = d.naturalPerson;
  const pp = y.totals.permanent;
  const po = y.totals.occasional;
  const w = new W();
  w.line('<?xml version="1.0" encoding="UTF-8"?>');
  w.open('TraitementEtSalaire xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="traitementSalaire.xsd"');
  w.leaf('identifiantFiscal', text(d.taxId));
  w.leaf('nom', natural ? text(d.lastName) : '');
  w.leaf('prenom', natural ? text(d.firstName) : '');
  w.leaf('raisonSociale', text(d.legalName));
  w.leaf('exerciceFiscalDu', `${y.year}-01-01`);
  w.leaf('exerciceFiscalAu', `${y.year}-12-31`);
  w.leaf('annee', String(y.year));
  w.code('commune', d.communeCode);
  w.leaf('adresse', text(d.address));
  w.leaf('numeroCIN', natural && d.idDocType === 'cin' ? text(d.idNumber) : '');
  w.leaf('numeroCNSS', text(d.cnssNumber));
  w.leaf('numeroCE', natural && d.idDocType === 'carte_sejour' ? text(d.idNumber) : '');
  w.leaf('numeroRC', text(d.tradeRegister));
  w.leaf('identifiantTP', text(d.professionalTax));
  w.leaf('numeroFax', text(d.fax));
  w.leaf('numeroTelephone', text(d.phone));
  w.leaf('email', text(d.email));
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
  w.leaf('totalSommePayeRTS', dh(y.totals.paidCentimes));
  w.leaf('totalmtAnuuelRevenuSalarial', dh(0));
  w.leaf('totalmtAbondement', dh(0));
  w.leaf('montantPermanent', dh(pp.grossCentimes));
  w.leaf('montantOccasionnel', dh(po.grossCentimes));
  w.leaf('montantStagiaire', dh(0));
  w.list('listPersonnelPermanent', 'PersonnelPermanent', y.people, (p) => person(w, p));
  w.list('listPersonnelOccasionnel', 'PersonnelOccasionnel', y.occasional, (o) => {
    w.leaf('nom', text(o.fullName));
    w.leaf('prenom', '');
    w.leaf('adressePersonnelle', text(o.address));
    w.leaf('numCNI', text(o.cin));
    w.leaf('numCE', '');
    w.leaf('ifu', '');
    w.leaf('mtBrutSommes', dh(o.grossCentimes));
    w.leaf('irPreleve', dh(o.irCentimes));
    w.leaf('profession', '');
  });
  w.list('listSalariesCFC', 'SalarieCFC', [], () => undefined);
  w.list('listStagiaires', 'Stagiaire', [], () => undefined);
  w.list('listBeneficiaires', 'Beneficiaire', [], () => undefined);
  w.list('listBeneficiairesPlanEpargne', 'BeneficiairePlanEpargne', [], () => undefined);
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
  return w.toString();
}

const SCHEMA = { fileName: 'dts-v5.1-mosaid.xsd', contents: readFileSync(new URL('./dts-v5.1-mosaid.xsd', import.meta.url), 'utf8') };

/** Mosaid's structural schema (NOT the DGI's: none is published), read from the official sample. */
export async function validateDtsStructure(xml: string): Promise<{ valid: boolean; errors: string[] }> {
  const r = await validateXML({ xml: { fileName: 'dts.xml', contents: xml }, schema: SCHEMA, maxMemoryPages: 2048 });
  return { valid: r.valid, errors: r.errors.map((e) => e.message) };
}
