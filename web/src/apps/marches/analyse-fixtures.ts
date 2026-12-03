// Invented "server" of Marchés › Analyse (R3 ops of RECO_OPS, database 0181): twelve old
// results (no real company, no person's name), marches_reco.history_list / save / import / delete, and patterns /
// price_position computed from them the way the plan says (bands on the estimate TTC, a rate only from 5 decided, a
// median only from 3 comparable losses, HT rows kept apart for the % of the estimate). The real arithmetic is the
// database's: this only feeds the screen and its tests. Every answer goes through the op's output schema.
import {
  marchesRecoHistoryDelete,
  marchesRecoHistoryImport,
  marchesRecoHistoryList,
  marchesRecoHistorySave,
  marchesRecoPatterns,
  marchesRecoPricePosition,
  type OpDef,
  type OpInput,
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

export interface AnalyseOptions {
  codes?: readonly string[];
  /** No old result at all (empty states). */
  empty?: boolean;
}

export function analyseServer(opts: AnalyseOptions = {}) {
  const codes = new Set(opts.codes ?? ['tenders.view', 'tenders.manage']);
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
