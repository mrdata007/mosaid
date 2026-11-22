import type { DbConn } from '../db.js';
import { lowerPercent, type Nature } from './amounts.js';

export interface Observation {
  ref: string;
  org: string;
  region: string;
  estimate: string;
  turnout: number;
  eligible: number;
  outliers: number;
  financial: number;
  mean: number | null;
  second: number | null;
}
type Sample = Pick<Observation, 'turnout' | 'mean' | 'second'>;
type Moments = { mean: number; second: number; n: number };
const average = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const bucket = (centimes: bigint) =>
  centimes < 100_000_000n ? 'under_1m' : centimes < 1_000_000_000n ? '1m_to_10m' : '10m_plus';

function by<T>(rows: T[], key: (r: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(row);
  }
  return [...groups.values()];
}

/** N counts consultations. Ten lots or a crowded bid opening cannot count as ten independent tenders. */
function consultations(rows: Observation[]): Sample[] {
  return by(rows, (r) => r.org + '/' + r.ref).map((lots) => {
    const valid = lots.filter((l) => l.mean !== null && l.second !== null);
    return {
      turnout: average(lots.map((l) => l.turnout)),
      mean: valid.length ? average(valid.map((l) => l.mean!)) : null,
      second: valid.length ? average(valid.map((l) => l.second!)) : null,
    };
  });
}

function moments(samples: Sample[], turnout: boolean): Moments | null {
  const values = turnout ? samples.map((s) => s.turnout) : samples.flatMap((s) => (s.mean === null ? [] : [s.mean]));
  if (!values.length) return null;
  const second = turnout
    ? average(values.map((v) => v * v))
    : average(samples.flatMap((s) => (s.second === null ? [] : [s.second])));
  return { mean: average(values), second, n: values.length };
}

// Method-of-moments precision ratio (in equivalent tenders). When peer groups cannot identify
// between-group variance we use eight prior tenders and expose that strength in the diagnostics.
function strength(groups: Observation[][], turnout: boolean): number {
  const peers = groups.map((g) => moments(consultations(g), turnout)).filter((p): p is Moments => p !== null);
  if (peers.length < 2) return 8;
  const center = average(peers.map((p) => p.mean));
  const within = Math.max(1e-8, average(peers.map((p) => (turnout ? p.mean : Math.max(0, p.second - p.mean ** 2)))));
  const between = peers.reduce((s, p) => s + (p.mean - center) ** 2, 0) / (peers.length - 1);
  const variance = between - within * average(peers.map((p) => 1 / p.n));
  return Math.max(2, Math.min(24, within / Math.max(variance, 1e-10)));
}

function pool(parent: Moments | null, child: Moments | null, priorN: number): Moments | null {
  if (!child) return parent;
  if (!parent) return child;
  const w = child.n / (child.n + priorN);
  return { n: child.n, mean: child.mean * w + parent.mean * (1 - w), second: child.second * w + parent.second * (1 - w) };
}

export function fitPriors(rows: Observation[], org: string, region: string, estimate: bigint) {
  const size = bucket(estimate);
  // Leave the child's evidence out of its parent. A one-tender buyer gets exactly one vote.
  const other = rows.filter((r) => r.org !== org);
  const buyer = rows.filter((r) => r.org === org);
  const bucketLots = buyer.filter((r) => bucket(BigInt(r.estimate)) === size);
  const bucketReferences = new Set(bucketLots.map((r) => r.ref));
  const regionPeers = other.filter((r) => r.region === region);
  const levels = [
    { name: 'category', data: other.filter((r) => r.region !== region), peers: by(other, (r) => r.region) },
    { name: 'region', data: regionPeers, peers: by(other, (r) => r.region) },
    { name: 'buyer', data: buyer.filter((r) => !bucketReferences.has(r.ref)), peers: by(regionPeers, (r) => r.org) },
    { name: 'estimate_bucket', data: bucketLots, peers: by(other, (r) => r.org + '/' + bucket(BigInt(r.estimate))) },
  ];
  let ratio: Moments | null = null,
    turnout: Moments | null = null;
  const diagnostics = levels.map((level) => {
    const samples = consultations(level.data);
    const ratioN = strength(level.peers, false),
      turnoutN = strength(level.peers, true);
    const obs = moments(samples, false);
    ratio = pool(ratio, obs, ratioN);
    turnout = pool(turnout, moments(samples, true), turnoutN);
    return {
      level: level.name,
      tenders: samples.length,
      ratioTenders: obs?.n ?? 0,
      ratioPriorTenders: ratioN,
      turnoutPriorTenders: turnoutN,
      posteriorMean: ratio?.mean ?? null,
      posteriorLambda: turnout?.mean ?? null,
    };
  });
  const posterior = ratio as Moments | null,
    count = turnout as Moments | null;
  const financial = rows.reduce((s, r) => s + r.financial, 0);
  const outliers = rows.reduce((s, r) => s + r.outliers, 0);
  const turnoutTotal = rows.reduce((s, r) => s + r.turnout, 0);
  return {
    available: posterior !== null && count !== null,
    expectedCompetitorsLambda: count?.mean ?? null,
    compRatioMean: posterior?.mean ?? null,
    compRatioStd: posterior ? Math.sqrt(Math.max(0, posterior.second - posterior.mean ** 2)) : null,
    estimateBucket: size,
    diagnostics,
    outOfBounds: outliers,
    observedFinancialBids: financial,
    outOfBoundsRate: financial ? outliers / financial : null,
    financialAdmissionRate: turnoutTotal ? rows.reduce((s, r) => s + r.eligible, 0) / turnoutTotal : 0,
  };
}

export async function getCalibratedTenderPriors(
  conn: DbConn,
  category: Nature,
  org: string,
  region: string,
  estimate: bigint,
) {
  // The database divides exact NUMERIC centimes first; only dimensionless moments cross as double.
  const rows = await conn.query<Observation & Record<string, unknown>>('SELECT * FROM app.tender_pv_observations($1,$2)', [
    category,
    lowerPercent(category),
  ]);
  return fitPriors(rows, org, region, estimate);
}
