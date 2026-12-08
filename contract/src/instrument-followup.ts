// Issued cheques / LCN follow-up (GCE gap row 22): the one status the screens and the exports show.
// Pure. Read only: it never changes an instrument, it only names where it stands.
//   cancelled     = the paper was cancelled (state or outcome)
//   cashed        = the bank debited it (outcome cashed)
//   rejected      = the bank refused it (outcome rejected)
//   in_circulation= handed over (state given) and not yet cashed or rejected
//   not_handed    = prepared or printed, still with us
export const ISSUED_FOLLOW_STATUSES = ['in_circulation', 'not_handed', 'cashed', 'rejected', 'cancelled'] as const;
export type IssuedFollowStatus = (typeof ISSUED_FOLLOW_STATUSES)[number];

export function issuedFollowStatus(row: {
  state: 'prepared' | 'printed' | 'given' | 'cancelled';
  outcome: 'cashed' | 'rejected' | 'cancelled' | null;
}): IssuedFollowStatus {
  if (row.state === 'cancelled' || row.outcome === 'cancelled') return 'cancelled';
  if (row.outcome === 'cashed') return 'cashed';
  if (row.outcome === 'rejected') return 'rejected';
  return row.state === 'given' ? 'in_circulation' : 'not_handed';
}
