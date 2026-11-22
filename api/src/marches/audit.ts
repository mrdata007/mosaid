export interface Bid {
  competitorName: string;
  establishedInMorocco: boolean | null;
  status: 'RETENUE' | 'ECARTEE_TECHNIQUE' | 'ECARTEE_ANORMALEMENT_BASSE' | 'ECARTEE_EXCESSIVE';
  beforeHtCentimes: string | null;
  afterHtCentimes: string | null;
  officialWinner: boolean;
}

export interface PvLot {
  lotNo: number;
  estimateHtCentimes: string;
  awardMethod?: string;
  bids: Bid[];
}

/** Art. 44-A. Keep the rational reference until ranking is finished, including centime ties. */
export function auditLot(lot: PvLot) {
  const rankingApplicable = !lot.awardMethod || lot.awardMethod === 'reference_price';
  const official = lot.bids.filter((b) => b.officialWinner);
  if (official.length > 1) throw new Error('multiple_official_winners');
  const retained = lot.bids
    .filter((b) => b.status === 'RETENUE')
    .map((b) => {
      const amount = b.afterHtCentimes ?? b.beforeHtCentimes;
      if (amount === null) throw new Error('retained_bid_missing_amount');
      return { bid: b, amount: BigInt(amount) };
    });
  if (!retained.length)
    return {
      numeratorCentimes: null,
      denominator: 0,
      referenceHtCentimes: null,
      rankingApplicable,
      theoreticalWinners: [] as string[],
      divergenceFlag: rankingApplicable && official.length ? true : null,
      preferenceComparisonHtCentimes: null,
    };
  const n = BigInt(retained.length);
  const numerator = BigInt(lot.estimateHtCentimes) * n + retained.reduce((s, row) => s + row.amount, 0n);
  const denominator = 2n * n;
  const below = retained.filter((row) => row.amount * denominator <= numerator);
  const candidates = below.length ? below : retained;
  const best = candidates.reduce((a, b) => ((below.length ? a.amount >= b.amount : a.amount <= b.amount) ? a : b));
  const tied = candidates.filter((row) => row.amount === best.amount);
  const winners = tied.map((row) => row.bid.competitorName);
  // Art. 147: diagnostic comparison for an unambiguously foreign first bidder among mixed offers.
  // This amount never replaces a corrected bid in P or proves why the commission decided.
  const domestic = retained.filter((row) => row.bid.establishedInMorocco === true);
  let preferenceComparisonHtCentimes: string | null = null;
  if (
    rankingApplicable &&
    tied.length === 1 &&
    best.amount * denominator !== numerator &&
    best.bid.establishedInMorocco === false &&
    domestic.length &&
    retained.every((row) => row.bid.establishedInMorocco !== null)
  ) {
    const domesticBelow = domestic.some((row) => row.amount * denominator < numerator);
    const pct = below.length && domesticBelow ? 85n : 115n;
    preferenceComparisonHtCentimes = ((best.amount * pct + 50n) / 100n).toString();
  }
  return {
    numeratorCentimes: numerator.toString(),
    denominator: Number(denominator),
    referenceHtCentimes: ((numerator + n) / denominator).toString(),
    rankingApplicable,
    theoreticalWinners: rankingApplicable ? winners : [],
    divergenceFlag: rankingApplicable && official.length ? !winners.includes(official[0]!.competitorName) : null,
    preferenceComparisonHtCentimes,
  };
}
