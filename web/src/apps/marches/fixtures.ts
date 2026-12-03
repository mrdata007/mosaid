// Invented Marchés "server" for tests and Playwright (no company data): four tenders (repéré, étude, préparation
// ready but for the checks, déposé), their lots, papers, price lines (the 14,17 case of Verdict MP1 F1: 7 x 10,12 DH at
// 20 % -> TVA on the total, not per line), the provisoire cautions. Every answer goes through the op's output schema
// (fixture() / the transport), so it cannot drift from the contract. What it derives (papers ring, totals per lot and
// rate, the gate, J-n) stands in for the database in tests only: the screens never compute them. tenders.create
// replays a clientEventId as 0068 does. Rights follow the caller's codes. `approveBid` / `approveCaution` play the
// Checker in the Marchés specs (the Vérification spec decides through checks.decide). W10b: caution writes and
// check requests, the calendar, qualifications, paper templates, the vault. "Now" is a Casablanca wall-clock text (no time zone maths here either).
import {
  companyBidPriceHelpStatus,
  companyQualificationsDelete,
  companyQualificationsList,
  companyQualificationsRequestCheck,
  companyQualificationsSave,
  companySetBidPriceHelp,
  customersCreate,
  customersList,
  driveDocumentsCreate,
  guaranteesGet,
  guaranteesList,
  guaranteesMarkCalled,
  guaranteesMarkReleased,
  guaranteesRequestCheck,
  guaranteesRequestRelease,
  guaranteesSave,
  tenderHistoryAddPublic,
  tendersBidPriceHelp,
  tendersCalendar,
  tenderTemplatesList,
  tenderTemplatesSave,
  vaultExpiring,
  productsList,
  publicBuyersList,
  tenderLinesDelete,
  tenderLinesImport,
  tenderLinesList,
  tenderLinesPriceFromEstimate,
  tenderLinesSave,
  tenderLotsDelete,
  tenderLotsSave,
  tenderRequirementsApplyTemplate,
  tenderRequirementsAttach,
  tenderRequirementsDelete,
  tenderRequirementsList,
  tenderRequirementsSave,
  tendersAggregate,
  tendersCancel,
  tendersCreate,
  tendersDecideGo,
  tendersGet,
  tendersList,
  tendersMarkLost,
  tendersMarkSubmitted,
  tendersMarkWon,
  tendersRequestCheck,
  tendersSetBuyer,
  tendersSetStage,
  tendersUpdate,
  vatRates,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { DEMO_MEMBERS } from '../chatter-fixtures';
import { DEMO_USER_ID } from '../fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const tenderId = (n: number) => id('8680', n);
export const lotId = (n: number) => id('8681', n);
export const reqId = (n: number) => id('8682', n);
export const lineIdOf = (n: number) => id('8683', n);
export const guaranteeId = (n: number) => id('8684', n);
export const qualificationId = (n: number) => id('868a', n);
const buyerId = (n: number) => id('8685', n);
const folderId = (n: number) => id('8686', n);
const docId = (n: number) => id('8687', n);
const productId = (n: number) => id('8688', n);

/** Template roles of db/src/permissions.ts, Marchés codes only (admin: no costs.view; ventes: prepares, no go / filing). */
export const OWNER_CODES = ['tenders.view', 'tenders.manage', 'tenders.submit', 'costs.view', 'partners.view', 'partners.edit', 'sales.view', 'drive.view', 'drive.upload', 'chatter.post', 'text.check'];
export const ROLE_CODES = {
  owner: OWNER_CODES,
  admin: OWNER_CODES.filter((c) => c !== 'costs.view'),
  ventes: ['tenders.view', 'tenders.manage', 'sales.view', 'partners.view', 'partners.edit', 'drive.view', 'drive.upload', 'chatter.post'],
  checker: ['tenders.view', 'text.check', 'sales.view', 'partners.view', 'chatter.post', 'drive.view'],
  achats: ['purchases.view', 'partners.view', 'drive.view', 'chatter.post'],
} as const;

export type TenderRec = NonNullable<OpOutput<typeof tendersGet>>;
type Row = OpOutput<typeof tendersList>['rows'][number];
type Lot = TenderRec['lots'][number];
type Req = Omit<OpOutput<typeof tenderRequirementsList>['rows'][number], 'state' | 'lotNo' | 'documentName' | 'documentExpiresOn'> & { tenderId: string; state: 'pret' | 'expire' | 'manquant' };
type Line = Omit<OpOutput<typeof tenderLinesList>['lines'][number], 'lotNo' | 'htCentimes' | 'vatCentimes' | 'ttcCentimes'> & { tenderId: string };
/** As 0660: a typed unit cost makes the line's cost (quantity x unit cost, half away); else the stored line total. */
const lineCost = (l: Line): number | null =>
  l.estimatedUnitCostCentimes !== null ? (l.quantity === null ? null : roundHalfAway(Number(l.quantity) * l.estimatedUnitCostCentimes)) : l.estimatedCostCentimes;
const lineUnitCost = (l: Line): number | null => {
  if (l.estimatedUnitCostCentimes !== null) return l.estimatedUnitCostCentimes;
  const total = l.estimatedCostCentimes;
  return total !== null && l.quantity !== null && Number(l.quantity) > 0 ? roundHalfAway(total / Number(l.quantity)) : null;
};
type Totals = OpOutput<typeof tenderLinesList>['totals'][number];
// contractTenderId: a contract's guarantee carries contract_id only (tender_id NULL, as 0130); its tender is the contract's
type G = Omit<NonNullable<OpOutput<typeof guaranteesGet>>, 'tenderReference' | 'buyerName' | 'lotNo' | 'ruleCentimes' | 'canManage' | 'checkState' | 'checkRedo'> & { checkRev: number | null; checkWaiting: boolean; contractTenderId?: string | null };

export interface MarchesOptions {
  codes?: readonly string[];
  /** Casablanca wall clock of "now" (default 2026-11-18T09:00). */
  now?: string;
  empty?: boolean;
}

type T = Omit<TenderRec, 'buyerCustomerName' | 'lots' | 'papersReady' | 'papersTotal' | 'papersRing' | 'papersExpired' | 'papersMissing' | 'bidTtcCentimes' | 'bidHtCentimes' | 'bidVatCentimes' | 'unpricedLines' | 'guaranteeCount' | 'daysLeft' | 'deadlineChip' | 'checkState' | 'canManage' | 'canSubmit' | 'canSeeCosts' | 'responsibleName' | 'checkRedo' | 'submittedAtLocal'> & {
  checkRev: number | null;
  checkWaiting: boolean;
};

/** Day difference of two 'YYYY-MM-DD' texts (fixture only: the database computes J-n). */
function dayDiff(a: string, b: string): number {
  const d = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((d(a) - d(b)) / 86_400_000);
}
const roundHalfAway = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

export function marchesServer(opts: MarchesOptions = {}) {
  const codes = new Set(opts.codes ?? OWNER_CODES);
  const has = (c: string) => codes.has(c);
  let nowLocal = opts.now ?? '2026-11-18T09:00';
  const iso = (local: string) => `${local}:00.000Z`;
  let clock = Date.UTC(2026, 10, 18, 9, 0);
  const stamp = () => new Date((clock += 60_000)).toISOString();
  const events = new Map<string, { content: string; answer: unknown }>();
  let n = 100;

  const tender = (k: number, reference: string, object: string, stage: T['stage'], extra: Partial<T> = {}): T => ({
    id: tenderId(k),
    reference,
    object,
    buyerName: 'Commune Démo',
    buyerCustomerId: buyerId(1),
    nature: 'travaux',
    procedure: 'aoo',
    stage,
    estimateCentimes: 120_000_000,
    cautionCentimes: null,
    submissionDeadline: null,
    submissionDeadlineLocal: null,
    openingLocal: null,
    place: 'Casablanca',
    qualificationText: 'Secteur A, classe 4',
    goDecision: null,
    responsibleUserId: DEMO_USER_ID,
    portalUrl: 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=900001',
    createdAt: '2026-11-01T09:00:00.000Z',
    portalRef: null,
    portalOrg: null,
    openingAt: null,
    siteVisitAt: null,
    siteVisitLocal: null,
    questionsDeadline: null,
    questionsDeadlineLocal: null,
    offerValidityDays: 90,
    projectId: null,
    pricesIncludeVat: false,
    bidRev: 1,
    goDecidedBy: null,
    goDecidedAt: null,
    goNote: null,
    submittedAt: null,
    submittedBy: null,
    submittedRev: null,
    submittedLateEntry: false,
    submittedNote: null,
    portalReceiptDocumentId: null,
    winnerName: null,
    winningAmountCentimes: null,
    ourRank: null,
    lostReason: null,
    resultAt: null,
    cancelReason: null,
    driveFolderId: folderId(k),
    documentCount: 0,
    contractId: null,
    openingPlace: null,
    agrements: null,
    variant: null,
    publishedLocal: null,
    noticeType: null,
    activityDomains: null,
    plansPriceCentimes: null,
    checkRev: null,
    checkWaiting: false,
    ...extra,
  });
  const deadline = (local: string) => ({ submissionDeadline: iso(local), submissionDeadlineLocal: local });

  const tenders: T[] = opts.empty
    ? []
    : [
        tender(1, 'AO 21/2026', 'Réfection de la voirie du quartier Démo', 'repere', { ...deadline('2026-12-16T10:00'), estimateCentimes: 245_000_000, cautionCentimes: 3_000_000, openingLocal: '2026-12-16T10:30' }),
        tender(2, 'AO 18/2026', 'Construction d’un bloc sanitaire', 'etude', { ...deadline('2026-11-25T11:00'), estimateCentimes: 48_000_000, buyerName: 'Office Démo', siteVisitAt: '2026-11-21T09:00:00.000Z', siteVisitLocal: '2026-11-21T10:00' }),
        // ready but for the checks: go said, papers ready, one lot with the 14,17 lines, its caution active
        tender(3, 'AO 14/2026', 'Aménagement d’une salle de formation', 'preparation', {
          ...deadline('2026-11-20T10:00'),
          estimateCentimes: 9_000_000,
          goDecision: 'go',
          goDecidedBy: DEMO_USER_ID,
          goDecidedAt: '2026-11-10T09:00:00.000Z',
          buyerName: 'Office Démo de Formation',
          documentCount: 3,
        }),
        tender(4, 'AO 09/2026', 'Fourniture de mobilier scolaire', 'depose', { ...deadline('2026-11-10T10:00'), nature: 'fournitures', cautionCentimes: 600_000, goDecision: 'go', submittedAt: '2026-11-09T15:00:00.000Z', submittedBy: DEMO_USER_ID, submittedRev: 1, estimateCentimes: 30_000_000 }),
      ];
  const lots: (Lot & { tenderId: string })[] = opts.empty ? [] : [{ id: lotId(1), tenderId: tenderId(3), lotNo: 1, object: 'Lot unique — aménagement', estimateCentimes: 9_000_000, cautionCentimes: 90_000, weBid: true, result: null, qualificationText: 'Secteur A, qualification A2, classe 4', agrements: null }];
  /** The company's customers (customers.list / create); publicBuyer = marked by public_buyers.set or tenders.set_buyer. */
  const customers: { id: string; name: string; active: boolean; publicBuyer: boolean }[] = [
    { id: buyerId(1), name: 'Commune Démo', active: true, publicBuyer: true },
    { id: buyerId(2), name: 'Office Démo', active: true, publicBuyer: true },
    { id: buyerId(3), name: 'Société Privée Démo', active: true, publicBuyer: false },
  ];
  const reqs: Req[] = [];
  const addReq = (tid: string, label: string, state: Req['state'], extra: Partial<Req> = {}) =>
    reqs.push({ id: reqId(n++), tenderId: tid, lotId: null, envelope: 'administratif', label, askedFrom: 'tous', docType: null, markedReady: state === 'pret', notApplicable: false, position: reqs.length + 1, documentId: null, state, ...extra });
  const TEMPLATE: [Req['envelope'], string, string | null][] = [
    ['administratif', 'Déclaration sur l’honneur', null],
    ['administratif', 'Pièces justifiant les pouvoirs du signataire', 'pouvoirs'],
    ['administratif', 'Certificat de qualification et de classification', 'certificat_qualification'],
    ['technique', 'Attestations de références', 'references'],
    ['offre_financiere', 'Acte d’engagement', null],
  ];
  /** 0216: the fournitures / services dossier administratif (applied by apply_template; the Configuration list keeps the travaux rows). */
  const SUPPLY_TEMPLATE: [Req['envelope'], string, string | null][] = [
    ['administratif', 'Déclaration sur l’honneur', null],
    ['administratif', 'Pièces justifiant les pouvoirs du signataire', 'pouvoirs'],
    ['administratif', 'Attestation fiscale', 'attestation_fiscale'],
    ['administratif', 'Attestation CNSS', 'attestation_cnss'],
    ['administratif', 'Registre de commerce', 'registre_commerce'],
    ['offre_financiere', 'Acte d’engagement', null],
  ];
  const applyTemplate = (tid: string) => {
    let added = 0;
    const nature = tenders.find((t) => t.id === tid)?.nature ?? 'travaux';
    for (const [envelope, label, docType] of nature === 'travaux' ? TEMPLATE : SUPPLY_TEMPLATE) {
      if (reqs.some((r) => r.tenderId === tid && r.label === label)) continue;
      addReq(tid, label, 'manquant', { envelope, docType, markedReady: false });
      added++;
    }
    return added;
  };
  if (!opts.empty) {
    applyTemplate(tenderId(1));
    applyTemplate(tenderId(2));
    for (const [envelope, label, docType] of TEMPLATE) addReq(tenderId(3), label, 'pret', { envelope, docType, markedReady: docType === null, documentId: docType ? docId(1) : null });
    addReq(tenderId(4), 'Acte d’engagement', 'pret');
  }
  // the paper of a doc type that expires before the submission day (orange)
  const expiringDoc = { id: docId(9), name: 'Attestation fiscale 2026.pdf', expiresOn: '2026-12-01' };

  const lines: Line[] = [];
  const addLine = (tid: string, lid: string | null, extra: Partial<Line>) =>
    lines.push({ id: lineIdOf(n++), tenderId: tid, lotId: lid, position: lines.filter((l) => l.tenderId === tid).length + 1, kind: 'prix', priceNo: null, designation: '', unit: null, quantity: null, unitPriceCentimes: null, vatRateBp: 2000, itemId: null, productId: null, estimatedCostCentimes: null, estimatedUnitCostCentimes: null, ...extra });
  if (!opts.empty) {
    addLine(tenderId(3), lotId(1), { kind: 'section', designation: 'Série 100 — Menuiserie', vatRateBp: null });
    for (let i = 1; i <= 7; i++) addLine(tenderId(3), lotId(1), { priceNo: `10${i}`, designation: `Prise électrique type ${i}`, unit: 'U', quantity: '1.000', unitPriceCentimes: 1012, estimatedUnitCostCentimes: 700, productId: i === 1 ? productId(1) : null });
    addLine(tenderId(4), null, { priceNo: '1', designation: 'Table d’élève', unit: 'U', quantity: '40.000', unitPriceCentimes: 75_000 });
  }

  const gs: G[] = [];
  const addG = (tid: string, lid: string | null, amount: number, status: G['status'], extra: Partial<G> = {}) =>
    gs.push({ id: guaranteeId(n++), tenderId: tid, lotId: lid, kind: 'provisoire', form: 'caution_bancaire', bank: null, reference: null, amountCentimes: amount, amountReason: null, issuedOn: null, expectedReleaseOn: null, releaseAskedOn: null, releasedOn: null, calledOn: null, status, createdAt: stamp(), documentId: null, callNote: null, rev: 1, checkRev: null, checkWaiting: false, contractId: null, contractNumber: null, ...extra });
  if (!opts.empty) {
    addG(tenderId(1), null, 3_000_000, 'a_constituer');
    addG(tenderId(3), lotId(1), 90_000, 'active', { bank: 'Banque Démo', reference: 'CP-2026-0042', issuedOn: '2026-11-12' });
    addG(tenderId(4), null, 600_000, 'active', { bank: 'Banque Démo', reference: 'CP-2026-0031', issuedOn: '2026-11-05' });
  }

  // ---- derived (stands in for the database) ------------------------------------------------------------
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const find = (tid: string) => tenders.find((t) => t.id === tid);
  const open = (t: T) => t.stage === 'repere' || t.stage === 'etude' || t.stage === 'preparation';
  const lotsOf = (tid: string) => lots.filter((l) => l.tenderId === tid).sort((a, b) => a.lotNo - b.lotNo);
  const lotNo = (lid: string | null) => (lid ? (lots.find((l) => l.id === lid)?.lotNo ?? null) : null);
  const chip = (t: T): { daysLeft: number | null; deadlineChip: Row['deadlineChip'] } => {
    if (!t.submissionDeadlineLocal) return { daysLeft: null, deadlineChip: null };
    const d = dayDiff(t.submissionDeadlineLocal.slice(0, 10), nowLocal.slice(0, 10));
    if (t.submissionDeadlineLocal <= nowLocal || !open(t)) return { daysLeft: d, deadlineChip: 'grey' };
    return { daysLeft: d, deadlineChip: d > 14 ? 'green' : d >= 8 ? 'neutral' : d >= 3 ? 'orange' : 'red' };
  };
  // G9: tenders.calendar's daysLeft / chip (app.deadline_chip on the event; a date-only one counts until its day ends)
  const calendarChip = (day: string, local: string | null): { daysLeft: number; chip: NonNullable<Row['deadlineChip']> } => {
    const d = dayDiff(day, nowLocal.slice(0, 10));
    if ((local ?? `${day}T23:59`) <= nowLocal) return { daysLeft: d, chip: 'grey' };
    return { daysLeft: d, chip: d > 14 ? 'green' : d >= 8 ? 'neutral' : d >= 3 ? 'orange' : 'red' };
  };
  const reqState = (r: Req): 'pret' | 'expire' | 'manquant' | 'sans_objet' => (r.notApplicable ? 'sans_objet' : r.documentId === expiringDoc.id ? 'expire' : r.markedReady || r.documentId ? 'pret' : r.state);
  const bidLotIds = (tid: string) => new Set(lotsOf(tid).filter((l) => l.weBid).map((l) => l.id));
  const gatePapers = (tid: string) => {
    const bid = bidLotIds(tid);
    const rows = reqs.filter((r) => r.tenderId === tid && r.askedFrom === 'tous' && (r.lotId === null || bid.has(r.lotId)) && !r.notApplicable);
    const st = rows.map(reqState);
    return { total: rows.length, ready: st.filter((s) => s === 'pret').length, expired: st.filter((s) => s === 'expire').length, missing: st.filter((s) => s === 'manquant').length };
  };
  const ring = (p: ReturnType<typeof gatePapers>) => (p.total === 0 ? null : p.missing > 0 ? 'red' : p.expired > 0 ? 'orange' : 'green');
  const lineHt = (l: Line) => (l.kind === 'prix' && l.quantity !== null && l.unitPriceCentimes !== null ? roundHalfAway(Number(l.quantity) * l.unitPriceCentimes) : null);
  const totals = (tid: string): Totals[] => {
    const bid = bidLotIds(tid);
    const groups: (string | null)[] = [...lotsOf(tid).map((l) => l.id), null];
    const out: Totals[] = [];
    const sumRate = new Map<number, { ht: number; vat: number }>();
    let all = { ht: 0, vat: 0, priceLines: 0, unpriced: 0, cost: 0 };
    for (const g of groups) {
      const ls = lines.filter((l) => l.tenderId === tid && l.lotId === g && l.kind === 'prix');
      if (g === null && ls.length === 0) continue;
      const byRate = new Map<number, number>();
      let cost = 0;
      for (const l of ls) {
        const ht = lineHt(l);
        if (ht !== null && l.vatRateBp !== null) byRate.set(l.vatRateBp, (byRate.get(l.vatRateBp) ?? 0) + ht);
        cost += lineCost(l) ?? 0;
      }
      const vatByRate = [...byRate].sort((a, b) => b[0] - a[0]).map(([rateBp, ht]) => ({ rateBp, htCentimes: ht, vatCentimes: roundHalfAway((ht * rateBp) / 10_000) }));
      const ht = vatByRate.reduce((s, r) => s + r.htCentimes, 0);
      const vat = vatByRate.reduce((s, r) => s + r.vatCentimes, 0);
      const unpriced = ls.filter((l) => lineHt(l) === null).length;
      out.push({ lotId: g, isTotal: false, htCentimes: ht, vatCentimes: vat, ttcCentimes: ht + vat, priceLines: ls.length, unpricedLines: unpriced, costCentimes: has('costs.view') ? cost : null, marginBp: has('costs.view') && ht > 0 ? Math.round(((ht - cost) * 10_000) / ht) : null, vatByRate });
      if (g === null || bid.has(g)) {
        all = { ht: all.ht + ht, vat: all.vat + vat, priceLines: all.priceLines + ls.length, unpriced: all.unpriced + unpriced, cost: all.cost + cost };
        for (const r of vatByRate) {
          const s = sumRate.get(r.rateBp) ?? { ht: 0, vat: 0 };
          sumRate.set(r.rateBp, { ht: s.ht + r.htCentimes, vat: s.vat + r.vatCentimes });
        }
      }
    }
    out.push({
      lotId: null,
      isTotal: true,
      htCentimes: all.ht,
      vatCentimes: all.vat,
      ttcCentimes: all.ht + all.vat,
      priceLines: all.priceLines,
      unpricedLines: all.unpriced,
      costCentimes: has('costs.view') ? all.cost : null,
      marginBp: has('costs.view') && all.ht > 0 ? Math.round(((all.ht - all.cost) * 10_000) / all.ht) : null,
      vatByRate: [...sumRate].sort((a, b) => b[0] - a[0]).map(([rateBp, s]) => ({ rateBp, htCentimes: s.ht, vatCentimes: s.vat })),
    });
    return out;
  };
  const checkState = (x: { checkRev: number | null; checkWaiting: boolean }, rev: number) => (x.checkRev === rev ? 'approved' : x.checkWaiting ? 'waiting' : 'none');
  const tenderCheck = (t: T): TenderRec['checkState'] => (t.checkRev === -t.bidRev ? 'rejected' : checkState(t, t.bidRev));
  const gCheck = (g: G) => checkState(g, g.rev);
  /** MP1b (0103 checkRedo): state none and an older revision approved (checkRev keeps the last approved one). */
  const redo = (x: { checkRev: number | null }, state: string) => state === 'none' && x.checkRev !== null && x.checkRev > 0;
  /** The planned activities (tenders.list activityState): one tender has a call to make today. */
  const activities = new Map<string, 'overdue' | 'today' | 'planned'>([[tenderId(2), 'today']]);
  const bump = (t: T) => {
    t.bidRev += 1;
    t.checkWaiting = false;
  };
  const row = (t: T): Row => {
    const p = gatePapers(t.id);
    const tot = totals(t.id).find((x) => x.isTotal)!;
    const { checkRev: _c, checkWaiting: _w, portalRef: _pr, portalOrg: _po, openingAt: _oa, siteVisitAt: _sa, siteVisitLocal: _sl, questionsDeadline: _q, questionsDeadlineLocal: _ql, offerValidityDays: _ov, projectId: _pj, pricesIncludeVat: _pi, bidRev: _br, goDecidedBy: _gb, goDecidedAt: _ga, goNote: _gn, submittedAt: _sat, submittedBy: _sb, submittedRev: _sr, submittedLateEntry: _sle, submittedNote: _sn, portalReceiptDocumentId: _prd, winnerName: _wn, winningAmountCentimes: _wa, ourRank: _or, lostReason: _lr, resultAt: _ra, cancelReason: _cr, driveFolderId: _df, documentCount: _dc, contractId: _ci, openingPlace: _op, agrements: _ag, variant: _va, publishedLocal: _pl, noticeType: _nt, activityDomains: _ad, plansPriceCentimes: _pp, ...base } = t;
    // 0506: no caution of its own -> the sum of the cautions of the lots we bid on ("somme des lots")
    const lotCautions = lotsOf(t.id).filter((l) => l.weBid && l.cautionCentimes !== null);
    const cautionFromLots = t.cautionCentimes === null && lotCautions.length > 0;
    return {
      ...base,
      ...chip(t),
      papersReady: p.ready,
      papersTotal: p.total,
      papersRing: ring(p),
      bidTtcCentimes: tot.ttcCentimes,
      responsibleName: t.responsibleUserId ? (DEMO_MEMBERS.find((m) => m.userId === t.responsibleUserId)?.displayName ?? null) : null,
      // MP1b list fields (0103)
      activityState: activities.get(t.id) ?? 'none',
      submittedLateEntry: t.submittedLateEntry,
      siteVisitLocal: t.siteVisitLocal,
      cautionCentimes: cautionFromLots ? lotCautions.reduce((s, l) => s + (l.cautionCentimes ?? 0), 0) : t.cautionCentimes,
      cautionFromLots,
    };
  };
  const get = (t: T): TenderRec => {
    const p = gatePapers(t.id);
    const tot = totals(t.id).find((x) => x.isTotal)!;
    const { checkRev: _c, checkWaiting: _w, ...rest } = t;
    const { activityState: _as, cautionFromLots: _cl, ...listRow } = row(t);
    return {
      ...rest,
      ...listRow,
      // tenders.get prints the stored value (the header stays empty when the cautions are per lot)
      cautionCentimes: t.cautionCentimes,
      buyerCustomerName: t.buyerCustomerId ? (customers.find((c) => c.id === t.buyerCustomerId)?.name ?? null) : null,
      lots: lotsOf(t.id).map(({ tenderId: _t, ...l }) => l),
      papersExpired: p.expired,
      papersMissing: p.missing,
      bidHtCentimes: tot.htCentimes,
      bidVatCentimes: tot.vatCentimes,
      unpricedLines: tot.unpricedLines,
      guaranteeCount: gs.filter((g) => g.tenderId === t.id).length,
      documentCount: has('drive.view') ? t.documentCount : 0,
      checkState: tenderCheck(t),
      // MP1b: "à refaire" from the last approved revision; the filing time is its own wall-clock text.
      checkRedo: redo(t, tenderCheck(t)),
      submittedAtLocal: t.submittedAt ? t.submittedAt.slice(0, 16) : null,
      canManage: has('tenders.manage'),
      canSubmit: has('tenders.submit'),
      canSeeCosts: has('costs.view'),
    };
  };
  const gRow = (g: G): OpOutput<typeof guaranteesList>['rows'][number] => {
    const own = g.tenderId ? find(g.tenderId) : undefined;
    const t = own ?? (g.contractTenderId ? find(g.contractTenderId) : undefined);
    const lot = g.lotId ? lots.find((l) => l.id === g.lotId) : undefined;
    const { documentId: _d, callNote: _c, rev: _r, checkRev: _cr, checkWaiting: _cw, contractTenderId: _ct, ...base } = g;
    return { ...base, tenderReference: t?.reference ?? null, buyerName: t?.buyerName ?? null, lotNo: lot?.lotNo ?? null, ruleCentimes: lot ? lot.cautionCentimes : (own?.cautionCentimes ?? null) };
  };

  type Qual = OpOutput<typeof companyQualificationsList>[number] & { rev: number; checkRev: number | null; checkWaiting: boolean };
  const quals: Qual[] = opts.empty
    ? []
    : [{ id: qualificationId(1), sectorCode: 'A', sectorLabel: 'Construction', qualificationCode: 'A.4', qualificationLabel: 'Travaux de bâtiment', class: '4', certificateNo: 'QC-2025-1183', issuedOn: '2025-03-01', expiresOn: '2028-02-28', expired: false, driveDocumentId: docId(3), checkState: 'none', rev: 1, checkRev: null, checkWaiting: false }];
  const qRow = (q: Qual): OpOutput<typeof companyQualificationsList>[number] => {
    const { checkRev: _c, checkWaiting: _w, ...base } = q;
    // 0103: the list carries the row's revision (checks.decide expectedRev).
    return { ...base, checkState: checkState(q, q.rev) };
  };
  const templates: OpOutput<typeof tenderTemplatesList> = TEMPLATE.map(([envelope, label, docType], i) => ({ id: id('868b', i + 1), nature: 'travaux' as const, envelope, label, askedFrom: 'tous' as const, docType, position: i + 1, toCheck: true, active: true }));
  const vault: OpOutput<typeof vaultExpiring> = opts.empty
    ? []
    : [
        { documentId: docId(11), name: 'Attestation CNSS octobre.pdf', docType: 'attestation_cnss', folderId: folderId(90), expiresOn: '2026-11-10', daysLeft: -8, expired: true },
        { documentId: expiringDoc.id, name: expiringDoc.name, docType: 'attestation_fiscale', folderId: folderId(90), expiresOn: expiringDoc.expiresOn, daysLeft: 13, expired: false },
        { documentId: docId(12), name: 'Assurance chantier 2026.pdf', docType: 'assurance', folderId: folderId(90), expiresOn: '2027-01-05', daysLeft: 48, expired: false },
      ];
  const blocked = (g: G) => g.status === 'active' || g.status === 'a_liberer' || g.status === 'mainlevee_demandee';

  const calls: { name: string; input: unknown }[] = [];
  const entry = <O extends Parameters<typeof fixture>[0]>(op: O, fn: (input: never) => Answer): FixtureEntry => ({
    op,
    answer: (input) => {
      calls.push({ name: op.name, input });
      return fn(input as never);
    },
  });
  const needs = (...c: string[]) => c.every(has);
  const guard = (code: string, fn: () => Answer) => (needs(code) ? fn() : fail(403, 'forbidden_role'));
  const openTender = (tid: string, fn: (t: T) => Answer) => {
    const t = find(tid);
    if (!t) return fail(404, 'not_found');
    if (!open(t)) return fail(409, 'already_decided');
    return fn(t);
  };

  const entries: FixtureEntry[] = [
    entry(tendersList, (q: OpInput<typeof tendersList>) => {
      let rows = tenders.filter((t) => t.stage !== 'annule' || q.filters?.includes('annule'));
      if (q.groupBy === 'stage' && q.groupKey) rows = rows.filter((t) => t.stage === q.groupKey!.value);
      const stages = (q.filters ?? []).filter((f) => f !== 'mine' && f !== 'due_week' && f !== 'open');
      if (stages.length) rows = rows.filter((t) => stages.includes(t.stage));
      if (q.filters?.includes('open')) rows = rows.filter((t) => open(t) || t.stage === 'depose');
      if (q.filters?.includes('mine')) rows = rows.filter((t) => t.responsibleUserId === DEMO_USER_ID);
      if (q.search) {
        const s = q.search.text.toLocaleLowerCase('fr');
        rows = rows.filter((t) => (q.search!.field === 'reference' ? t.reference : q.search!.field === 'buyer' ? t.buyerName : t.object).toLocaleLowerCase('fr').includes(s));
      }
      rows = [...rows].sort((a, b) => (a.submissionDeadlineLocal ?? '9999').localeCompare(b.submissionDeadlineLocal ?? '9999'));
      const offset = q.offset ?? 0;
      const limit = q.limit ?? 80;
      const groups =
        q.groupBy && !q.groupKey
          ? [...new Set(rows.map((t) => t.stage))].map((s) => ({ key: s, label: s, count: rows.filter((t) => t.stage === s).length, htCentimes: null, ttcCentimes: null }))
          : [];
      return ok({ rows: rows.slice(offset, offset + limit).map(row), total: rows.length, groups, totals: null });
    }),
    entry(tendersAggregate, () =>
      ok({
        byStage: (['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule'] as const).map((stage) => ({ stage, count: tenders.filter((t) => t.stage === stage).length, estimateCentimes: tenders.filter((t) => t.stage === stage).reduce((s, t) => s + (t.estimateCentimes ?? 0), 0) })),
        blockedCentimes: gs.filter(blocked).reduce((s, g) => s + g.amountCentimes, 0),
        toSetUpCentimes: gs.filter((g) => g.status === 'a_constituer').reduce((s, g) => s + g.amountCentimes, 0),
        blockedCount: gs.filter(blocked).length,
      }),
    ),
    entry(tendersGet, (q: { tenderId: string }) => {
      const t = find(q.tenderId);
      return ok(t ? get(t) : null);
    }),
    entry(tendersCreate, (q: OpInput<typeof tendersCreate>) =>
      guard('tenders.manage', () => {
        const { clientEventId, ...content } = q;
        const key = JSON.stringify(content);
        const seen = events.get(clientEventId);
        if (seen) return seen.content === key ? ok(seen.answer) : fail(409, 'invalid_event');
        if (q.portalUrl && tenders.some((t) => t.portalUrl === q.portalUrl)) return fail(409, 'duplicate_document');
        if (q.submissionDeadline && q.submissionDeadline <= nowLocal) return fail(400, 'invalid_date');
        if (q.buyerCustomerId && !customers.some((c) => c.id === q.buyerCustomerId)) return fail(404, 'not_found');
        const k = n++;
        const t = tender(k, q.reference, q.object, 'repere', {
          buyerName: q.buyerName,
          buyerCustomerId: q.buyerCustomerId ?? null,
          nature: q.nature,
          procedure: q.procedure ?? null,
          portalUrl: q.portalUrl ?? null,
          estimateCentimes: q.estimateCentimes ?? null,
          cautionCentimes: q.cautionCentimes ?? null,
          openingPlace: q.openingPlace ?? null,
          agrements: q.agrements ?? null,
          variant: q.variant ?? null,
          ...(q.submissionDeadline ? deadline(q.submissionDeadline) : {}),
          createdAt: stamp(),
        });
        tenders.push(t);
        applyTemplate(t.id);
        if (q.cautionCentimes) addG(t.id, null, q.cautionCentimes, 'a_constituer');
        const answer = { id: t.id };
        events.set(clientEventId, { content: key, answer });
        return ok(answer);
      }),
    ),
    entry(tendersUpdate, (q: OpInput<typeof tendersUpdate>) =>
      guard('tenders.manage', () => {
        // 0215: after filing only the opening (date, place), the responsible and the project may move
        const ft = find(q.tenderId);
        const afterFiling = ['openingAt', 'openingPlace', 'responsibleUserId', 'projectId'];
        const filedOk = ft?.stage === 'depose' && Object.keys(q.fields).every((k) => afterFiling.includes(k));
        return (filedOk ? (fn: (t: T) => Answer) => fn(ft!) : (fn: (t: T) => Answer) => openTender(q.tenderId, fn))((t) => {
          const f = q.fields;
          if (f.submissionDeadline && f.submissionDeadline <= nowLocal) return fail(400, 'invalid_date');
          let rev = false;
          for (const [k, v] of Object.entries(f)) {
            if (k === 'submissionDeadline') {
              Object.assign(t, v ? deadline(v as string) : { submissionDeadline: null, submissionDeadlineLocal: null });
              rev = true;
            } else if (k === 'openingAt') Object.assign(t, { openingLocal: v, openingAt: v ? iso(v as string) : null });
            else if (k === 'siteVisitAt') Object.assign(t, { siteVisitLocal: v, siteVisitAt: v ? iso(v as string) : null });
            else if (k === 'questionsDeadline') Object.assign(t, { questionsDeadlineLocal: v, questionsDeadline: v ? iso(v as string) : null });
            else {
              (t as Record<string, unknown>)[k] = v;
              if (['reference', 'buyerName', 'object', 'estimateCentimes', 'cautionCentimes'].includes(k)) rev = true;
            }
          }
          if (rev) bump(t);
          return ok({ ok: true });
        });
      }),
    ),
    entry(tendersSetStage, (q: OpInput<typeof tendersSetStage>) =>
      guard('tenders.manage', () => {
        const t = find(q.tenderId);
        if (!t) return fail(404, 'not_found');
        if (!open(t)) return fail(409, 'invalid_transition');
        t.stage = q.stage;
        return ok({ ok: true });
      }),
    ),
    entry(tendersDecideGo, (q: OpInput<typeof tendersDecideGo>) =>
      guard('tenders.submit', () =>
        openTender(q.tenderId, (t) => {
          Object.assign(t, { goDecision: q.go ? 'go' : 'no_go', goDecidedBy: DEMO_USER_ID, goDecidedAt: stamp(), goNote: q.note ?? null });
          if (q.go) t.stage = 'preparation';
          else {
            t.stage = 'annule';
            t.cancelReason = q.note ?? null;
            for (const g of gs.filter((x) => x.tenderId === t.id && x.status !== 'liberee')) g.status = 'liberee';
          }
          return ok({ ok: true });
        }),
      ),
    ),
    entry(tendersRequestCheck, (q: { tenderId: string }) =>
      guard('tenders.manage', () =>
        openTender(q.tenderId, (t) => {
          if (tenderCheck(t) === 'approved') return fail(409, 'already_decided');
          const tot = totals(t.id).find((x) => x.isTotal)!;
          if (!t.submissionDeadlineLocal || tot.priceLines === 0 || tot.unpricedLines > 0) return fail(409, 'tender_not_ready');
          if (t.submissionDeadlineLocal <= nowLocal) return fail(409, 'deadline_passed');
          t.checkWaiting = true;
          if (t.checkRev === -t.bidRev) t.checkRev = null;
          return ok({ checkId: id('8689', t.bidRev) });
        }),
      ),
    ),
    entry(tendersMarkSubmitted, (q: OpInput<typeof tendersMarkSubmitted>) =>
      guard('tenders.submit', () => {
        // 0114: same event + same content -> the first answer; other content -> invalid_event
        const key = JSON.stringify({ ...q, clientEventId: undefined });
        const seen = events.get(q.clientEventId);
        if (seen) return seen.content === key ? ok(seen.answer) : fail(400, 'invalid_event');
        const t = find(q.tenderId);
        if (!t) return fail(404, 'not_found');
        if (t.stage !== 'preparation' || t.goDecision !== 'go') return fail(409, 'tender_not_ready');
        const p = gatePapers(t.id);
        const tl = totals(t.id);
        const tot = tl.find((x) => x.isTotal)!;
        const bid = lotsOf(t.id).filter((l) => l.weBid);
        const lotsOk = bid.length === 0 || (bid.every((l) => tl.some((x) => x.lotId === l.id && !x.isTotal && x.priceLines > 0)) && !tl.some((x) => !x.isTotal && x.lotId === null && x.priceLines > 0));
        const asked = [...((t.cautionCentimes ?? 0) > 0 ? [null] : []), ...bid.filter((l) => (l.cautionCentimes ?? 0) > 0).map((l) => l.id)];
        const holder = (lid: string | null) => gs.find((g) => g.tenderId === t.id && g.lotId === lid && g.status === 'active');
        if (p.missing + p.expired > 0 || tot.priceLines === 0 || tot.unpricedLines > 0 || !lotsOk || asked.some((l) => !holder(l))) return fail(409, 'tender_not_ready');
        if (tenderCheck(t) !== 'approved') return fail(409, 'check_required');
        if (asked.some((l) => gCheck(holder(l)!) !== 'approved')) return fail(409, 'check_required');
        const late = t.submissionDeadlineLocal !== null && t.submissionDeadlineLocal <= nowLocal;
        const at = q.submittedAtLocal ?? null;
        if (at && at > nowLocal) return fail(400, 'invalid_date');
        if (at && t.submissionDeadlineLocal && at > t.submissionDeadlineLocal) return fail(409, 'deadline_passed');
        const note = q.note?.trim() ?? '';
        if (late && (!at || note.length < 10 || !q.receiptDocumentId)) return fail(409, 'deadline_passed');
        Object.assign(t, { stage: 'depose', submittedAt: iso(at ?? nowLocal), submittedBy: DEMO_USER_ID, submittedRev: t.bidRev, submittedLateEntry: late, submittedNote: note || null, portalReceiptDocumentId: q.receiptDocumentId ?? null });
        events.set(q.clientEventId, { content: key, answer: { ok: true } });
        return ok({ ok: true });
      }),
    ),
    entry(tendersMarkWon, (q: OpInput<typeof tendersMarkWon>) =>
      guard('tenders.manage', () => {
        const t = find(q.tenderId);
        if (!t) return fail(404, 'not_found');
        if (t.stage !== 'depose') return fail(409, 'invalid_transition');
        // 0215: no result before the bids are opened
        if (t.openingLocal && t.openingLocal > nowLocal) return fail(400, 'invalid_date');
        const bid = lotsOf(t.id).filter((l) => l.weBid);
        const won = q.lotIds ?? bid.map((l) => l.id);
        if (won.some((x) => !bid.some((l) => l.id === x))) return fail(404, 'not_found');
        for (const l of bid) l.result = won.includes(l.id) ? 'gagne' : 'perdu';
        const tl = totals(t.id);
        const ours = bid.length === 0 ? tl.find((x) => x.isTotal)!.ttcCentimes : tl.filter((x) => !x.isTotal && x.lotId !== null && won.includes(x.lotId)).reduce((sum, x) => sum + x.ttcCentimes, 0);
        Object.assign(t, { stage: 'gagne', resultAt: stamp(), winningAmountCentimes: q.winningAmountCentimes ?? ours });
        return ok({ ok: true });
      }),
    ),
    entry(tendersMarkLost, (q: OpInput<typeof tendersMarkLost>) =>
      guard('tenders.manage', () => {
        const t = find(q.tenderId);
        if (!t) return fail(404, 'not_found');
        if (t.stage !== 'depose') return fail(409, 'invalid_transition');
        if (t.openingLocal && t.openingLocal > nowLocal) return fail(400, 'invalid_date');
        for (const l of lotsOf(t.id).filter((x) => x.weBid)) l.result = 'perdu';
        Object.assign(t, { stage: 'perdu', resultAt: stamp(), winnerName: q.winnerName ?? null, winningAmountCentimes: q.winningAmountCentimes ?? null, ourRank: q.ourRank ?? null, lostReason: q.reason ?? null });
        for (const g of gs.filter((x) => x.tenderId === t.id && x.status === 'active')) g.status = 'a_liberer';
        return ok({ ok: true });
      }),
    ),
    entry(tendersCancel, (q: OpInput<typeof tendersCancel>) =>
      guard('tenders.manage', () => {
        const t = find(q.tenderId);
        if (!t) return fail(404, 'not_found');
        if (!open(t) && t.stage !== 'depose') return fail(409, 'invalid_transition');
        Object.assign(t, { stage: 'annule', cancelReason: q.reason });
        return ok({ ok: true });
      }),
    ),
    entry(publicBuyersList, () => ok(has('partners.view') ? customers.filter((c) => c.active && c.publicBuyer).map((c) => ({ id: c.id, name: c.name, buyerType: c.id === buyerId(1) ? 'collectivite' : c.id === buyerId(2) ? 'etablissement_public' : null, ice: null })) : [])),
    // 0214: the buyer customer at any stage until a contract exists; the customer becomes a public buyer
    entry(tendersSetBuyer, (q: OpInput<typeof tendersSetBuyer>) =>
      guard('tenders.manage', () => {
        const t = find(q.tenderId);
        if (!t) return fail(404, 'not_found');
        if (t.contractId) return fail(409, 'already_decided');
        const c = q.customerId ? customers.find((x) => x.id === q.customerId && x.active) : undefined;
        if (q.customerId && !c) return fail(404, 'not_found');
        if (c) c.publicBuyer = true;
        t.buyerCustomerId = q.customerId;
        return ok({ ok: true });
      }),
    ),
    entry(customersList, (q: OpInput<typeof customersList>) => {
      if (!has('partners.view')) return fail(403, 'forbidden');
      const text = q.search?.text.toLocaleLowerCase('fr') ?? '';
      const rows = customers
        .filter((c) => c.active && (!text || c.name.toLocaleLowerCase('fr').includes(text)))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
        .map((c) => ({ id: c.id, name: c.name, photoPath: 'placeholder:web', legalName: null, ice: null, taxId: null, tradeRegister: null, tradeRegisterCity: null, professionalTax: null, address: null, city: null, phone: null, isCompany: true, paymentTermsDays: null, active: true, activityState: 'none' as const, salesCount: null, invoiceCount: null }));
      const offset = q.offset ?? 0;
      return ok({ rows: rows.slice(offset, offset + (q.limit ?? 80)), total: rows.length, groups: [], totals: null });
    }),
    entry(customersCreate, (q: OpInput<typeof customersCreate>) =>
      guard('partners.edit', () => {
        const c = { id: buyerId(n++), name: q.name, active: true, publicBuyer: false };
        customers.push(c);
        return ok({ id: c.id });
      }),
    ),
    entry(tenderLotsSave, (q: OpInput<typeof tenderLotsSave>) =>
      guard('tenders.manage', () =>
        openTender(q.tenderId, (t) => {
          const lot = q.lotId ? lots.find((l) => l.id === q.lotId) : undefined;
          const no = q.lotNo ?? lot?.lotNo ?? lotsOf(t.id).length + 1;
          if (lots.some((l) => l.tenderId === t.id && l.lotNo === no && l.id !== lot?.id)) return fail(409, 'code_taken');
          const next = { id: lot?.id ?? lotId(n++), tenderId: t.id, lotNo: no, object: q.object ?? lot?.object ?? '', estimateCentimes: q.estimateCentimes !== undefined ? q.estimateCentimes : (lot?.estimateCentimes ?? null), cautionCentimes: q.cautionCentimes !== undefined ? q.cautionCentimes : (lot?.cautionCentimes ?? null), weBid: q.weBid ?? lot?.weBid ?? true, result: null, qualificationText: lot?.qualificationText ?? null, agrements: lot?.agrements ?? null };
          if (lot) Object.assign(lot, next);
          else lots.push(next);
          bump(t);
          return ok({ id: next.id });
        }),
      ),
    ),
    entry(tenderLotsDelete, (q: { lotId: string }) =>
      guard('tenders.manage', () => {
        const lot = lots.find((l) => l.id === q.lotId);
        if (!lot) return fail(404, 'not_found');
        if (lines.some((l) => l.lotId === lot.id) || reqs.some((r) => r.lotId === lot.id) || gs.some((g) => g.lotId === lot.id && g.status !== 'a_constituer')) return fail(409, 'document_linked');
        lots.splice(lots.indexOf(lot), 1);
        bump(find(lot.tenderId)!);
        return ok({ ok: true });
      }),
    ),
    entry(tenderRequirementsList, (q: { tenderId: string }) => {
      const rows = reqs
        .filter((r) => r.tenderId === q.tenderId)
        .sort((a, b) => a.position - b.position)
        .map(({ tenderId: _t, ...r }) => ({ ...r, state: reqState({ ...r, tenderId: _t }), lotNo: lotNo(r.lotId), documentName: r.documentId === expiringDoc.id ? expiringDoc.name : r.documentId ? 'Pièce.pdf' : null, documentExpiresOn: r.documentId === expiringDoc.id ? expiringDoc.expiresOn : null }));
      const p = gatePapers(q.tenderId);
      return ok({ rows, ready: p.ready, total: p.total, expired: p.expired, missing: p.missing, ring: ring(p) });
    }),
    entry(tenderRequirementsSave, (q: OpInput<typeof tenderRequirementsSave>) =>
      guard('tenders.manage', () =>
        openTender(q.tenderId, (t) => {
          const r = q.requirementId ? reqs.find((x) => x.id === q.requirementId) : undefined;
          const f = q.fields;
          if (!r) {
            addReq(t.id, f.label ?? '', 'manquant', { envelope: f.envelope ?? 'administratif', askedFrom: f.askedFrom ?? 'tous', docType: f.docType ?? null, lotId: f.lotId ?? null, markedReady: f.markedReady ?? false });
            bump(t);
            return ok({ id: reqs.at(-1)!.id });
          }
          if (f.markedReady && r.docType) return fail(400, 'invalid_event');
          Object.assign(r, f);
          if (f.markedReady !== undefined) r.state = f.markedReady ? 'pret' : 'manquant';
          if (['lotId', 'envelope', 'label', 'askedFrom', 'docType'].some((k) => k in f)) bump(t);
          return ok({ id: r.id });
        }),
      ),
    ),
    entry(tenderRequirementsDelete, (q: { requirementId: string }) =>
      guard('tenders.manage', () => {
        const r = reqs.find((x) => x.id === q.requirementId);
        if (!r) return fail(404, 'not_found');
        reqs.splice(reqs.indexOf(r), 1);
        bump(find(r.tenderId)!);
        return ok({ ok: true });
      }),
    ),
    entry(tenderRequirementsAttach, (q: { requirementId: string; documentId: string | null }) =>
      guard('tenders.manage', () => {
        const r = reqs.find((x) => x.id === q.requirementId);
        if (!r) return fail(404, 'not_found');
        r.documentId = q.documentId;
        r.state = q.documentId ? 'pret' : 'manquant';
        return ok({ ok: true });
      }),
    ),
    entry(tenderRequirementsApplyTemplate, (q: { tenderId: string }) => guard('tenders.manage', () => openTender(q.tenderId, (t) => ok({ added: applyTemplate(t.id) })))),
    entry(tenderLinesList, (q: { tenderId: string }) => {
      const ls = lines
        .filter((l) => l.tenderId === q.tenderId)
        .sort((a, b) => (lotNo(a.lotId) ?? 9999) - (lotNo(b.lotId) ?? 9999) || a.position - b.position)
        .map(({ tenderId: _t, ...l }) => {
          const ht = lineHt({ ...l, tenderId: _t });
          const vat = ht !== null && l.vatRateBp !== null ? roundHalfAway((ht * l.vatRateBp) / 10_000) : null;
          return { ...l, lotNo: lotNo(l.lotId), htCentimes: ht, vatCentimes: vat, ttcCentimes: ht !== null && vat !== null ? ht + vat : null, estimatedCostCentimes: has('costs.view') ? lineCost({ ...l, tenderId: _t }) : null, estimatedUnitCostCentimes: has('costs.view') ? lineUnitCost({ ...l, tenderId: _t }) : null };
        });
      return ok({ lines: ls, totals: totals(q.tenderId), canSeeCosts: has('costs.view') });
    }),
    entry(tenderLinesSave, (q: OpInput<typeof tenderLinesSave>) =>
      guard('tenders.manage', () =>
        openTender(q.tenderId, (t) => {
          if ((q.fields.estimatedCostCentimes !== undefined || q.fields.estimatedUnitCostCentimes !== undefined) && !has('costs.view')) return fail(403, 'forbidden_role');
          if (q.fields.estimatedCostCentimes !== undefined && q.fields.estimatedUnitCostCentimes !== undefined) return fail(400, 'invalid_event');
          const f = { ...q.fields, ...(q.fields.quantity !== undefined ? { quantity: q.fields.quantity === null ? null : q.fields.quantity.toFixed(3) } : {}), ...(q.fields.estimatedCostCentimes !== undefined ? { estimatedUnitCostCentimes: null } : {}) };
          const l = q.lineId ? lines.find((x) => x.id === q.lineId) : undefined;
          // as 0660: a line total without a unit cost follows a quantity change in proportion
          if (l && l.estimatedUnitCostCentimes === null && l.estimatedCostCentimes !== null && f.estimatedCostCentimes === undefined && f.estimatedUnitCostCentimes === undefined
              && l.quantity !== null && Number(l.quantity) > 0 && typeof f.quantity === 'string' && f.quantity !== l.quantity)
            f.estimatedCostCentimes = roundHalfAway((l.estimatedCostCentimes * Number(f.quantity)) / Number(l.quantity));
          if (l) Object.assign(l, f);
          else addLine(t.id, f.lotId ?? null, { ...(f as Partial<Line>), kind: f.kind ?? 'prix' });
          if (Object.keys(q.fields).some((k) => k !== 'estimatedCostCentimes' && k !== 'estimatedUnitCostCentimes')) bump(t);
          return ok({ id: l?.id ?? lines.at(-1)!.id });
        }),
      ),
    ),
    entry(tenderLinesDelete, (q: { lineId: string }) =>
      guard('tenders.manage', () => {
        const l = lines.find((x) => x.id === q.lineId);
        if (!l) return fail(404, 'not_found');
        lines.splice(lines.indexOf(l), 1);
        bump(find(l.tenderId)!);
        return ok({ ok: true });
      }),
    ),
    entry(tenderLinesImport, (q: OpInput<typeof tenderLinesImport>) =>
      guard('tenders.manage', () =>
        openTender(q.tenderId, (t) => {
          for (const f of q.lines) addLine(t.id, f.lotId ?? q.lotId ?? null, { ...(f as Partial<Line>), quantity: f.quantity == null ? null : f.quantity.toFixed(3), kind: f.kind ?? 'prix' });
          bump(t);
          return ok({ added: q.lines.length });
        }),
      ),
    ),
    entry(tenderLinesPriceFromEstimate, (q: OpInput<typeof tenderLinesPriceFromEstimate>) => {
      if (!has('costs.view') || !has('tenders.manage')) return fail(403, 'forbidden_role');
      const l = lines.find((x) => x.id === q.lineId);
      if (!l) return fail(404, 'not_found');
      if (!l.productId) return fail(400, 'invalid_event');
      const cost = 800;
      l.estimatedCostCentimes = cost;
      l.estimatedUnitCostCentimes = null;
      l.unitPriceCentimes = roundHalfAway((cost * (10_000 + q.marginBp)) / 10_000);
      bump(find(l.tenderId)!);
      return ok({ unitPriceCentimes: l.unitPriceCentimes });
    }),
    entry(guaranteesList, (q: OpInput<typeof guaranteesList>) => {
      let rows = gs.filter((g) => (!q.tenderId || g.tenderId === q.tenderId) && (!q.contractId || g.contractId === q.contractId));
      // search: tender reference or bank (contains, any case), as the server
      const text = q.search?.text.toLocaleLowerCase('fr') ?? '';
      if (text) rows = rows.filter((g) => (q.search!.field === 'bank' ? (g.bank ?? '') : `${gRow(g).tenderReference ?? ''} ${g.contractNumber ?? ''}`).toLocaleLowerCase('fr').includes(text));
      const f = q.filters ?? [];
      if (f.length) rows = rows.filter((g) => (f.includes('to_set_up') && g.status === 'a_constituer') || (f.includes('active') && g.status === 'active') || (f.includes('to_release') && ['a_liberer', 'mainlevee_demandee'].includes(g.status)) || (f.includes('released') && g.status === 'liberee') || (f.includes('called') && g.status === 'saisie'));
      return ok({ rows: rows.map(gRow), total: rows.length, groups: [], totals: { count: rows.length, htCentimes: null, ttcCentimes: rows.reduce((s, g) => s + g.amountCentimes, 0) } });
    }),
    entry(guaranteesGet, (q: { guaranteeId: string }) => {
      const g = gs.find((x) => x.id === q.guaranteeId);
      if (!g) return ok(null);
      return ok({ ...gRow(g), documentId: g.documentId, callNote: g.callNote, rev: g.rev, checkState: gCheck(g), checkRedo: redo(g, gCheck(g)), canManage: has('tenders.manage') });
    }),
    entry(guaranteesSave, (q: OpInput<typeof guaranteesSave>) =>
      guard('tenders.manage', () => {
        const key = JSON.stringify({ ...q, clientEventId: undefined });
        const seen = events.get(q.clientEventId);
        if (seen) return seen.content === key ? ok(seen.answer) : fail(400, 'invalid_event');
        const g = q.guaranteeId ? gs.find((x) => x.id === q.guaranteeId) : undefined;
        if (!g) return fail(404, 'not_found');
        if (g.status !== 'a_constituer' && g.status !== 'active') return fail(409, 'already_decided');
        const next = { ...g, ...q.fields };
        const rule = gRow(g).ruleCentimes;
        if (rule !== null && next.amountCentimes !== rule && !next.amountReason) return fail(400, 'invalid_amount');
        if (next.issuedOn && next.issuedOn > nowLocal.slice(0, 10)) return fail(400, 'invalid_date');
        if (next.status === 'active' && (!next.issuedOn || (next.form === 'caution_bancaire' && (!next.bank || !next.reference)))) return fail(400, 'invalid_event');
        const content = ['amountCentimes', 'bank', 'reference', 'form', 'status'].some((k) => k in q.fields && (q.fields as Record<string, unknown>)[k] !== (g as Record<string, unknown>)[k]);
        Object.assign(g, q.fields);
        if (content) {
          g.rev += 1;
          g.checkWaiting = false;
        }
        events.set(q.clientEventId, { content: key, answer: { id: g.id } });
        return ok({ id: g.id });
      }),
    ),
    entry(guaranteesRequestCheck, (q: { guaranteeId: string }) =>
      guard('tenders.manage', () => {
        const g = gs.find((x) => x.id === q.guaranteeId);
        if (!g) return fail(404, 'not_found');
        if (g.status === 'a_constituer') return fail(409, 'invalid_transition');
        if (gCheck(g) === 'approved') return fail(409, 'already_decided');
        g.checkWaiting = true;
        return ok({ checkId: id('868c', g.rev) });
      }),
    ),
    ...(
      [
        [guaranteesRequestRelease, ['active', 'a_liberer'], 'mainlevee_demandee'],
        [guaranteesMarkReleased, ['active', 'a_liberer', 'mainlevee_demandee'], 'liberee'],
        [guaranteesMarkCalled, ['active', 'a_liberer', 'mainlevee_demandee'], 'saisie'],
      ] as const
    ).map(([op, from, to]) =>
      entry(op, (q: { guaranteeId: string; on: string | null }) =>
        guard('tenders.manage', () => {
          const g = gs.find((x) => x.id === q.guaranteeId);
          if (!g) return fail(404, 'not_found');
          if (!(from as readonly string[]).includes(g.status)) return fail(409, 'invalid_transition');
          const on = q.on ?? nowLocal.slice(0, 10);
          g.status = to;
          if (to === 'mainlevee_demandee') g.releaseAskedOn = on;
          if (to === 'liberee') g.releasedOn = on;
          if (to === 'saisie') g.calledOn = on;
          return ok({ ok: true });
        }),
      ),
    ),
    entry(tendersCalendar, (q: OpInput<typeof tendersCalendar>) => {
      const out: OpOutput<typeof tendersCalendar> = [];
      const push = (t: T, kind: OpOutput<typeof tendersCalendar>[number]['kind'], local: string | null, day: string | null = local?.slice(0, 10) ?? null, guaranteeId: string | null = null) => {
        if (day && day >= q.from && day <= q.to) out.push({ kind, tenderId: t.id, guaranteeId, reference: t.reference, buyerName: t.buyerName, stage: t.stage, day, at: local ? iso(local) : null, local, ...calendarChip(day, local) });
      };
      for (const t of tenders) {
        // 0216: an open tender's dates, a filed one's opening; dead tenders drop out (their cautions' releases stay)
        if (open(t)) {
          push(t, 'submission_deadline', t.submissionDeadlineLocal);
          push(t, 'opening', t.openingLocal);
          push(t, 'site_visit', t.siteVisitLocal);
          push(t, 'questions_deadline', t.questionsDeadlineLocal);
        } else if (t.stage === 'depose') push(t, 'opening', t.openingLocal);
        for (const g of gs.filter((x) => x.tenderId === t.id && x.expectedReleaseOn && x.status !== 'liberee')) push(t, 'guarantee_release', null, g.expectedReleaseOn, g.id);
      }
      return ok(out.sort((a, b) => a.day.localeCompare(b.day) || (a.local ?? '').localeCompare(b.local ?? '')));
    }),
    entry(companyQualificationsList, () => ok(quals.map(qRow))),
    entry(companyQualificationsSave, (q: OpInput<typeof companyQualificationsSave>) =>
      guard('tenders.manage', () => {
        const row = q.qualificationId ? quals.find((x) => x.id === q.qualificationId) : undefined;
        if (q.qualificationId && !row) return fail(404, 'not_found');
        if (row) {
          Object.assign(row, q.fields);
          row.rev += 1;
          row.checkWaiting = false;
          return ok({ id: row.id });
        }
        const f = q.fields;
        const r: Qual = { id: qualificationId(n++), sectorCode: f.sectorCode ?? '', sectorLabel: f.sectorLabel ?? null, qualificationCode: f.qualificationCode ?? null, qualificationLabel: f.qualificationLabel ?? null, class: f.class ?? null, certificateNo: f.certificateNo ?? null, issuedOn: f.issuedOn ?? null, expiresOn: f.expiresOn ?? null, expired: false, driveDocumentId: f.driveDocumentId ?? null, checkState: 'none', rev: 1, checkRev: null, checkWaiting: false };
        quals.push(r);
        return ok({ id: r.id });
      }),
    ),
    entry(companyQualificationsDelete, (q: { qualificationId: string }) =>
      guard('tenders.manage', () => {
        const i = quals.findIndex((x) => x.id === q.qualificationId);
        if (i < 0) return fail(404, 'not_found');
        quals.splice(i, 1);
        return ok({ ok: true });
      }),
    ),
    entry(companyQualificationsRequestCheck, (q: { qualificationId: string }) =>
      guard('tenders.manage', () => {
        const r = quals.find((x) => x.id === q.qualificationId);
        if (!r) return fail(404, 'not_found');
        r.checkWaiting = true;
        return ok({ checkId: id('868d', r.rev) });
      }),
    ),
    entry(tenderTemplatesList, (q: OpInput<typeof tenderTemplatesList>) => ok(templates.filter((t) => !q.nature || t.nature === q.nature))),
    entry(tenderTemplatesSave, (q: OpInput<typeof tenderTemplatesSave>) =>
      guard('tenders.manage', () => {
        const t = q.templateId ? templates.find((x) => x.id === q.templateId) : undefined;
        const nature = q.fields.nature ?? t?.nature ?? 'travaux';
        if (q.fields.label && templates.some((x) => x.id !== t?.id && x.nature === nature && x.label === q.fields.label)) return fail(409, 'code_taken');
        if (t) {
          Object.assign(t, q.fields, { toCheck: false });
          return ok({ id: t.id });
        }
        const row = { id: id('868b', n++), nature, envelope: q.fields.envelope ?? 'administratif', label: q.fields.label ?? '', askedFrom: q.fields.askedFrom ?? 'tous', docType: q.fields.docType ?? null, position: templates.length + 1, toCheck: false, active: q.fields.active ?? true };
        templates.push(row);
        return ok({ id: row.id });
      }),
    ),
    entry(vaultExpiring, (q: OpInput<typeof vaultExpiring>) => ok(has('drive.view') ? vault.filter((v) => v.daysLeft <= q.withinDays) : [])),
    entry(vatRates, () => ok([{ rateBp: 2000, label: 'TVA 20 %', active: true }, { rateBp: 1000, label: 'TVA 10 %', active: true }, { rateBp: 0, label: 'Exonéré', active: true }])),
    entry(productsList, () => ok([{ id: productId(1), name: 'Prise électrique (atelier)', photoPath: 'placeholder:web', active: true, stockItemId: null, steps: [] }])),
    // the portal receipt (F5): a Drive document in the tender's folder
    entry(driveDocumentsCreate, (q: OpInput<typeof driveDocumentsCreate>) => {
      const key = JSON.stringify({ ...q, clientEventId: undefined });
      const seen = events.get(q.clientEventId);
      if (seen) return seen.content === key ? ok(seen.answer) : fail(409, 'invalid_event');
      const answer = { id: docId(n++) };
      events.set(q.clientEventId, { content: key, answer });
      const t = tenders.find((x) => x.driveFolderId === q.folderId);
      if (t) t.documentCount += 1;
      return ok(answer);
    }),
    // W5-4: bid price help defaults to OFF in existing tests unless overridden
    entry(tendersBidPriceHelp, () =>
      ok({
        enabled: false,
        indicative: true,
        band: null,
        comparables: null,
        ourBidCentimes: null,
        costFloorCentimes: null,
        belowCost: false,
        canSeeCosts: false,
      }),
    ),
    entry(companyBidPriceHelpStatus, () => ok({ on: false, enabled: false, inPlan: true, isOwner: false })),
    entry(companySetBidPriceHelp, (q: OpInput<typeof companySetBidPriceHelp>) => ok({ on: q.on })),
    entry(tenderHistoryAddPublic, () => ok({ id: docId(n++) })),
  ];

  return {
    entries,
    calls,
    tenders,
    guarantees: gs,
    qualifications: quals,
    templates,
    reqs,
    customers,
    lots,
    expiringDoc,
    /** A tender at stage repere made from a notice (notice-fixtures.ts, tenders.create_from_notice); its id. */
    addTender(fields: Partial<T> & { reference: string; object: string }, noticeLots: readonly { lotNo: number; object: string | null; estimateCentimes: number | null; cautionCentimes: number | null; qualificationText: string | null; agrements: string | null }[] = []): string {
      const t = tender(n++, fields.reference, fields.object, 'repere', { ...fields, createdAt: stamp() });
      tenders.push(t);
      // 0213 / 0506: the notice's lots, with their qualification and agréments
      for (const l of noticeLots) lots.push({ id: lotId(n++), tenderId: t.id, lotNo: l.lotNo, object: l.object ?? '', estimateCentimes: l.estimateCentimes, cautionCentimes: l.cautionCentimes, weBid: true, result: null, qualificationText: l.qualificationText, agrements: l.agrements });
      applyTemplate(t.id);
      return t.id;
    },
    /** Moves the Casablanca wall clock (e.g. past a deadline). */
    setNow(local: string) {
      nowLocal = local;
    },
    /** The Checker approves the bid's current revision (W10b check view not built yet). */
    approveBid(tid: string) {
      const t = find(tid)!;
      t.checkRev = t.bidRev;
      t.checkWaiting = false;
    },
    rejectBid(tid: string) {
      const t = find(tid)!;
      t.checkRev = -t.bidRev;
      t.checkWaiting = false;
    },
    /** The Checker approves a caution at its current revision. */
    approveCaution(gid: string) {
      const g = gs.find((x) => x.id === gid)!;
      g.checkRev = g.rev;
      g.checkWaiting = false;
    },
    /** The bank's paper came in (W10b's caution form is not built yet): the provisoire becomes active. */
    activateCaution(gid: string) {
      const g = gs.find((x) => x.id === gid)!;
      Object.assign(g, { status: 'active', bank: 'Banque Démo', reference: 'CP-E2E-0001', issuedOn: nowLocal.slice(0, 10) });
      g.rev += 1;
    },
    /** A caution edited (amount, bank, reference): a new revision, the approval no longer counts. */
    editCaution(gid: string, amountCentimes: number) {
      const g = gs.find((x) => x.id === gid)!;
      g.amountCentimes = amountCentimes;
      g.rev += 1;
    },
    /** Attaches the paper that expires before the submission day (orange). */
    attachExpiring(rid: string) {
      const r = reqs.find((x) => x.id === rid)!;
      r.documentId = expiringDoc.id;
    },
  };
}

export type MarchesServer = ReturnType<typeof marchesServer>;
export const DEMO_ME = DEMO_USER_ID;
export { DEMO_MEMBERS };
