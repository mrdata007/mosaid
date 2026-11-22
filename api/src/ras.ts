/** New Art. 117 receivables use the company's configured ledger rule. A recorded posting is immutable. */
export function resolveRasReceivable(configured?: string | null, recorded?: string | null) {
  const code = recorded ?? configured ?? '34553';
  if (!/^[0-9]{1,10}$/.test(code)) throw new RangeError('invalid_ras_account');
  return {
    code,
    source: recorded != null ? 'recorded' : configured != null ? 'configured' : 'provisional',
    verify: recorded == null && configured == null,
  } as const;
}

export function simulateRas(
  bid: { lines: readonly { totalHtCentimes: string }[]; bidHtCentimes: string },
  vatRateBp: number,
  shareBp: number,
  account: ReturnType<typeof resolveRasReceivable>,
) {
  const rounded = (amount: bigint, bp: number) => (amount * BigInt(bp) + 5000n) / 10000n;
  const vat = bid.lines.reduce((sum, l) => sum + rounded(BigInt(l.totalHtCentimes), vatRateBp), 0n);
  const withheld = rounded(vat, shareBp);
  return {
    account,
    vatCentimes: vat.toString(),
    shareBp,
    withheldCentimes: withheld.toString(),
    netReceivableCentimes: (BigInt(bid.bidHtCentimes) + vat - withheld).toString(),
  };
}
