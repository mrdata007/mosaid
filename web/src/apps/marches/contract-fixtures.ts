// Invented MP3 "server" for tests and Playwright (no company data): the worked example of the spec
// (docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md): contract M-001, public works, 20 % VAT, CCAG-T
// default terms, L1 Terrassement 1 000 m3 x 50,00 DH and L2 Béton 200 m3 x 1 200,00 DH; D1 (L1 400, L2 50) invoiced,
// D2 (L1 1 000, L2 150) approved by the buyer and the Checker (retenue capped at 2 436 000 c). M-002 has a late
// payment in a quarter without a moratory rate; P-001 is a private contract ("Situation n°", "Client"). The figures
// this file derives (décompte totals, VAT on the running total, retenue cap, penalty, payment clock) stand in for the
// database in tests only: the screens never compute them. Every answer goes through the op's output schema (the
// transport), so it cannot drift from the contract. `withWonTender` adds a won tender carrying the worked example's
// lines to the Marchés server, for the run path won tender -> Créer le marché -> attachement -> décompte -> invoice.
import {
  contractsDossier,
  amendmentsApprove,
  amendmentsList,
  amendmentsSave,
  attachementsAccept,
  attachementsFile,
  attachementsGet,
  attachementsList,
  attachementsSave,
  contractGuaranteesSave,
  contractLinesList,
  contractsCreateFromTender,
  contractsGet,
  contractsList,
  contractsRequestTermsCheck,
  contractsSetStatus,
  contractsUpdate,
  contractsUpdateTerms,
  contractTermSetsList,
  decomptesCreate,
  decomptesCreateInvoice,
  decomptesGet,
  decomptesList,
  decomptesPropose,
  decomptesRecordApproved,
  decomptesRequestCheck,
  decomptesSave,
  holdbacksList,
  paymentClocksSave,
  publicPaymentsList,
  receptionsList,
  receptionsSave,
  serviceOrdersDelete,
  serviceOrdersList,
  serviceOrdersSave,
  tenderLinesImport,
  tenderLinesList,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { OWNER_CODES, type MarchesServer } from './fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const contractId = (n: number) => id('8690', n);
export const priceLineId = (n: number) => id('8691', n);
export const attachementId = (n: number) => id('8692', n);
export const decompteId = (n: number) => id('8693', n);
export const invoiceId = (n: number) => id('8694', n);
const customerId = (n: number) => id('8695', n);
const projectId = (n: number) => id('8696', n);
const misc = (n: number) => id('8697', n);
export const WON_TENDER_ID = id('8680', 990);

/** The MP3 codes (0130): owners get all three (and sales.manage for the invoice). */
export const CONTRACT_CODES = {
  owner: [...OWNER_CODES, 'contracts.view', 'contracts.manage', 'contracts.post', 'sales.manage', 'sales.post'],
  ventes: ['tenders.view', 'tenders.manage', 'sales.view', 'partners.view', 'drive.view', 'chatter.post', 'contracts.view', 'contracts.manage'],
  checker: ['tenders.view', 'text.check', 'sales.view', 'partners.view', 'chatter.post', 'drive.view', 'contracts.view'],
  /** Marchés without the MP3 codes (an existing company before its owner gives them). */
  noContracts: OWNER_CODES,
  /** W2-B review: reads contracts, not tenders (no tenders.view: guarantees.list is refused). */
  contractsOnly: ['contracts.view'],
} as const;

type ContractRec = NonNullable<OpOutput<typeof contractsGet>>;
type Terms = ContractRec['terms'];
type PriceLine = OpOutput<typeof contractLinesList>[number] & { contractId: string };
type DecRec = NonNullable<OpOutput<typeof decomptesGet>>;
type Totals = DecRec['ours']['cumulative'];
type PayRow = OpOutput<typeof publicPaymentsList>['rows'][number];
type Holdback = OpOutput<typeof holdbacksList>['rows'][number];

interface C {
  id: string;
  number: string;
  object: string;
  nature: ContractRec['nature'];
  clientKind: ContractRec['clientKind'];
  customerId: string;
  customerName: string;
  tenderId: string | null;
  projectId: string;
  status: ContractRec['status'];
  resiliationNote: string | null;
  approvalNotifiedOn: string;
  executionDays: number;
  terms: Terms;
  termsRev: number;
  termsCheckRev: number | null;
  termsCheckWaiting: boolean;
  initial: { ht: number; vat: number; ttc: number };
  amendmentsTtc: number;
  invoicedTtc: number;
  startOn: string | null;
  plannedEndOn: string | null;
  daysLate: number;
  invoiceCount: number;
  guaranteeCount: number;
  rev: number;
  createdAt: string;
}
interface D {
  id: string;
  contractId: string;
  number: number;
  kind: DecRec['kind'];
  status: DecRec['status'];
  attachementId: string | null;
  periodTo: string;
  penaltyDaysOurs: number;
  buyerApprovedOn: string | null;
  buyerNetCumCentimes: number | null;
  invoiceId: string | null;
  rev: number;
  checkRev: number | null;
  checkWaiting: boolean;
  /** price line id -> cumulative quantities */
  qty: Map<string, { ours: number; buyer: number | null }>;
  adjustments: { code: DecRec['adjustments'][number]['code']; label: string; sign: 1 | -1; ours: number; buyer: number | null }[];
}
interface A {
  id: string;
  contractId: string;
  number: number;
  periodFrom: string;
  periodTo: string;
  status: 'brouillon' | 'remis' | 'accepte';
  filedOn: string | null;
  signedOn: string | null;
  qty: Map<string, number>;
}

export const CCAG_T: Terms = {
  termSet: 'travaux_ccag_t_2016',
  cautionDefinitiveBp: 300,
  cautionDefinitiveDays: 20,
  retenueBp: 1000,
  retenueCapBp: 700,
  retenueBasis: 'ttc',
  retenueReplacedByCaution: false,
  penaltyPerDayMillionths: 1000,
  penaltyCapBp: 800,
  paymentDays: 60,
  guaranteeMonths: 12,
  revisable: false,
  revisionFormula: null,
  advanceTerms: null,
  revisionVatRateBp: 2000,
  paymentDecree: true,
};
const EMPTY_TERMS: Terms = { termSet: null, cautionDefinitiveBp: null, cautionDefinitiveDays: null, retenueBp: null, retenueCapBp: null, retenueBasis: null, retenueReplacedByCaution: null, penaltyPerDayMillionths: null, penaltyCapBp: null, paymentDays: null, guaranteeMonths: null, revisable: null, revisionFormula: null, advanceTerms: null, revisionVatRateBp: null, paymentDecree: null };

const roundHalfAway = (x: number) => Math.sign(x) * Math.round(Math.abs(x));
/** Calendar days between two ISO dates (fixture only: the database computes every clock). */
const dayNo = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86_400_000;
const isoOf = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => isoOf(dayNo(s) + n);
const quarterOf = (s: string) => `${s.slice(0, 4)}-Q${Math.floor((Number(s.slice(5, 7)) - 1) / 3) + 1}`;

export interface ContractsOptions {
  codes?: readonly string[];
  /** Casablanca day of "today" (default 2026-11-19). */
  today?: string;
  /** Adds the won tender "AO 03/2026" with the worked example's lines to the Marchés server. */
  withWonTender?: boolean;
  empty?: boolean;
}

export function contractsServer(mp: MarchesServer, opts: ContractsOptions = {}) {
  const codes = new Set(opts.codes ?? CONTRACT_CODES.owner);
  const has = (c: string) => codes.has(c);
  const today = opts.today ?? '2026-11-19';
  const events = new Map<string, { content: string; answer: unknown }>();
  let n = 500;
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  /** Moratory rates (the admin script's table): 2026-Q4 is missing. */
  const rates = new Map<string, number>([
    ['2025-Q4', 340],
    ['2026-Q1', 350],
    ['2026-Q2', 360],
    ['2026-Q3', 360],
  ]);

  const contract = (k: number, extra: Partial<C>): C => ({
    id: contractId(k),
    number: `M-00${k}`,
    object: '',
    nature: 'travaux',
    clientKind: 'public',
    customerId: customerId(1),
    customerName: 'Commune Démo',
    tenderId: null,
    projectId: projectId(k),
    status: 'en_cours',
    resiliationNote: null,
    approvalNotifiedOn: '2026-01-05',
    executionDays: 90,
    terms: { ...CCAG_T },
    termsRev: 1,
    termsCheckRev: 1,
    termsCheckWaiting: false,
    initial: { ht: 0, vat: 0, ttc: 0 },
    amendmentsTtc: 0,
    invoicedTtc: 0,
    startOn: '2026-01-15',
    plannedEndOn: '2026-05-09',
    daysLate: 0,
    invoiceCount: 0,
    guaranteeCount: 1,
    rev: 1,
    createdAt: '2026-01-05T09:00:00.000Z',
    ...extra,
  });

  const contracts: C[] = [];
  const lines: PriceLine[] = [];
  const decs: D[] = [];
  const atts: A[] = [];
  const orders: (OpOutput<typeof serviceOrdersList>[number])[] = [];
  const amendments: (OpOutput<typeof amendmentsList>[number])[] = [];
  const receptions: (OpOutput<typeof receptionsList>[number])[] = [];
  const holdbacks: Holdback[] = [];
  const clocks = new Map<string, { filedOn: string; serviceFaitOn: string | null; paidOn: string | null }>();
  const invoiceNumbers = new Map<string, string | null>();

  const addLine = (cid: string, extra: Partial<PriceLine>) => {
    const position = lines.filter((l) => l.contractId === cid).length + 1;
    const l: PriceLine = { id: priceLineId(n++), contractId: cid, kind: 'prix', position, lotId: null, priceNo: null, designation: '', unit: null, quantity: null, unitPriceCentimes: null, vatRateBp: 2000, htCentimes: null, qtyDoneCum: 0, donePercent: null, ...extra };
    if (l.kind === 'prix' && l.quantity !== null && l.unitPriceCentimes !== null) l.htCentimes = roundHalfAway(l.quantity * l.unitPriceCentimes);
    lines.push(l);
    return l;
  };
  /** Initial HT / VAT / TTC from the frozen lines (per rate, as app.tender_amounts). */
  const freezeAmounts = (c: C) => {
    const byRate = new Map<number, number>();
    for (const l of lines.filter((x) => x.contractId === c.id && x.kind === 'prix')) byRate.set(l.vatRateBp ?? 0, (byRate.get(l.vatRateBp ?? 0) ?? 0) + (l.htCentimes ?? 0));
    const ht = [...byRate.values()].reduce((s, v) => s + v, 0);
    const vat = [...byRate].reduce((s, [r, v]) => s + roundHalfAway((v * r) / 10_000), 0);
    c.initial = { ht, vat, ttc: ht + vat };
  };
  const newDec = (cid: string, number: number, extra: Partial<D>): D => {
    const d: D = { id: decompteId(n++), contractId: cid, number, kind: 'provisoire', status: 'brouillon', attachementId: null, periodTo: today, penaltyDaysOurs: 0, buyerApprovedOn: null, buyerNetCumCentimes: null, invoiceId: null, rev: 1, checkRev: null, checkWaiting: false, qty: new Map(), adjustments: [], ...extra };
    decs.push(d);
    return d;
  };

  if (!opts.empty) {
    // M-001: the worked example
    const m1 = contract(1, { number: 'M-001', object: 'Travaux de terrassement et de béton — quartier Démo', invoicedTtc: 9_600_000, invoiceCount: 1, tenderId: null });
    contracts.push(m1);
    addLine(m1.id, { kind: 'section', designation: 'Série 100 — Terrassement et béton', vatRateBp: null });
    const l1 = addLine(m1.id, { priceNo: '101', designation: 'Terrassement', unit: 'm3', quantity: 1000, unitPriceCentimes: 5000 });
    const l2 = addLine(m1.id, { priceNo: '102', designation: 'Béton', unit: 'm3', quantity: 200, unitPriceCentimes: 120_000 });
    freezeAmounts(m1);
    const d1 = newDec(m1.id, 1, { status: 'facture', periodTo: '2026-02-28', buyerApprovedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000, invoiceId: invoiceId(1), checkRev: 1 });
    d1.qty.set(l1.id, { ours: 400, buyer: 400 }).set(l2.id, { ours: 50, buyer: 50 });
    const d2 = newDec(m1.id, 2, { status: 'approuve', periodTo: '2026-04-30', buyerApprovedOn: '2026-05-12', buyerNetCumCentimes: 25_164_000, checkRev: 1 });
    d2.qty.set(l1.id, { ours: 1000, buyer: 1000 }).set(l2.id, { ours: 150, buyer: 150 });
    invoiceNumbers.set(invoiceId(1), 'FA-2026-0041');
    holdbacks.push({ id: misc(1), contractId: m1.id, contractNumber: m1.number, decompteId: d1.id, decompteNumber: 1, invoiceId: invoiceId(1), invoiceNumber: 'FA-2026-0041', kind: 'retenue_garantie', amountCentimes: 960_000, expectedReleaseOn: null, releasedOn: null });
    // D1's clock: due 2026-03-20, paid 2026-04-19 -> 30 days late, 25 304 c (spec)
    clocks.set(d1.id, { filedOn: '2025-12-19', serviceFaitOn: '2026-01-19', paidOn: '2026-04-19' });
    orders.push({ id: misc(2), contractId: m1.id, number: 1, kind: 'commencement', notifiedOn: '2026-01-12', effectiveOn: '2026-01-15', days: null, note: null, documentId: null });

    // M-002: a late payment in 2026-Q4 (no moratory rate yet)
    const m2 = contract(2, { number: 'M-002', object: 'Aménagement d’une place publique', customerName: 'Office Démo', customerId: customerId(2), invoicedTtc: 2_400_000, invoiceCount: 1, startOn: '2026-06-01', plannedEndOn: '2026-12-31' });
    contracts.push(m2);
    const l3 = addLine(m2.id, { priceNo: '1', designation: 'Pavés', unit: 'm2', quantity: 500, unitPriceCentimes: 20_000 });
    freezeAmounts(m2);
    const d3 = newDec(m2.id, 1, { status: 'facture', periodTo: '2026-07-31', buyerApprovedOn: '2026-08-05', buyerNetCumCentimes: 2_160_000, invoiceId: invoiceId(2), checkRev: 1 });
    d3.qty.set(l3.id, { ours: 100, buyer: 100 });
    invoiceNumbers.set(invoiceId(2), 'FA-2026-0077');
    clocks.set(d3.id, { filedOn: '2026-08-10', serviceFaitOn: null, paidOn: null });

    // P-001: a private contract (Situation n°, Client, no payment clock)
    const p1 = contract(3, { number: 'P-001', object: 'Villa Démo — gros œuvre', clientKind: 'private', customerName: 'Société Privée Démo SARL', customerId: customerId(3), terms: { ...CCAG_T, termSet: 'prive', paymentDecree: false, paymentDays: 30 } });
    contracts.push(p1);
    const l4 = addLine(p1.id, { priceNo: '1', designation: 'Maçonnerie', unit: 'm3', quantity: 80, unitPriceCentimes: 90_000 });
    freezeAmounts(p1);
    const d4 = newDec(p1.id, 1, { status: 'propose', periodTo: '2026-10-31', checkRev: null });
    d4.qty.set(l4.id, { ours: 20, buyer: null });
    contracts.forEach((c) => (c.rev = 1));
  }

  // ---- the décompte calculation (stands in for app.decompte_compute) -----------------------------------
  const contractOf = (cid: string) => contracts.find((c) => c.id === cid)!;
  const prixLines = (cid: string) => lines.filter((l) => l.contractId === cid && l.kind === 'prix').sort((a, b) => a.position - b.position);
  const currentTtc = (c: C) => c.initial.ttc + c.amendmentsTtc;
  const zero = (): Totals => ({ worksHt: 0, revisionHt: 0, ht: 0, vat: 0, ttc: 0, retenue: 0, penalty: 0, advance: 0, withholding: 0, other: 0, net: 0 });
  interface Cum {
    totals: Totals;
    htByRate: Map<number, number>;
    vatByRate: Map<number, number>;
    retenueCap: boolean;
    penaltyCap: boolean;
  }
  const empty = (): Cum => ({ totals: zero(), htByRate: new Map(), vatByRate: new Map(), retenueCap: false, penaltyCap: false });
  const previousOf = (d: D) => decs.find((x) => x.contractId === d.contractId && x.number === d.number - 1);
  const qtyOf = (d: D, lid: string, side: 'ours' | 'buyer') => {
    const q = d.qty.get(lid);
    if (!q) return 0;
    return side === 'ours' ? q.ours : (q.buyer ?? q.ours);
  };
  const adj = (d: D, code: string, side: 'ours' | 'buyer') => d.adjustments.filter((a) => a.code === code).reduce((s, a) => s + a.sign * (side === 'ours' ? a.ours : (a.buyer ?? a.ours)), 0);
  const compute = (d: D, side: 'ours' | 'buyer'): Cum => {
    const c = contractOf(d.contractId);
    const t = c.terms;
    const htByRate = new Map<number, number>();
    for (const l of prixLines(c.id)) {
      const rate = l.vatRateBp ?? 0;
      htByRate.set(rate, (htByRate.get(rate) ?? 0) + roundHalfAway(qtyOf(d, l.id, side) * (l.unitPriceCentimes ?? 0)));
    }
    const worksHt = [...htByRate.values()].reduce((s, v) => s + v, 0);
    const revisionHt = adj(d, 'revision_prix', side);
    if (revisionHt !== 0) {
      const r = t.revisionVatRateBp ?? 0;
      htByRate.set(r, (htByRate.get(r) ?? 0) + revisionHt);
    }
    const vatByRate = new Map<number, number>();
    for (const [rate, ht] of htByRate) vatByRate.set(rate, roundHalfAway((ht * rate) / 10_000)); // VAT on the running total (as the server)
    const ht = worksHt + revisionHt;
    const vat = [...vatByRate.values()].reduce((s, v) => s + v, 0);
    const ttc = ht + vat;
    const cur = currentTtc(c);
    const capBase = t.retenueBasis === 'ht' ? c.initial.ht : cur;
    const uncapped = roundHalfAway(((t.retenueBasis === 'ht' ? ht : ttc) * (t.retenueBp ?? 0)) / 10_000);
    const cap = roundHalfAway((capBase * (t.retenueCapBp ?? 0)) / 10_000);
    const retenue = t.retenueReplacedByCaution ? 0 : Math.min(uncapped, cap);
    const pUncapped = roundHalfAway((cur * (t.penaltyPerDayMillionths ?? 0) * d.penaltyDaysOurs) / 1_000_000);
    const pCap = roundHalfAway((cur * (t.penaltyCapBp ?? 0)) / 10_000);
    const penalty = Math.min(pUncapped, pCap);
    const advance = -adj(d, 'avance_remboursement', side);
    const withholding = -adj(d, 'retenue_source', side);
    const other = adj(d, 'autre', side);
    const net = ttc - retenue - penalty - advance - withholding + other;
    return { totals: { worksHt, revisionHt, ht, vat, ttc, retenue, penalty, advance, withholding, other, net }, htByRate, vatByRate, retenueCap: !t.retenueReplacedByCaution && uncapped > cap, penaltyCap: pUncapped >= pCap && pCap > 0 };
  };
  const minus = (a: Totals, b: Totals): Totals => Object.fromEntries(Object.keys(a).map((k) => [k, a[k as keyof Totals] - b[k as keyof Totals]])) as Totals;
  const hasBuyer = (d: D) => d.status !== 'brouillon' || [...d.qty.values()].some((q) => q.buyer !== null);
  const side = (d: D, s: 'ours' | 'buyer') => {
    const cum = compute(d, s);
    const prevD = previousOf(d);
    const prev = prevD ? compute(prevD, 'buyer').totals : zero();
    return { cum, side: { cumulative: cum.totals, period: minus(cum.totals, prev) } };
  };
  const decState = (d: D): DecRec['checkState'] => (d.checkRev === d.rev ? 'approved' : d.checkWaiting ? 'waiting' : 'none');
  const termsState = (c: C): ContractRec['termsCheckState'] => (c.termsCheckRev === c.termsRev ? 'approved' : c.termsCheckWaiting ? 'waiting' : 'none');
  // as app._contract_terms_complete (0661): the revision VAT is needed only when the prices are revisable
  const termsComplete = (c: C) => Object.entries(c.terms).every(([k, v]) => v !== null || k === 'revisionFormula' || k === 'advanceTerms' || (k === 'revisionVatRateBp' && c.terms.revisable === false));
  const decRow = (d: D): OpOutput<typeof decomptesList>['rows'][number] => {
    const c = contractOf(d.contractId);
    const o = side(d, 'ours').side;
    return { id: d.id, contractId: c.id, contractNumber: c.number, clientKind: c.clientKind, number: d.number, kind: d.kind, status: d.status, periodTo: d.periodTo, netCumCentimes: o.cumulative.net, netPeriodCentimes: o.period.net, buyerNetCumCentimes: d.buyerNetCumCentimes, invoiceId: d.invoiceId, checkState: decState(d) };
  };
  const decGet = (d: D): DecRec => {
    const c = contractOf(d.contractId);
    const ours = side(d, 'ours');
    const buyer = hasBuyer(d) ? side(d, 'buyer') : null;
    const ls = prixLines(c.id).map((l) => {
      const q = d.qty.get(l.id) ?? { ours: 0, buyer: null };
      const htOurs = roundHalfAway(q.ours * (l.unitPriceCentimes ?? 0));
      const htBuyer = q.buyer === null ? null : roundHalfAway(q.buyer * (l.unitPriceCentimes ?? 0));
      return { priceLineId: l.id, priceNo: l.priceNo, designation: l.designation, unit: l.unit, unitPriceCentimes: l.unitPriceCentimes ?? 0, vatRateBp: l.vatRateBp ?? 0, qtyCumOurs: q.ours, qtyCumBuyer: q.buyer, htOurs, htBuyer, gap: q.buyer !== null && q.buyer !== q.ours };
    });
    const rule = (code: 'retenue_garantie' | 'penalite', o: number, b: number | null) => ({ id: null, code, label: code === 'retenue_garantie' ? 'Retenue de garantie' : 'Pénalités de retard', sign: -1 as const, basis: 'rule' as const, amountCumOurs: o, amountCumBuyer: b, gap: b !== null && b !== o });
    const adjustments = [
      rule('retenue_garantie', ours.cum.totals.retenue, buyer ? buyer.cum.totals.retenue : null),
      rule('penalite', ours.cum.totals.penalty, buyer ? buyer.cum.totals.penalty : null),
      ...d.adjustments.map((a, i) => ({ id: misc(900 + i), code: a.code, label: a.label, sign: a.sign, basis: 'manual' as const, amountCumOurs: a.ours, amountCumBuyer: a.buyer, gap: a.buyer !== null && a.buyer !== a.ours })),
    ];
    return {
      id: d.id,
      contractId: c.id,
      contractNumber: c.number,
      clientKind: c.clientKind,
      number: d.number,
      kind: d.kind,
      status: d.status,
      attachementId: d.attachementId,
      periodTo: d.periodTo,
      penaltyDaysOurs: d.penaltyDaysOurs,
      buyerApprovedOn: d.buyerApprovedOn,
      buyerNetCumCentimes: d.buyerNetCumCentimes,
      buyerDocumentId: null,
      invoiceId: d.invoiceId,
      rev: d.rev,
      checkState: decState(d),
      checkRedo: false,
      lines: ls,
      adjustments,
      ours: ours.side,
      buyer: buyer ? buyer.side : null,
      retenueCapReached: ours.cum.retenueCap,
      penaltyCapReached: ours.cum.penaltyCap,
      buyerNetMatches: d.buyerNetCumCentimes === null || !buyer ? null : d.buyerNetCumCentimes === buyer.side.cumulative.net,
      termsComplete: termsComplete(c),
      // as the real read (BTP-001): our side editable only while brouillon; canManage = the right alone
      canEdit: d.status === 'brouillon' && has('contracts.manage'),
      canManage: has('contracts.manage'),
      canPost: d.status === 'approuve' && has('contracts.post') && has('sales.manage'),
    };
  };

  // ---- payment clock (stands in for app.payment_delay) ---------------------------------------------------
  const payRow = (d: D): PayRow => {
    const c = contractOf(d.contractId);
    const clock = clocks.get(d.id)!;
    const b = side(d, 'buyer').side.period;
    const base = b.ttc - b.retenue;
    const sf = clock.serviceFaitOn ?? addDays(clock.filedOn, 31);
    const decree = c.clientKind === 'public' && c.terms.paymentDecree === true;
    const due = addDays(sf, c.terms.paymentDays ?? 60);
    const end = clock.paidOn ?? today;
    const late = Math.max(0, dayNo(end) - dayNo(due));
    let interest: number | null = 0;
    const missing = new Set<string>();
    if (!decree) interest = null;
    else if (late > 0) {
      const perQuarter = new Map<string, number>();
      for (let x = dayNo(due) + 1; x <= dayNo(end); x++) perQuarter.set(quarterOf(isoOf(x)), (perQuarter.get(quarterOf(isoOf(x))) ?? 0) + 1);
      let sum = 0;
      for (const [q, days] of perQuarter) {
        const r = rates.get(q);
        if (r === undefined) missing.add(q);
        else sum += roundHalfAway((base * days * r) / (10_000 * 365));
      }
      interest = missing.size > 0 ? null : sum;
    }
    return { decompteId: d.id, contractId: c.id, contractNumber: c.number, decompteNumber: d.number, invoiceId: d.invoiceId, invoiceNumber: d.invoiceId ? (invoiceNumbers.get(d.invoiceId) ?? null) : null, baseCentimes: base, filedOn: clock.filedOn, serviceFaitOn: sf, dueOn: due, paidOn: clock.paidOn, daysLate: late, interestCentimes: interest, missingQuarters: [...missing].sort(), clientKind: c.clientKind };
  };

  const contractRow = (c: C): OpOutput<typeof contractsList>['rows'][number] => ({
    id: c.id,
    number: c.number,
    object: c.object,
    nature: c.nature,
    clientKind: c.clientKind,
    customerId: c.customerId,
    customerName: c.customerName,
    tenderId: c.tenderId,
    projectId: c.projectId,
    status: c.status,
    approvalNotifiedOn: c.approvalNotifiedOn,
    executionDays: c.executionDays,
    initialTtcCentimes: c.initial.ttc,
    currentTtcCentimes: currentTtc(c),
    invoicedTtcCentimes: c.invoicedTtc,
    plannedEndOn: c.plannedEndOn,
    daysLate: c.daysLate,
    decompteCount: decs.filter((d) => d.contractId === c.id).length,
    termsCheckState: termsState(c),
    createdAt: c.createdAt,
  });
  const contractGet = (c: C): ContractRec => ({
    id: c.id,
    number: c.number,
    object: c.object,
    nature: c.nature,
    clientKind: c.clientKind,
    direction: 'sale',
    customerId: c.customerId,
    customerName: c.customerName,
    tenderId: c.tenderId,
    lotIds: [],
    projectId: c.projectId,
    driveFolderId: null,
    status: c.status,
    resiliationNote: c.resiliationNote,
    approvalNotifiedOn: c.approvalNotifiedOn,
    executionDays: c.executionDays,
    terms: c.terms,
    termsRev: c.termsRev,
    termsCheckState: termsState(c),
    termsCheckRedo: termsState(c) === 'none' && c.termsCheckRev !== null,
    amounts: { initialHtCentimes: c.initial.ht, initialVatCentimes: c.initial.vat, initialTtcCentimes: c.initial.ttc, currentTtcCentimes: currentTtc(c), invoicedTtcCentimes: c.invoicedTtc },
    deadline: { startOn: c.startOn, plannedEndOn: c.plannedEndOn, stoppedDays: 0, extensionDays: 0, daysLate: c.daysLate },
    decompteCount: decs.filter((d) => d.contractId === c.id).length,
    invoiceCount: c.invoiceCount,
    guaranteeCount: c.guaranteeCount,
    documentCount: 0,
    rev: c.rev,
    canManage: has('contracts.manage'),
    canPost: has('contracts.post') && has('sales.manage'),
    createdAt: c.createdAt,
  });
  const attRow = (a: A): OpOutput<typeof attachementsList>[number] => ({ id: a.id, contractId: a.contractId, number: a.number, periodFrom: a.periodFrom, periodTo: a.periodTo, status: a.status, filedOn: a.filedOn, signedOn: a.signedOn, documentId: null, lineCount: [...a.qty.values()].filter((q) => q > 0).length });
  const prevAttCum = (a: A, lid: string) => atts.filter((x) => x.contractId === a.contractId && x.number < a.number).reduce((s, x) => s + (x.qty.get(lid) ?? 0), 0);

  const calls: { name: string; input: unknown }[] = [];
  const entry = <O extends FixtureEntry['op']>(op: O, fn: (input: never) => Answer): FixtureEntry => ({
    op,
    answer: (input) => {
      calls.push({ name: op.name, input });
      return fn(input as never);
    },
  });
  const guard = (code: string, fn: () => Answer) => (has(code) ? fn() : fail(403, 'forbidden_role'));
  /** 0047 replay: same event + same content -> the first answer; other content -> invalid_event. */
  const once = (q: { clientEventId: string }, fn: () => Answer): Answer => {
    const key = JSON.stringify({ ...q, clientEventId: undefined });
    const seen = events.get(q.clientEventId);
    if (seen) return seen.content === key ? ok(seen.answer) : fail(400, 'invalid_event');
    const a = fn();
    if (a.status === 200) events.set(q.clientEventId, { content: key, answer: (a.body as { data: unknown }).data });
    return a;
  };
  const findC = (cid: string) => contracts.find((c) => c.id === cid);
  const findD = (did: string) => decs.find((d) => d.id === did);
  const findA = (aid: string) => atts.find((a) => a.id === aid);

  if (opts.withWonTender) {
    // a won tender with the worked example's lines (the Marchés server takes lines on an open tender only)
    const base = mp.tenders[2]!;
    mp.tenders.push({ ...base, id: WON_TENDER_ID, reference: 'AO 03/2026', object: 'Travaux de terrassement et de béton — quartier Démo', buyerName: 'Commune Démo', stage: 'preparation', estimateCentimes: 35_000_000, cautionCentimes: null, submissionDeadline: '2026-02-01T10:00:00.000Z', submissionDeadlineLocal: '2026-02-01T10:00', driveFolderId: null, documentCount: 0 });
    mp.entries.find((e) => e.op === tenderLinesImport)!.answer({
      tenderId: WON_TENDER_ID,
      lotId: null,
      lines: [
        { kind: 'prix', priceNo: '101', designation: 'Terrassement', unit: 'm3', quantity: 1000, unitPriceCentimes: 5000, vatRateBp: 2000 },
        { kind: 'prix', priceNo: '102', designation: 'Béton', unit: 'm3', quantity: 200, unitPriceCentimes: 120_000, vatRateBp: 2000 },
      ],
    });
    mp.tenders.at(-1)!.stage = 'gagne';
    mp.calls.length = 0;
  }

  const entries: FixtureEntry[] = [
    entry(contractsList, (q: OpInput<typeof contractsList>) => {
      let rows = [...contracts];
      const f = q.filters ?? [];
      const st = f.filter((x) => x !== 'public' && x !== 'private' && x !== 'late');
      if (st.length) rows = rows.filter((c) => st.includes(c.status));
      const kinds = f.filter((x) => x === 'public' || x === 'private');
      if (kinds.length) rows = rows.filter((c) => kinds.includes(c.clientKind));
      if (f.includes('late')) rows = rows.filter((c) => c.daysLate > 0);
      if (q.groupBy === 'status' && q.groupKey) rows = rows.filter((c) => c.status === q.groupKey!.value);
      if (q.search) {
        const s = q.search.text.toLocaleLowerCase('fr');
        rows = rows.filter((c) => (q.search!.field === 'number' ? c.number : q.search!.field === 'customer' ? c.customerName : c.object).toLocaleLowerCase('fr').includes(s));
      }
      const groups = q.groupBy === 'status' && !q.groupKey ? [...new Set(rows.map((c) => c.status))].map((s) => ({ key: s, label: s, count: rows.filter((c) => c.status === s).length, htCentimes: null, ttcCentimes: rows.filter((c) => c.status === s).reduce((t, c) => t + currentTtc(c), 0) })) : [];
      const offset = q.offset ?? 0;
      return ok({ rows: rows.slice(offset, offset + (q.limit ?? 80)).map(contractRow), total: rows.length, groups, totals: null });
    }),
    entry(contractsGet, (q: { contractId: string }) => {
      const c = findC(q.contractId);
      return ok(c ? contractGet(c) : null);
    }),
    entry(contractsCreateFromTender, (q: OpInput<typeof contractsCreateFromTender>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const t = mp.tenders.find((x) => x.id === q.tenderId);
          if (!t) return fail(404, 'not_found');
          if (t.stage !== 'gagne') return fail(409, 'invalid_transition');
          if (contracts.some((c) => c.tenderId === t.id)) return fail(409, 'duplicate_document');
          // _contract_insert needs the buyer customer (0214: tenders.set_buyer sets it first)
          if (!t.buyerCustomerId) return fail(400, 'invalid_event');
          if (contracts.some((c) => c.number === q.number)) return fail(409, 'duplicate_document');
          const k = n++;
          const c = contract(k, { id: contractId(k), number: q.number, object: t.object, nature: t.nature, customerName: t.buyerName, customerId: t.buyerCustomerId ?? customerId(1), tenderId: t.id, status: 'notifie', approvalNotifiedOn: q.approvalNotifiedOn, executionDays: q.executionDays, terms: t.nature === 'travaux' && (q.termSet ?? 'travaux_ccag_t_2016') === 'travaux_ccag_t_2016' ? { ...CCAG_T } : { ...EMPTY_TERMS, termSet: q.termSet ?? (t.nature === 'travaux' ? null : t.nature) }, termsCheckRev: null, startOn: null, plannedEndOn: null, guaranteeCount: 1, createdAt: `${today}T09:00:00.000Z` });
          contracts.push(c);
          t.contractId = c.id;
          const tl = (mp.entries.find((e) => e.op.name === 'tender_lines.list')!.answer({ tenderId: t.id }).body as { data: OpOutput<typeof tenderLinesList> }).data;
          for (const l of tl.lines) addLine(c.id, { kind: l.kind, priceNo: l.priceNo, designation: l.designation, unit: l.unit, quantity: l.quantity === null ? null : Number(l.quantity), unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp });
          freezeAmounts(c);
          // the prepared definitive caution: 3 % of the initial TTC, rounded up to the dirham
          const amount = Math.ceil((c.initial.ttc * (c.terms.cautionDefinitiveBp ?? 300)) / 10_000 / 100) * 100;
          // as 0130: the contract's guarantee carries contract_id only (tender_id NULL)
          mp.guarantees.push({ id: misc(n++), tenderId: null, contractId: c.id, contractNumber: c.number, contractTenderId: t.id, lotId: null, kind: 'definitive', form: 'caution_bancaire', bank: null, reference: null, amountCentimes: amount, amountReason: null, issuedOn: null, expectedReleaseOn: null, releaseAskedOn: null, releasedOn: null, calledOn: null, status: 'a_constituer', createdAt: `${today}T09:00:00.000Z`, documentId: null, callNote: null, rev: 1, checkRev: null, checkWaiting: false });
          return ok({ id: c.id });
        }),
      ),
    ),
    entry(contractsUpdate, (q: OpInput<typeof contractsUpdate>) =>
      guard('contracts.manage', () => {
        const c = findC(q.contractId);
        if (!c) return fail(404, 'not_found');
        Object.assign(c, Object.fromEntries(Object.entries(q.fields).filter(([, v]) => v !== undefined)));
        c.rev++;
        return ok({ ok: true });
      }),
    ),
    entry(contractsUpdateTerms, (q: OpInput<typeof contractsUpdateTerms>) =>
      guard('contracts.manage', () => {
        const c = findC(q.contractId);
        if (!c) return fail(404, 'not_found');
        for (const [k, v] of Object.entries(q.terms)) if (v !== undefined) (c.terms as Record<string, unknown>)[k] = v;
        if (c.clientKind === 'private') c.terms.paymentDecree = false;
        c.termsRev++;
        c.termsCheckWaiting = false;
        return ok({ ok: true });
      }),
    ),
    entry(contractsRequestTermsCheck, (q: { contractId: string }) =>
      guard('contracts.manage', () => {
        const c = findC(q.contractId);
        if (!c) return fail(404, 'not_found');
        if (!termsComplete(c)) return fail(409, 'terms_incomplete');
        if (termsState(c) === 'approved') return fail(409, 'already_decided');
        c.termsCheckWaiting = true;
        return ok({ checkId: misc(700 + c.termsRev) });
      }),
    ),
    entry(contractsSetStatus, (q: OpInput<typeof contractsSetStatus>) =>
      guard('contracts.manage', () => {
        const c = findC(q.contractId);
        if (!c) return fail(404, 'not_found');
        if (q.status === 'resilie' && q.note === null) return fail(400, 'invalid_event');
        const okMove = (q.status === 'solde' && c.status === 'recu_definitif') || (q.status === 'resilie' && ['notifie', 'en_cours', 'ajourne', 'recu_provisoire'].includes(c.status));
        if (!okMove) return fail(409, 'invalid_transition');
        c.status = q.status;
        if (q.status === 'resilie') c.resiliationNote = q.note;
        return ok({ ok: true });
      }),
    ),
    entry(contractTermSetsList, () =>
      ok([
        { id: misc(801), key: 'travaux_ccag_t_2016', label: 'Travaux — CCAG-T 2016', terms: CCAG_T, toCheck: true },
        { id: misc(802), key: 'fournitures', label: 'Fournitures', terms: EMPTY_TERMS, toCheck: true },
        { id: misc(803), key: 'services', label: 'Services', terms: EMPTY_TERMS, toCheck: true },
        { id: misc(804), key: 'prive', label: 'Marché privé', terms: EMPTY_TERMS, toCheck: true },
      ]),
    ),
    entry(contractLinesList, (q: { contractId: string }) => {
      const latest = decs.filter((d) => d.contractId === q.contractId).sort((a, b) => b.number - a.number)[0];
      return ok(
        lines
          .filter((l) => l.contractId === q.contractId)
          .sort((a, b) => a.position - b.position)
          .map(({ contractId: _c, ...l }) => {
            const done = l.kind === 'prix' && latest ? (latest.qty.get(l.id)?.ours ?? 0) : 0;
            return { ...l, qtyDoneCum: done, donePercent: l.kind === 'prix' && l.quantity ? Math.round((done / l.quantity) * 1000) / 10 : null };
          }),
      );
    }),
    entry(serviceOrdersList, (q: { contractId: string }) => ok(orders.filter((o) => o.contractId === q.contractId).sort((a, b) => a.number - b.number))),
    entry(serviceOrdersSave, (q: OpInput<typeof serviceOrdersSave>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const c = findC(q.contractId);
          if (!c) return fail(404, 'not_found');
          const f = q.fields;
          const kind = f.kind ?? 'autre';
          if ((kind === 'prolongation') !== (f.days !== undefined && f.days !== null)) return fail(400, 'invalid_event');
          const o = { id: misc(n++), contractId: c.id, number: orders.filter((x) => x.contractId === c.id).length + 1, kind, notifiedOn: f.notifiedOn ?? today, effectiveOn: f.effectiveOn ?? f.notifiedOn ?? today, days: f.days ?? null, note: f.note ?? null, documentId: null };
          orders.push(o);
          if (kind === 'commencement' && c.status === 'notifie') {
            c.status = 'en_cours';
            c.startOn = o.effectiveOn;
            c.plannedEndOn = addDays(o.effectiveOn!, c.executionDays - 1);
          }
          if (kind === 'arret' && c.status === 'en_cours') c.status = 'ajourne';
          if (kind === 'reprise' && c.status === 'ajourne') c.status = 'en_cours';
          return ok({ id: o.id });
        }),
      ),
    ),
    entry(serviceOrdersDelete, (q: { serviceOrderId: string }) =>
      guard('contracts.manage', () => {
        const i = orders.findIndex((o) => o.id === q.serviceOrderId);
        if (i < 0) return fail(404, 'not_found');
        orders.splice(i, 1);
        return ok({ ok: true });
      }),
    ),
    entry(amendmentsList, (q: { contractId: string }) => ok(amendments.filter((a) => a.contractId === q.contractId))),
    entry(amendmentsSave, (q: OpInput<typeof amendmentsSave>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const c = findC(q.contractId);
          if (!c) return fail(404, 'not_found');
          const ht = q.fields.amountChangeHtCentimes ?? 0;
          const rate = q.fields.vatRateBp ?? c.terms.revisionVatRateBp;
          if (ht !== 0 && rate === null) return fail(409, 'terms_incomplete');
          const vat = ht === 0 ? 0 : roundHalfAway((ht * rate!) / 10_000);
          const a = { id: misc(n++), contractId: c.id, number: amendments.filter((x) => x.contractId === c.id).length + 1, reason: q.fields.reason ?? '', amountChangeHtCentimes: ht, amountChangeVatCentimes: vat, amountChangeTtcCentimes: ht + vat, daysChange: q.fields.daysChange ?? 0, status: q.fields.status ?? 'projet', approvedOn: null, documentId: null };
          amendments.push(a);
          return ok({ id: a.id });
        }),
      ),
    ),
    entry(amendmentsApprove, (q: OpInput<typeof amendmentsApprove>) =>
      guard('contracts.manage', () => {
        const a = amendments.find((x) => x.id === q.amendmentId);
        if (!a) return fail(404, 'not_found');
        if (a.status === 'approuve') return fail(409, 'already_decided');
        if (a.status !== 'signe') return fail(409, 'invalid_transition');
        a.status = 'approuve';
        a.approvedOn = q.approvedOn ?? today;
        findC(a.contractId)!.amendmentsTtc += a.amountChangeTtcCentimes;
        return ok({ ok: true });
      }),
    ),
    entry(receptionsList, (q: { contractId: string }) => ok(receptions.filter((r) => r.contractId === q.contractId))),
    entry(receptionsSave, (q: OpInput<typeof receptionsSave>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const c = findC(q.contractId);
          if (!c) return fail(404, 'not_found');
          if (receptions.some((r) => r.contractId === c.id && r.kind === q.kind)) return fail(409, 'duplicate_document');
          if (q.kind === 'definitive' && !receptions.some((r) => r.contractId === c.id && r.kind === 'provisoire')) return fail(409, 'invalid_transition');
          const r = { id: misc(n++), contractId: c.id, kind: q.kind, receivedOn: q.fields.receivedOn ?? today, reservations: q.fields.reservations ?? null, reservationsDeadline: q.fields.reservationsDeadline ?? null, liftedOn: null, documentId: null };
          receptions.push(r);
          c.status = q.kind === 'provisoire' ? 'recu_provisoire' : 'recu_definitif';
          return ok({ id: r.id });
        }),
      ),
    ),
    entry(contractGuaranteesSave, (q: OpInput<typeof contractGuaranteesSave>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const c = findC(q.contractId);
          if (!c) return fail(404, 'not_found');
          if (!q.fields.amountCentimes) return fail(400, 'invalid_amount');
          const g = { id: misc(n++), tenderId: null, contractId: c.id, contractNumber: c.number, contractTenderId: c.tenderId, lotId: null, kind: q.kind, form: q.fields.form ?? 'caution_bancaire', bank: q.fields.bank ?? null, reference: q.fields.reference ?? null, amountCentimes: q.fields.amountCentimes, amountReason: q.fields.amountReason ?? null, issuedOn: q.fields.issuedOn ?? null, expectedReleaseOn: q.fields.expectedReleaseOn ?? null, releaseAskedOn: null, releasedOn: null, calledOn: null, status: q.fields.status ?? 'a_constituer', createdAt: `${today}T10:00:00.000Z`, documentId: null, callNote: null, rev: 1, checkRev: null, checkWaiting: false };
          mp.guarantees.push(g);
          c.guaranteeCount++;
          return ok({ id: g.id });
        }),
      ),
    ),
    entry(attachementsList, (q: { contractId: string }) => ok(atts.filter((a) => a.contractId === q.contractId).sort((a, b) => a.number - b.number).map(attRow))),
    entry(attachementsGet, (q: { attachementId: string }) => {
      const a = findA(q.attachementId);
      if (!a) return ok(null);
      const ls = prixLines(a.contractId).map((l) => ({ priceLineId: l.id, priceNo: l.priceNo, designation: l.designation, unit: l.unit, plannedQty: l.quantity, qtyPeriod: a.qty.get(l.id) ?? 0, qtyPreviousCum: prevAttCum(a, l.id) }));
      return ok({ ...attRow(a), lines: ls, canEdit: has('contracts.manage') && a.status === 'brouillon' });
    }),
    entry(attachementsSave, (q: OpInput<typeof attachementsSave>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const c = findC(q.contractId);
          if (!c) return fail(404, 'not_found');
          let a = q.attachementId ? findA(q.attachementId) : undefined;
          if (q.attachementId && !a) return fail(404, 'not_found');
          if (a && a.status !== 'brouillon') return fail(409, 'already_decided');
          if (!a) {
            a = { id: attachementId(n++), contractId: c.id, number: atts.filter((x) => x.contractId === c.id).length + 1, periodFrom: q.fields.periodFrom ?? today, periodTo: q.fields.periodTo ?? today, status: 'brouillon', filedOn: null, signedOn: null, qty: new Map() };
            atts.push(a);
          } else {
            if (q.fields.periodFrom) a.periodFrom = q.fields.periodFrom;
            if (q.fields.periodTo) a.periodTo = q.fields.periodTo;
          }
          if (a.periodTo < a.periodFrom) return fail(400, 'invalid_date');
          if (q.lines) {
            const prix = new Set(prixLines(c.id).map((l) => l.id));
            if (q.lines.some((l) => !prix.has(l.priceLineId))) return fail(400, 'invalid_event');
            a.qty = new Map(q.lines.map((l) => [l.priceLineId, l.qtyPeriod]));
          }
          return ok({ id: a.id });
        }),
      ),
    ),
    entry(attachementsFile, (q: OpInput<typeof attachementsFile>) =>
      guard('contracts.manage', () => {
        const a = findA(q.attachementId);
        if (!a) return fail(404, 'not_found');
        if (a.status !== 'brouillon') return fail(409, 'invalid_transition');
        a.status = 'remis';
        a.filedOn = q.filedOn ?? today;
        return ok({ ok: true });
      }),
    ),
    entry(attachementsAccept, (q: OpInput<typeof attachementsAccept>) =>
      guard('contracts.manage', () => {
        const a = findA(q.attachementId);
        if (!a) return fail(404, 'not_found');
        if (a.status !== 'remis') return fail(409, 'invalid_transition');
        a.status = 'accepte';
        a.signedOn = q.signedOn ?? today;
        return ok({ ok: true });
      }),
    ),
    entry(decomptesList, (q: OpInput<typeof decomptesList>) => {
      let rows = decs.filter((d) => !q.contractId || d.contractId === q.contractId);
      const f = q.filters ?? [];
      const st = f.filter((x) => x !== 'public' && x !== 'private');
      if (st.length) rows = rows.filter((d) => st.includes(d.status));
      const kinds = f.filter((x) => x === 'public' || x === 'private');
      if (kinds.length) rows = rows.filter((d) => kinds.includes(contractOf(d.contractId).clientKind));
      if (q.search) rows = rows.filter((d) => contractOf(d.contractId).number.toLocaleLowerCase('fr').includes(q.search!.text.toLocaleLowerCase('fr')));
      if (q.groupBy === 'status' && q.groupKey) rows = rows.filter((d) => d.status === q.groupKey!.value);
      rows = [...rows].sort((a, b) => b.periodTo.localeCompare(a.periodTo));
      const groups = q.groupBy === 'status' && !q.groupKey ? [...new Set(rows.map((d) => d.status))].map((s) => ({ key: s, label: s, count: rows.filter((d) => d.status === s).length, htCentimes: null, ttcCentimes: null })) : [];
      const offset = q.offset ?? 0;
      return ok({ rows: rows.slice(offset, offset + (q.limit ?? 80)).map(decRow), total: rows.length, groups, totals: null });
    }),
    entry(decomptesGet, (q: { decompteId: string }) => {
      const d = findD(q.decompteId);
      return ok(d ? decGet(d) : null);
    }),
    entry(decomptesCreate, (q: OpInput<typeof decomptesCreate>) =>
      guard('contracts.manage', () =>
        once(q, () => {
          const c = findC(q.contractId);
          if (!c) return fail(404, 'not_found');
          const mine = decs.filter((d) => d.contractId === c.id).sort((a, b) => b.number - a.number);
          if (mine[0] && mine[0].status !== 'facture') return fail(409, 'invalid_transition');
          if (q.kind === 'definitif' && !receptions.some((r) => r.contractId === c.id && r.kind === 'provisoire')) return fail(409, 'invalid_transition');
          const att = q.attachementId ? findA(q.attachementId) : undefined;
          const d = newDec(c.id, (mine[0]?.number ?? 0) + 1, { kind: q.kind ?? 'provisoire', attachementId: q.attachementId ?? null, periodTo: q.periodTo, penaltyDaysOurs: c.daysLate });
          for (const l of prixLines(c.id)) {
            const prevQ = mine[0]?.qty.get(l.id)?.ours ?? 0;
            const fromAtt = att ? atts.filter((x) => x.contractId === c.id && x.number <= att.number).reduce((s, x) => s + (x.qty.get(l.id) ?? 0), 0) : prevQ;
            d.qty.set(l.id, { ours: Math.round(Math.max(prevQ, fromAtt) * 1000) / 1000, buyer: null });
          }
          return ok({ id: d.id });
        }),
      ),
    ),
    entry(decomptesSave, (q: OpInput<typeof decomptesSave>) =>
      guard('contracts.manage', () => {
        const d = findD(q.decompteId);
        if (!d) return fail(404, 'not_found');
        if (d.status !== 'brouillon') return fail(409, 'invalid_transition');
        const prev = previousOf(d);
        if (q.lines) {
          for (const l of q.lines) if (prev && l.qtyCumOurs < (prev.qty.get(l.priceLineId)?.ours ?? 0)) return fail(409, 'cumulative_decrease');
          for (const l of q.lines) d.qty.set(l.priceLineId, { ours: l.qtyCumOurs, buyer: d.qty.get(l.priceLineId)?.buyer ?? null });
        }
        if (q.adjustments) {
          if (q.adjustments.some((a) => a.code === 'retenue_garantie' || a.code === 'penalite')) return fail(400, 'invalid_event');
          // as 0663: a non-zero revision with no revision VAT on the contract
          if (q.adjustments.some((a) => a.code === 'revision_prix' && a.amountCumOursCentimes !== 0) && contractOf(d.contractId).terms.revisionVatRateBp === null) return fail(409, 'revision_rate_missing');
          d.adjustments = q.adjustments.map((a) => ({ code: a.code, label: a.label, sign: a.sign, ours: a.amountCumOursCentimes, buyer: null }));
        }
        if (q.fields) Object.assign(d, Object.fromEntries(Object.entries(q.fields).filter(([, v]) => v !== undefined)));
        d.rev++;
        d.checkWaiting = false;
        return ok({ ok: true });
      }),
    ),
    entry(decomptesPropose, (q: { decompteId: string }) =>
      guard('contracts.manage', () => {
        const d = findD(q.decompteId);
        if (!d) return fail(404, 'not_found');
        if (d.status !== 'brouillon') return fail(409, 'invalid_transition');
        if (!termsComplete(contractOf(d.contractId))) return fail(409, 'terms_incomplete');
        d.status = 'propose';
        return ok({ ok: true });
      }),
    ),
    entry(decomptesRecordApproved, (q: OpInput<typeof decomptesRecordApproved>) =>
      guard('contracts.manage', () => {
        const d = findD(q.decompteId);
        if (!d) return fail(404, 'not_found');
        if (d.status !== 'propose' && d.status !== 'approuve') return fail(409, 'invalid_transition');
        if (q.adjustments?.some((a) => !d.adjustments.some((x) => x.code === a.code))) return fail(400, 'invalid_event');
        // the buyer's figures, kept only when the typed net matches the computed buyer net
        const before = { qty: new Map(d.qty), adjustments: d.adjustments.map((a) => ({ ...a })) };
        for (const l of q.lines ?? []) d.qty.set(l.priceLineId, { ours: d.qty.get(l.priceLineId)?.ours ?? 0, buyer: l.qtyCumBuyer });
        for (const a of q.adjustments ?? []) for (const x of d.adjustments.filter((y) => y.code === a.code)) x.buyer = a.amountCumBuyerCentimes;
        if (q.buyerNetCumCentimes !== side(d, 'buyer').side.cumulative.net) {
          d.qty = before.qty;
          d.adjustments = before.adjustments;
          return fail(400, 'totals_mismatch');
        }
        Object.assign(d, { status: 'approuve', buyerApprovedOn: q.approvedOn, buyerNetCumCentimes: q.buyerNetCumCentimes });
        d.rev++;
        return ok({ ok: true });
      }),
    ),
    entry(decomptesRequestCheck, (q: { decompteId: string }) =>
      guard('contracts.manage', () => {
        const d = findD(q.decompteId);
        if (!d) return fail(404, 'not_found');
        if (decState(d) === 'approved') return fail(409, 'already_decided');
        d.checkWaiting = true;
        return ok({ checkId: misc(600 + d.rev) });
      }),
    ),
    entry(decomptesCreateInvoice, (q: OpInput<typeof decomptesCreateInvoice>) =>
      has('contracts.post') && has('sales.manage')
        ? once(q, () => {
            const d = findD(q.decompteId);
            if (!d) return fail(404, 'not_found');
            if (d.status !== 'approuve') return fail(409, 'invalid_transition');
            const c = contractOf(d.contractId);
            if (decState(d) !== 'approved' || termsState(c) !== 'approved') return fail(409, 'check_required');
            const b = side(d, 'buyer');
            const prevD = previousOf(d);
            const prev = prevD ? compute(prevD, 'buyer') : empty();
            if ([...b.cum.htByRate].some(([r, ht]) => ht - (prev.htByRate.get(r) ?? 0) < 0)) return fail(409, 'negative_instalment');
            const inv = invoiceId(n++);
            invoiceNumbers.set(inv, null);
            const p = b.side.period;
            const hb = (kind: Holdback['kind'], amount: number) => amount !== 0 && holdbacks.push({ id: misc(n++), contractId: c.id, contractNumber: c.number, decompteId: d.id, decompteNumber: d.number, invoiceId: inv, invoiceNumber: null, kind, amountCentimes: amount, expectedReleaseOn: null, releasedOn: null });
            hb('retenue_garantie', p.retenue);
            hb('penalite', p.penalty);
            hb('avance_remboursement', p.advance);
            hb('retenue_source', p.withholding);
            d.status = 'facture';
            d.invoiceId = inv;
            c.invoicedTtc += p.ttc;
            c.invoiceCount++;
            return ok({ invoiceId: inv });
          })
        : fail(403, 'forbidden_role'),
    ),
    entry(holdbacksList, (q: OpInput<typeof holdbacksList>) => {
      let rows = holdbacks.filter((h) => !q.contractId || h.contractId === q.contractId);
      if (q.state === 'open') rows = rows.filter((h) => !h.releasedOn);
      if (q.state === 'released') rows = rows.filter((h) => h.releasedOn);
      return ok({ rows: [...rows].reverse(), total: rows.length, openCentimes: rows.filter((h) => !h.releasedOn).reduce((s, h) => s + h.amountCentimes, 0) });
    }),
    entry(publicPaymentsList, (q: OpInput<typeof publicPaymentsList>) => {
      let rows = decs.filter((d) => clocks.has(d.id) && (!q.contractId || d.contractId === q.contractId)).map(payRow);
      if (q.state === 'paid') rows = rows.filter((r) => r.paidOn);
      if (q.state === 'late') rows = rows.filter((r) => !r.paidOn && r.daysLate > 0);
      if (q.state === 'waiting') rows = rows.filter((r) => !r.paidOn);
      rows.sort((a, b) => Number(Boolean(a.paidOn)) - Number(Boolean(b.paidOn)) || b.daysLate - a.daysLate);
      return ok({ rows, total: rows.length });
    }),
    entry(paymentClocksSave, (q: OpInput<typeof paymentClocksSave>) =>
      guard('contracts.manage', () => {
        const d = findD(q.decompteId);
        if (!d) return fail(404, 'not_found');
        const c = contractOf(d.contractId);
        if (c.clientKind !== 'public' || c.terms.paymentDecree !== true || d.status !== 'facture') return fail(400, 'invalid_event');
        clocks.set(d.id, { filedOn: q.filedOn, serviceFaitOn: q.serviceFaitOn ?? null, paidOn: clocks.get(d.id)?.paidOn ?? null });
        return ok({ ok: true });
      }),
    ),
  ];

  return {
    entries,
    calls,
    contracts,
    decomptes: decs,
    attachements: atts,
    holdbacks,
    /** The Checker approves the contract's terms at their current revision. */
    approveTerms(cid: string) {
      const c = findC(cid)!;
      c.termsCheckRev = c.termsRev;
      c.termsCheckWaiting = false;
    },
    /** The Checker approves the décompte at its current revision. */
    approveDecompte(did: string) {
      const d = findD(did)!;
      d.checkRev = d.rev;
      d.checkWaiting = false;
    },
    /** The buyer's cumulative quantity of a line (a gap row when it differs from ours). */
    setBuyerQty(did: string, lid: string, qty: number) {
      const d = findD(did)!;
      d.qty.set(lid, { ours: d.qty.get(lid)?.ours ?? 0, buyer: qty });
    },
  };
}

export type ContractsServer = ReturnType<typeof contractsServer>;

// ---- Dossier du marché (M-MP-22, contracts.dossier) ----
type DossierAnswer = OpOutput<typeof contractsDossier>;
export const DOSSIER_PROJECT = '00000000-0000-4000-8000-0000000086a1';
export const DOSSIER_GUARANTEE = '00000000-0000-4000-8000-0000000086a2';
/** The db worked example (db/test/contract-dossier.test.ts), as the server answers it. */
export function dossierAnswer(over: Partial<DossierAnswer> = {}): DossierAnswer {
  return {
    contract: { id: contractId(1), number: 'M-001', object: 'Mur de soutènement', clientKind: 'public', status: 'en_cours', customerId: '00000000-0000-4000-8000-0000000086a3', customerName: 'Commune Test', projectId: DOSSIER_PROJECT, tenderId: null, plannedEndOn: '2026-04-14', daysLate: 0 },
    amount: { initialHtCentimes: 29_000_000, initialVatCentimes: 5_800_000, initialTtcCentimes: 34_800_000, avenantsTtcCentimes: 1_200_000, currentHtCentimes: 30_000_000, currentVatCentimes: 6_000_000, currentTtcCentimes: 36_000_000 },
    billing: { billedHtCentimes: 8_000_000, billedTtcCentimes: 9_600_000, billedBp: 2667, draftTtcCentimes: 0, paidCentimes: 5_000_000, outstandingCentimes: 3_640_000, invoiceCount: 1, attachementCount: 2, workDoneHtCentimes: 12_600_000, workDoneRevisionHtCentimes: 0, workNotBilledHtCentimes: 4_600_000, billedAheadHtCentimes: 0 },
    blocked: {
      retenueHeldCentimes: 960_000,
      cautionsCentimes: 870_000,
      totalCentimes: 1_830_000,
      cautions: [{ id: DOSSIER_GUARANTEE, kind: 'definitive', form: 'caution_bancaire', bank: 'Banque Test', reference: 'CD-1', status: 'active', amountCentimes: 870_000, expectedReleaseOn: '2027-06-30' }],
    },
    costs: {
      costBasis: 'ht',
      labourCentimes: 40_467,
      materialsCentimes: 3_000,
      subcontractingCentimes: 500_000,
      supplierBillsCentimes: 100_000,
      totalCentimes: 643_467,
      marginBase: 'work_done',
      marginBaseHtCentimes: 12_600_000,
      marginTodayCentimes: 11_956_533,
      marginTodayBp: 9489,
      contractHtCentimes: 30_000_000,
      plannedCostCentimes: 25_000_000,
      expectedMarginCentimes: 5_000_000,
      expectedMarginBp: 1667,
    },
    events: [
      { kind: 'works_end', on: '2026-04-14', late: true, refId: null, decompteNumber: null, amountCentimes: null },
      { kind: 'payment_due', on: '2026-05-14', late: true, refId: decompteId(1), decompteNumber: 1, amountCentimes: 8_640_000 },
      { kind: 'caution_release', on: '2027-06-30', late: false, refId: DOSSIER_GUARANTEE, decompteNumber: null, amountCentimes: 870_000 },
    ],
    ...over,
  };
}

