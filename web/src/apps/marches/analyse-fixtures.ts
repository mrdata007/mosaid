// Invented "server" of Marchés › Analyse (R3 ops of RECO_OPS, database 0181): twelve old
// results (no real company, no person's name), marches_reco.history_list / save / import / delete, and patterns /
// price_position computed from them the way the plan says (bands on the estimate TTC, a rate only from 5 decided, a
// median only from 3 comparable losses, HT rows kept apart for the % of the estimate). The real arithmetic is the
// database's: this only feeds the screen and its tests. Every answer goes through the op's output schema.
import {
  marchesRecoContracts,
  marchesRecoHistoryDelete,
  marchesRecoHistoryImport,
  marchesRecoHistoryList,
  marchesRecoHistorySave,
  marchesRecoMarket,
  marchesRecoOverview,
  marchesRecoPatterns,
  marchesRecoPricePosition,
  type OpDef,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import type { HistoryFields, HistoryRow } from './analyse-logic';

export const historyId = (n: number) => `00000000-0000-4000-86c0-${String(n).padStart(12, '0')}`;

type Seed = Omit<HistoryRow, 'id' | 'createdAtLocal' | 'procedure' | 'reference' | 'place' | 'note' | 'ourRank'> & Partial<HistoryRow>;
const SEEDS: Seed[] = [
  { decidedOn: '2026-10-02', nature: 'travaux', buyerName: 'Commune de Salé', buyerType: 'collectivite', object: 'Réfection de la voirie du quartier Bettana', estimateCentimes: 120_000_000, ourAmountCentimes: 118_000_000, winningAmountCentimes: 104_000_000, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2026-09-18', nature: 'travaux', buyerName: 'Commune de Rabat', buyerType: 'collectivite', object: 'Aménagement de trottoirs avenue Hassan II', estimateCentimes: 90_000_000, ourAmountCentimes: 86_000_000, winningAmountCentimes: 86_000_000, amountsBasis: 'ttc', result: 'gagne', ourRank: 1 },
  { decidedOn: '2026-08-30', nature: 'travaux', buyerName: 'Province de Kénitra', buyerType: 'etat', object: 'Entretien de routes rurales', estimateCentimes: 150_000_000, ourAmountCentimes: 149_000_000, winningAmountCentimes: 131_000_000, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2026-07-11', nature: 'travaux', buyerName: 'Commune de Témara', buyerType: 'collectivite', object: 'Voirie et assainissement lotissement', estimateCentimes: 180_000_000, ourAmountCentimes: 171_000_000, winningAmountCentimes: 165_000_000, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2026-06-20', nature: 'travaux', buyerName: 'Commune de Salé', buyerType: 'collectivite', object: 'Pavage de ruelles médina', estimateCentimes: 60_000_000, ourAmountCentimes: 58_000_000, winningAmountCentimes: 58_000_000, amountsBasis: 'ttc', result: 'gagne', ourRank: 1 },
  { decidedOn: '2026-05-14', nature: 'travaux', buyerName: 'Agence urbaine', buyerType: 'etablissement_public', object: 'Réhabilitation de places publiques', estimateCentimes: 140_000_000, ourAmountCentimes: 132_000_000, winningAmountCentimes: 120_000_000, amountsBasis: 'ht', result: 'perdu' },
  { decidedOn: '2026-04-03', nature: 'travaux', buyerName: 'Commune de Rabat', buyerType: 'collectivite', object: 'Bordures et caniveaux', estimateCentimes: 75_000_000, ourAmountCentimes: 74_000_000, winningAmountCentimes: 69_000_000, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2026-03-21', nature: 'travaux', buyerName: 'Région Démo', buyerType: 'collectivite', object: 'Route provinciale, tronçon 3', estimateCentimes: 420_000_000, ourAmountCentimes: 410_000_000, winningAmountCentimes: 380_000_000, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2026-02-10', nature: 'travaux', buyerName: 'Région Démo', buyerType: 'collectivite', object: 'Route provinciale, tronçon 1', estimateCentimes: 390_000_000, ourAmountCentimes: 365_000_000, winningAmountCentimes: 365_000_000, amountsBasis: 'ttc', result: 'gagne', ourRank: 1 },
  { decidedOn: '2026-01-15', nature: 'fournitures', buyerName: 'Office Démo', buyerType: 'etablissement_public', object: 'Fourniture de bordures préfabriquées', estimateCentimes: 30_000_000, ourAmountCentimes: 29_000_000, winningAmountCentimes: 26_000_000, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2025-12-02', nature: 'travaux', buyerName: 'Commune de Salé', buyerType: 'collectivite', object: 'Éclairage public quartier Sidi Moussa', estimateCentimes: 110_000_000, ourAmountCentimes: null, winningAmountCentimes: null, amountsBasis: 'ttc', result: 'perdu' },
  { decidedOn: '2025-11-05', nature: 'services', buyerName: 'Université Démo', buyerType: null, object: 'Entretien des espaces verts', estimateCentimes: null, ourAmountCentimes: 12_000_000, winningAmountCentimes: 12_000_000, amountsBasis: 'ttc', result: 'gagne', ourRank: 1 },
];

const band = (c: number | null) => (c === null ? 'inconnue' : c < 50_000_000 ? 'b0' : c < 200_000_000 ? 'b1' : c < 500_000_000 ? 'b2' : c < 2_000_000_000 ? 'b3' : 'b4');
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const one = (n: number) => Math.round(n * 10) / 10;

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const act = (key: string, followed: number, submitted: number, won: number, lost: number, wonCentimes: number) => ({ key, followed, submitted, won, lost, decided: won + lost, ratePct: won + lost >= 5 ? Math.round((100 * won) / (won + lost)) : null, wonCentimes });

/** The full picture (1626), written out: the arithmetic is the database's (api/test/marches-analytics.test.ts). */
export function overviewAnswer(empty = false): OpOutput<typeof marchesRecoOverview> {
  const zero = { followed: 0, submitted: 0, won: 0, lost: 0, ratePct: null, wonCentimes: 0, lostCentimes: 0, unknownAmounts: 0 };
  return {
    from: '2026-01-01',
    to: '2026-12-26',
    current: empty ? zero : { followed: 24, submitted: 14, won: 4, lost: 8, ratePct: 33, wonCentimes: 521_000_000, lostCentimes: 1_043_000_000, unknownAmounts: 1 },
    previous: empty ? zero : { followed: 18, submitted: 14, won: 5, lost: 5, ratePct: 50, wonCentimes: 410_000_000, lostCentimes: 600_000_000, unknownAmounts: 0 },
    open: empty ? { preparing: 0, preparingEstimateCentimes: 0, waiting: 0, waitingBidCentimes: 0 } : { preparing: 5, preparingEstimateCentimes: 640_000_000, waiting: 2, waitingBidCentimes: 210_000_000 },
    funnel: empty ? { followed: 0, go: 0, submitted: 0, won: 0, lost: 0, noGo: 0, cancelled: 0 } : { followed: 24, go: 17, submitted: 14, won: 4, lost: 8, noGo: 4, cancelled: 1 },
    months: MONTHS.map((month, i) => (empty ? { month, followed: 0, submitted: 0, won: 0, lost: 0, wonCentimes: 0 } : { month, followed: 1 + (i % 4), submitted: i % 3, won: i % 3 === 2 ? 1 : 0, lost: i % 2, wonCentimes: i % 3 === 2 ? 58_000_000 + i * 9_000_000 : 0 })),
    natures: empty ? [] : [act('travaux', 19, 11, 3, 7, 509_000_000), act('services', 5, 3, 1, 1, 12_000_000)],
    buyersTotal: empty ? 0 : 3,
    buyers: empty ? [] : [{ ...act('Commune de Salé', 9, 6, 1, 4, 58_000_000), lastOn: '2026-10-02' }, { ...act('Commune de Rabat', 8, 5, 1, 1, 86_000_000), lastOn: '2026-09-18' }, { ...act('Région Démo', 7, 3, 1, 1, 365_000_000), lastOn: '2026-03-21' }],
    team: empty ? [] : [{ ...act('Salma Démo', 15, 10, 3, 5, 435_000_000), openNow: 4 }, { ...act('', 9, 4, 1, 3, 86_000_000), openNow: 3 }],
    rivals: empty ? [] : [{ name: 'Travaux Démo SARL', count: 3, totalCentimes: 400_000_000, lastOn: '2026-10-02', medianGapPct: 9.7 }, { name: 'Routes Exemple SA', count: 1, totalCentimes: 131_000_000, lastOn: '2026-08-30', medianGapPct: null }],
    gaps: empty ? { under: 0, to2: 0, to5: 0, to10: 0, to20: 0, over20: 0 } : { under: 1, to2: 0, to5: 1, to10: 2, to20: 3, over20: 0 },
    second: empty ? 0 : 3,
    speed: empty ? { toFileDays: null, beforeDeadlineDays: null, toResultDays: null } : { toFileDays: 16, beforeDeadlineDays: 2, toResultDays: null },
    weeks: ['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-08'].map((from, i) => ({ from, count: empty ? 0 : [1, 2, 0, 1, 0, 1, 0, 0][i]! })),
    cautions: empty
      ? { blockedCentimes: 0, blockedCount: 0, toSetUpCentimes: 0, overdueCentimes: 0, overdueCount: 0, kinds: [], banks: [] }
      : { blockedCentimes: 14_500_000, blockedCount: 5, toSetUpCentimes: 1_200_000, overdueCentimes: 2_500_000, overdueCount: 1, kinds: [{ key: 'definitive', count: 2, centimes: 10_000_000 }, { key: 'provisoire', count: 3, centimes: 4_500_000 }], banks: [{ key: 'Banque Démo', count: 4, centimes: 12_000_000 }, { key: '', count: 1, centimes: 2_500_000 }] },
    results: empty
      ? []
      : [
          { source: 'tender', id: historyId(901), decidedOn: '2026-10-02', reference: 'AO 12/2026', object: 'Réfection de la voirie du quartier Bettana', buyerName: 'Commune de Salé', result: 'perdu', ourRank: 2, ourCentimes: 118_000_000, winnerCentimes: 104_000_000, basis: 'ttc', gapPct: 13.5, winnerName: 'Travaux Démo SARL', lostReason: 'Prix trop élevé' },
          { source: 'history', id: historyId(902), decidedOn: '2026-09-18', reference: null, object: 'Aménagement de trottoirs avenue Hassan II', buyerName: 'Commune de Rabat', result: 'gagne', ourRank: 1, ourCentimes: 86_000_000, winnerCentimes: null, basis: 'ttc', gapPct: null, winnerName: null, lostReason: null },
        ],
  };
}

export function marketAnswer(empty = false): OpOutput<typeof marchesRecoMarket> {
  const m = (key: string, count: number, open: number, followed: number, estimateCentimes: number) => ({ key, count, open, followed, estimateCentimes });
  if (empty)
    return { from: '2026-01-01', to: '2026-12-26', total: 0, open: 0, closingWeek: 0, followed: 0, estimateCentimes: 0, withoutEstimate: 0, medianEstimateCentimes: null, medianDaysToBid: null, months: [], natures: [], bands: [], procedures: [], regions: [], buyersTotal: 0, buyers: [] };
  return {
    from: '2026-01-01',
    to: '2026-12-26',
    total: 120,
    open: 31,
    closingWeek: 9,
    followed: 14,
    estimateCentimes: 24_000_000_000,
    withoutEstimate: 11,
    medianEstimateCentimes: 95_000_000,
    medianDaysToBid: 22,
    months: MONTHS.map((month, i) => ({ month, count: 6 + (i % 5) * 2, followed: i % 3, estimateCentimes: (6 + (i % 5) * 2) * 200_000_000 })),
    natures: [m('travaux', 80, 21, 12, 20_000_000_000), m('fournitures', 30, 8, 1, 3_000_000_000), m('services', 10, 2, 1, 1_000_000_000)],
    bands: [m('b0', 40, 9, 2, 1_000_000_000), m('b1', 49, 15, 9, 5_000_000_000), m('b3', 20, 5, 3, 18_000_000_000), m('inconnue', 11, 2, 0, 0)],
    procedures: [m('aoo', 104, 27, 13, 23_000_000_000), m('inconnue', 16, 4, 1, 1_000_000_000)],
    regions: [m('rabat_sale_kenitra', 60, 16, 10, 12_000_000_000), m('casablanca_settat', 45, 12, 4, 9_000_000_000), m('inconnue', 15, 3, 0, 3_000_000_000)],
    buyersTotal: 48,
    buyers: [m('Commune de Salé', 14, 4, 5, 1_800_000_000), m('Province de Kénitra', 9, 2, 1, 2_100_000_000)],
  };
}

export function contractsAnswer(empty = false): OpOutput<typeof marchesRecoContracts> {
  if (empty)
    return { total: 0, running: 0, runningCentimes: 0, runningBilledCentimes: 0, amendmentsCentimes: 0, lateCount: 0, worstLateDays: 0, payments: { waitingCount: 0, waitingCentimes: 0, lateCount: 0, lateCentimes: 0, worstLateDays: 0, interestCentimes: 0, medianDaysToPay: null }, statuses: [], rows: [] };
  const base = { customerName: 'Commune de Rabat', status: 'en_cours', plannedEnd: '2026-11-30' };
  return {
    total: 3,
    running: 2,
    runningCentimes: 460_000_000,
    runningBilledCentimes: 184_000_000,
    amendmentsCentimes: 9_000_000,
    lateCount: 1,
    worstLateDays: 26,
    payments: { waitingCount: 3, waitingCentimes: 71_000_000, lateCount: 1, lateCentimes: 24_000_000, worstLateDays: 41, interestCentimes: 180_000, medianDaysToPay: 74 },
    statuses: [{ key: 'en_cours', count: 2, centimes: 460_000_000 }, { key: 'recu_definitif', count: 1, centimes: 58_000_000 }],
    rows: [
      { ...base, id: historyId(951), number: 'M-01/2026', object: 'Route provinciale, tronçon 1', initialCentimes: 365_000_000, currentCentimes: 374_000_000, billedCentimes: 150_000_000, daysLate: 26 },
      { ...base, id: historyId(952), number: 'M-02/2026', object: 'Aménagement de trottoirs', plannedEnd: null, initialCentimes: 86_000_000, currentCentimes: 86_000_000, billedCentimes: 34_000_000, daysLate: 0 },
    ],
  };
}

export interface AnalyseOptions {
  codes?: readonly string[];
  /** No old result at all (empty states). */
  empty?: boolean;
}

export function analyseServer(opts: AnalyseOptions = {}) {
  const codes = new Set(opts.codes ?? ['tenders.view', 'tenders.manage', 'contracts.view']);
  let seq = 1;
  const rows: HistoryRow[] = opts.empty
    ? []
    : SEEDS.map((s) => ({ procedure: null, reference: null, place: null, note: null, ourRank: null, ...s, id: historyId(seq++), createdAtLocal: '2026-11-18T09:00' }));
  const events = new Map<string, { content: string; answer: unknown }>();
  const calls: { name: string; input: unknown }[] = [];
  const ok = (op: OpDef, data: unknown): Answer => ({ status: 200, body: { data: op.output.parse(data) } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const entry = <T extends OpDef>(op: T, fn: (input: OpInput<T>) => Answer, write = false): FixtureEntry => ({
    op,
    answer: (input) => {
      calls.push({ name: op.name, input });
      if (!codes.has('tenders.view') || (write && !codes.has('tenders.manage'))) return fail(403, 'forbidden_role');
      return fn(op.input.parse(input) as OpInput<T>);
    },
  });
  const replay = (eventId: string, content: unknown, run: () => unknown): Answer | unknown => {
    const c = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.content === c ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    events.set(eventId, { content: c, answer });
    return answer;
  };
  const add = (f: HistoryFields) => {
    const r: HistoryRow = { ...f, procedure: f.procedure ?? null, reference: f.reference ?? null, buyerType: f.buyerType ?? null, place: f.place ?? null, estimateCentimes: f.estimateCentimes ?? null, ourAmountCentimes: f.ourAmountCentimes ?? null, winningAmountCentimes: f.winningAmountCentimes ?? null, amountsBasis: f.amountsBasis ?? 'ttc', ourRank: f.ourRank ?? null, note: f.note ?? null, id: historyId(seq++), createdAtLocal: '2026-11-20T10:00' };
    rows.unshift(r);
    return r.id;
  };

  const cut = (keyOf: (r: HistoryRow) => string) => {
    const m = new Map<string, { decided: number; won: number }>();
    for (const r of rows) {
      const k = keyOf(r);
      const x = m.get(k) ?? { decided: 0, won: 0 };
      x.decided += 1;
      if (r.result === 'gagne') x.won += 1;
      m.set(k, x);
    }
    return [...m].map(([key, x]) => ({ key, decided: x.decided, won: x.won, lost: x.decided - x.won, ratePct: x.decided >= 5 ? Math.round((100 * x.won) / x.decided) : null }));
  };
  const losses = () => rows.filter((r) => r.result === 'perdu' && r.ourAmountCentimes !== null && r.winningAmountCentimes !== null && r.winningAmountCentimes > 0);
  const gap = (r: HistoryRow) => one((100 * (r.ourAmountCentimes! - r.winningAmountCentimes!)) / r.winningAmountCentimes!);
  const priceCut = (keyOf: (r: HistoryRow) => string) => {
    const m = new Map<string, number[]>();
    for (const r of losses()) m.set(keyOf(r), [...(m.get(keyOf(r)) ?? []), gap(r)]);
    return [...m].map(([key, gs]) => ({ key, n: gs.length, medianGapPct: gs.length >= 3 ? one(median(gs)) : null, minGapPct: gs.length >= 3 ? Math.min(...gs) : null, maxGapPct: gs.length >= 3 ? Math.max(...gs) : null }));
  };

  const entries: FixtureEntry[] = [
    entry(marchesRecoHistoryList, (q) => {
      const f = q.filters ?? [];
      const res: string[] = f.filter((x) => x === 'gagne' || x === 'perdu');
      const nat = f.filter((x) => x === 'travaux' || x === 'fournitures' || x === 'services');
      const all = rows.filter((r) => (!res.length || res.includes(r.result)) && (!nat.length || nat.includes(r.nature))).sort((a, b) => (a.decidedOn < b.decidedOn ? 1 : a.decidedOn > b.decidedOn ? -1 : 0));
      const offset = q.offset ?? 0;
      return ok(marchesRecoHistoryList, { rows: all.slice(offset, offset + (q.limit ?? 80)), total: all.length, groups: [], totals: null });
    }),
    entry(
      marchesRecoHistorySave,
      (q) =>
        replay(q.clientEventId, { entryId: q.entryId, fields: q.fields }, () => {
          if (q.entryId) {
            const i = rows.findIndex((r) => r.id === q.entryId);
            if (i < 0) return fail(404, 'not_found');
            rows[i] = { ...rows[i]!, ...q.fields } as HistoryRow;
            return ok(marchesRecoHistorySave, { id: q.entryId });
          }
          return ok(marchesRecoHistorySave, { id: add(q.fields) });
        }) as Answer,
      true,
    ),
    entry(
      marchesRecoHistoryImport,
      (q) =>
        replay(q.clientEventId, q.rows, () => {
          q.rows.forEach(add);
          return ok(marchesRecoHistoryImport, { count: q.rows.length });
        }) as Answer,
      true,
    ),
    entry(
      marchesRecoHistoryDelete,
      (q) => {
        const i = rows.findIndex((r) => r.id === q.entryId);
        if (i < 0) return fail(404, 'not_found');
        rows.splice(i, 1);
        return ok(marchesRecoHistoryDelete, { ok: true });
      },
      true,
    ),
    entry(marchesRecoOverview, () => ok(marchesRecoOverview, overviewAnswer(opts.empty))),
    entry(marchesRecoMarket, () => ok(marchesRecoMarket, marketAnswer(opts.empty))),
    entry(marchesRecoContracts, () => (codes.has('contracts.view') ? ok(marchesRecoContracts, contractsAnswer(opts.empty)) : fail(403, 'forbidden_role'))),
    entry(marchesRecoPatterns, () =>
      ok(marchesRecoPatterns, {
        total: rows.length,
        won: rows.filter((r) => r.result === 'gagne').length,
        natureBand: cut((r) => `${r.nature}|${band(r.estimateCentimes)}`),
        buyerType: cut((r) => r.buyerType ?? 'inconnu'),
        family: cut((r) => (/voirie|route|trottoir|pavage|bordure/i.test(r.object) ? 'Voirie' : 'autre')),
        zone: cut((r) => (/salé|rabat|témara|kénitra/i.test(r.buyerName) ? 'Rabat-Salé-Kénitra' : 'autre')),
        procedure: cut((r) => r.procedure ?? 'inconnue'),
        dismissReasons: opts.empty
          ? []
          : [
              { reason: 'hors_metier', count: 4 },
              { reason: 'trop_loin', count: 2 },
              { reason: 'delai_court', count: 1 },
            ],
      }),
    ),
    entry(marchesRecoPricePosition, () => {
      const l = losses();
      const ttc = l.filter((r) => r.amountsBasis === 'ttc' && r.estimateCentimes);
      return ok(marchesRecoPricePosition, {
        family: priceCut((r) => (/voirie|route|trottoir|pavage|bordure/i.test(r.object) ? 'Voirie' : 'autre')),
        natureBand: priceCut((r) => `${r.nature}|${band(r.estimateCentimes)}`),
        buyerType: priceCut((r) => r.buyerType ?? 'inconnu'),
        rows: l.map((r) => ({ source: 'history', id: r.id, decidedOn: r.decidedOn, nature: r.nature, object: r.object, ourAmountCentimes: r.ourAmountCentimes!, winningAmountCentimes: r.winningAmountCentimes!, amountsBasis: r.amountsBasis, gapPct: gap(r) })),
        oursPctOfEstimate: ttc.length ? one(median(ttc.map((r) => (100 * r.ourAmountCentimes!) / r.estimateCentimes!))) : null,
        winnerPctOfEstimate: ttc.length ? one(median(ttc.map((r) => (100 * r.winningAmountCentimes!) / r.estimateCentimes!))) : null,
        notComparable: l.filter((r) => r.amountsBasis === 'ht').length,
      });
    }),
  ];
  return { entries, rows, calls };
}
