// Invented public notices (plan new-apps §6.10, no real portal data) for tests and Playwright: one clean notice whose
// object holds a literal "<b>" (shown as text), one read in part without a nature, one already followed, one the
// importer could not read, one closed. tender_notices.list stands in for the database's filters / search / sort / group
// / estimate range (tests only: the screen never filters). tenders.create_from_notice replays a clientEventId, refuses
// as 0135 does (notice_unreadable, deadline_passed, invalid_event without a nature) and adds the tender to the Marchés
// fixture server (created = false once followed). Answers go through the op's output schema (callOp).
import { noticeAiGet, noticeAiReport, tenderNoticesGet, tenderNoticesList, tenderNoticesStatus, tendersBidPriceHelp, tendersCreateFromNotice, type OpInput, type OpOutput } from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { tenderId, type MarchesServer } from './fixtures';
import { buyerText } from './logic';

type Notice = OpOutput<typeof tenderNoticesGet>;
type Status = OpOutput<typeof tenderNoticesStatus>;
export const noticeId = (n: number) => `00000000-0000-4000-8690-${String(n).padStart(12, '0')}`;
const PORTAL = 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=';

export interface NoticesOptions {
  codes?: readonly string[];
  empty?: boolean;
  status?: Partial<Status>;
  /** The Marchés fixture server the followed tenders go into. */
  mp?: MarchesServer;
  /**
   * Tender agent V1: what notice_ai.get answers. Absent = the company's switch is off (reading null, nothing drawn);
   * 'read' = a reading with a trade, a lot trade and a requirement; or a given reading.
   */
  ai?: 'read' | NonNullable<OpOutput<typeof noticeAiGet>['reading']>;
}

/** A sample AI reading (invented): a trade of the notice, a trade of lot 2, a requirement in Arabic. */
export const SAMPLE_AI_READING: NonNullable<OpOutput<typeof noticeAiGet>['reading']> = {
  status: 'lu',
  readAtLocal: '2026-11-18T05:10',
  rereadAtLocal: null,
  items: [
    { key: 'trade:voirie:-', kind: 'trade', code: 'voirie', lotNo: null, field: 'object', span: 'Travaux de voirie et de chaussée' },
    { key: 'trade:electricite:2', kind: 'trade', code: 'electricite', lotNo: 2, field: 'object', span: 'électricité et éclairage public' },
    { key: 'req:visite_obligatoire:-', kind: 'req', code: 'visite_obligatoire', lotNo: null, field: 'agrements', span: 'زيارة إجبارية للموقع' },
  ],
  myReports: [],
};

function notice(k: number, o: Partial<Notice>): Notice {
  return {
    id: noticeId(k),
    procedure: 'aoo',
    nature: 'travaux',
    reference: null,
    object: null,
    buyerName: null,
    place: null,
    estimateCentimes: null,
    cautionCentimes: null,
    qualificationText: null,
    submissionDeadline: null,
    submissionDeadlineLocal: null,
    daysLeft: null,
    deadlineChip: null,
    siteVisitLocal: null,
    openingLocal: null,
    portalUrl: `${PORTAL}${910000 + k}`,
    readAt: '2026-11-18T02:14:00.000Z',
    readAtLocal: '2026-11-18T03:14',
    rereadAtLocal: null,
    parseStatus: 'ok',
    missingFields: [],
    followedTenderId: null,
    publishedLocal: null,
    noticeType: null,
    activityDomains: null,
    agrements: null,
    meeting: null,
    variant: null,
    plansPriceCentimes: null,
    withdrawalAddress: null,
    submissionAddress: null,
    openingPlace: null,
    estimateFromLots: false,
    cautionFromLots: false,
    lots: [],
    ...o,
    // 0506: the readable buyer, as the database derives it (the part after the portal's code block)
    buyerDisplayName: o.buyerDisplayName !== undefined ? o.buyerDisplayName : buyerText({ buyerName: o.buyerName ?? null }),
  };
}
/** A list row: the notice without the sheet-only details (0212, 0213). */
const DETAIL_KEYS = [
  'publishedLocal',
  'noticeType',
  'activityDomains',
  'agrements',
  'meeting',
  'variant',
  'plansPriceCentimes',
  'withdrawalAddress',
  'submissionAddress',
  'openingPlace',
  'estimateFromLots',
  'cautionFromLots',
  'lots',
] as const;
export function rowOf(n: Notice) {
  const r: Record<string, unknown> = { ...n };
  for (const k of DETAIL_KEYS) delete r[k];
  return r;
}
const due = (local: string, daysLeft: number, deadlineChip: Notice['deadlineChip']) => ({ submissionDeadline: `${local}:00.000Z`, submissionDeadlineLocal: local, daysLeft, deadlineChip });

export function noticesServer(opts: NoticesOptions = {}) {
  const codes = new Set(opts.codes ?? ['tenders.view', 'tenders.manage']);
  const status: Status = { lastGoodRunLocal: '2026-11-18T04:30', lastRunLocal: '2026-11-18T04:30', stopped: false, stoppedReason: null, halted: false, ...opts.status };
  const notices: Notice[] = opts.empty
    ? []
    : [
        notice(1, {
          reference: 'AO 31/2026',
          object: 'Aménagement de la place <b>centrale</b>',
          buyerName: 'Commune Démo',
          place: 'Casablanca',
          estimateCentimes: 140_400_000,
          cautionCentimes: 1_500_000,
          qualificationText: 'Secteur A, classe 3',
          openingLocal: '2026-11-30T10:30',
          siteVisitLocal: '2026-11-24T09:00',
          publishedLocal: '2026-11-04T09:15',
          noticeType: 'Annonce de consultation',
          activityDomains: 'Travaux / Voirie / Chaussées ; Travaux / Espaces verts',
          agrements: null,
          meeting: null,
          variant: false,
          plansPriceCentimes: 25_000,
          withdrawalAddress: 'Service des marchés, Commune Démo',
          submissionAddress: 'Dépôt électronique sur le portail des marchés publics',
          openingPlace: 'Salle des réunions, Commune Démo',
          ...due('2026-11-30T10:00', 12, 'neutral'),
        }),
        notice(2, {
          nature: null,
          reference: 'AO 07/2026/CT',
          object: 'Entretien des espaces verts',
          buyerName: 'Conseil Démo',
          place: 'Rabat',
          parseStatus: 'partiel',
          missingFields: ['nature', 'estimate', 'caution', 'qualification', 'site_visit', 'opening'],
          ...due('2026-11-23T11:00', 5, 'orange'),
        }),
        notice(3, {
          procedure: 'consultation',
          nature: 'fournitures',
          reference: 'AO 18/2026',
          object: 'Construction d’un bloc sanitaire',
          buyerName: 'Office Démo',
          place: 'Fès',
          estimateCentimes: 48_000_000,
          cautionCentimes: 500_000,
          qualificationText: 'Secteur B, classe 5',
          followedTenderId: tenderId(2),
          estimateFromLots: true,
          cautionFromLots: true,
          lots: [
            { lotNo: 1, object: 'Bloc sanitaire A', nature: 'fournitures', estimateCentimes: 30_000_000, cautionCentimes: 300_000, qualificationText: 'Secteur B, classe 5', agrements: null },
            { lotNo: 2, object: 'Bloc sanitaire B', nature: 'fournitures', estimateCentimes: 18_000_000, cautionCentimes: 200_000, qualificationText: null, agrements: 'D14 ; D15' },
          ],
          ...due('2026-12-16T10:00', 28, 'green'),
        }),
        notice(4, { parseStatus: 'illisible', missingFields: ['reference', 'object', 'buyer', 'estimate', 'caution', 'qualification', 'place', 'site_visit', 'opening'], ...due('2026-12-01T10:00', 13, 'neutral') }),
        notice(5, { reference: 'AO 02/2026', object: 'Réfection de toiture', buyerName: 'Commune Démo', estimateCentimes: 20_000_000, cautionCentimes: 200_000, qualificationText: 'Secteur A', ...due('2026-11-10T10:00', -8, 'grey') }),
      ];
  const events = new Map<string, { content: string; answer: Answer }>();
  const calls: { name: string; input: unknown }[] = [];
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (s: number, code: string): Answer => ({ status: s, body: { code } });
  const entry = (op: FixtureEntry['op'], fn: (input: never) => Answer): FixtureEntry => ({
    op,
    answer: (input) => {
      calls.push({ name: op.name, input });
      return fn(input as never);
    },
  });
  const viewer = (fn: () => Answer) => (codes.has('tenders.view') ? fn() : fail(403, 'forbidden_role'));

  const PROCS = ['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre'];
  const NATS = ['travaux', 'fournitures', 'services'];
  const groupValue = (n: Notice, by: string): string | null => (by === 'procedure' ? n.procedure : by === 'nature' ? n.nature : by === 'buyer' ? n.buyerName : n.place);
  function select(q: OpInput<typeof tenderNoticesList>): Notice[] {
    const f: string[] = q.filters ?? [];
    const procs = f.filter((x) => PROCS.includes(x));
    const nats = f.filter((x) => NATS.includes(x));
    let rows = notices.filter((n) => {
      if (n.deadlineChip === 'grey' && !f.includes('show_closed')) return false;
      if (procs.length && !procs.includes(n.procedure ?? '')) return false;
      if (nats.length && !nats.includes(n.nature ?? '')) return false;
      if (f.includes('due_week') && !(n.daysLeft !== null && n.daysLeft >= 0 && n.daysLeft <= 7)) return false;
      if (f.includes('due_month') && !(n.daysLeft !== null && n.daysLeft >= 0 && n.daysLeft <= 30)) return false;
      if (f.includes('with_caution') && !n.cautionCentimes) return false;
      if (f.includes('followed') && !n.followedTenderId) return false;
      if (f.includes('not_followed') && n.followedTenderId) return false;
      if (q.estimateMinCentimes != null && !(n.estimateCentimes !== null && n.estimateCentimes >= q.estimateMinCentimes)) return false;
      if (q.estimateMaxCentimes != null && !(n.estimateCentimes !== null && n.estimateCentimes <= q.estimateMaxCentimes)) return false;
      if (q.cautionMaxCentimes != null && !(n.cautionCentimes !== null && n.cautionCentimes <= q.cautionMaxCentimes)) return false;
      if (q.search) {
        const field = { words: n.object, reference: n.reference, buyer: n.buyerName, place: n.place, qualification: n.qualificationText }[q.search.field] ?? '';
        if (!(field ?? '').toLowerCase().includes(q.search.text.toLowerCase())) return false;
      }
      return true;
    });
    const sortKey = (n: Notice): number | string | null => ({ deadline: n.submissionDeadlineLocal, read: n.readAtLocal, estimate: n.estimateCentimes, caution: n.cautionCentimes })[q.sort?.field ?? 'deadline'] ?? null;
    const dir = q.sort?.dir === 'desc' ? -1 : 1;
    rows = [...rows].sort((a, b) => {
      const x = sortKey(a);
      const y = sortKey(b);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return dir * (x < y ? -1 : x > y ? 1 : 0);
    });
    return rows;
  }

  let aiReading = opts.ai === undefined ? null : opts.ai === 'read' ? structuredClone(SAMPLE_AI_READING) : structuredClone(opts.ai);
  const entries: FixtureEntry[] = [
    entry(tendersBidPriceHelp, () =>
      viewer(() =>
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
    ),
    entry(noticeAiGet, () => viewer(() => ok({ reading: aiReading }))),
    entry(noticeAiReport, (q: OpInput<typeof noticeAiReport>) =>
      viewer(() => {
        if (aiReading === null) return fail(404, 'not_found');
        if (!aiReading.items.some((i) => i.key === q.itemKey)) return fail(400, 'invalid_event');
        aiReading = { ...aiReading, myReports: [...aiReading.myReports.filter((r) => r.key !== q.itemKey), { key: q.itemKey, reason: q.reason }] };
        return ok({ ok: true });
      }),
    ),
    entry(tenderNoticesStatus, () => viewer(() => ok(status))),
    entry(tenderNoticesGet, (q: OpInput<typeof tenderNoticesGet>) =>
      viewer(() => {
        const n = notices.find((x) => x.id === q.noticeId);
        return n ? ok(n) : fail(404, 'not_found');
      }),
    ),
    entry(tenderNoticesList, (q: OpInput<typeof tenderNoticesList>) =>
      viewer(() => {
        const all = select(q);
        const by = q.groupBy ?? null;
        const groups: { key: string | null; label: string | null; count: number; htCentimes: null; ttcCentimes: null }[] = [];
        if (by) for (const n of all) {
          const k = groupValue(n, by);
          const g = groups.find((x) => x.key === k);
          if (g) g.count += 1;
          else groups.push({ key: k, label: by === 'buyer' || by === 'place' ? k : null, count: 1, htCentimes: null, ttcCentimes: null });
        }
        const inGroup = q.groupKey ? all.filter((n) => groupValue(n, by ?? '') === q.groupKey!.value) : all;
        const offset = q.offset ?? 0;
        return ok({ rows: inGroup.slice(offset, offset + (q.limit ?? 80)).map(rowOf), total: inGroup.length, groups, totals: null });
      }),
    ),
    entry(tendersCreateFromNotice, (q: OpInput<typeof tendersCreateFromNotice>) => {
      if (!codes.has('tenders.manage')) return fail(403, 'forbidden_role');
      const content = JSON.stringify({ noticeId: q.noticeId, nature: q.nature ?? null });
      const seen = events.get(q.clientEventId);
      if (seen) return seen.content === content ? seen.answer : fail(409, 'invalid_event');
      const n = notices.find((x) => x.id === q.noticeId);
      if (!n) return fail(404, 'not_found');
      let answer: Answer;
      if (n.followedTenderId) answer = ok({ id: n.followedTenderId, created: false });
      else if (!n.reference || !n.object || !n.buyerName) return fail(409, 'notice_unreadable');
      else if (n.deadlineChip === 'grey') return fail(409, 'deadline_passed');
      else if (!n.nature && !q.nature) return fail(400, 'invalid_event');
      else {
        const nature = (n.nature ?? q.nature)!;
        const id = opts.mp
          ? opts.mp.addTender({
              reference: n.reference,
              object: n.object,
              // 0506: the readable buyer, and the notice-only facts (read-only on the tender)
              buyerName: n.buyerDisplayName ?? n.buyerName,
              publishedLocal: n.publishedLocal,
              noticeType: n.noticeType,
              activityDomains: n.activityDomains,
              plansPriceCentimes: n.plansPriceCentimes,
              agrements: n.agrements,
              openingPlace: n.openingPlace,
              variant: n.variant,
              nature,
              procedure: n.procedure,
              portalUrl: n.portalUrl,
              estimateCentimes: n.estimateCentimes,
              // per-lot cautions stay on the lots (the list shows their sum, "somme des lots")
              cautionCentimes: n.cautionFromLots ? null : n.cautionCentimes,
              qualificationText: n.qualificationText,
              place: n.place,
              ...(n.submissionDeadline ? { submissionDeadline: n.submissionDeadline, submissionDeadlineLocal: n.submissionDeadlineLocal } : {}),
            }, n.lots)
          : tenderId(900 + Number(n.id.slice(-3)));
        n.followedTenderId = id;
        answer = ok({ id, created: true });
      }
      events.set(q.clientEventId, { content, answer });
      return answer;
    }),
  ];

  return { entries, calls, notices, status };
}

export type NoticesServer = ReturnType<typeof noticesServer>;
