import type { stockReorder, OpOutput } from '@erp/contract';

type ReorderRow = OpOutput<typeof stockReorder>[number];
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** What is missing to reach the minimum after counting open confirmed POs ("12,5"); 0 when covered. */
export function missingQty(r: Pick<ReorderRow, 'qtyBase' | 'minQtyBase' | 'onOrderQtyBase' | 'suggestedQtyBase'>): number {
  if (r.suggestedQtyBase !== undefined) return Math.max(round3(Number(r.suggestedQtyBase)), 0);
  const onOrder = r.onOrderQtyBase !== undefined ? Number(r.onOrderQtyBase) : 0;
  return Math.max(round3(Number(r.minQtyBase) - (Number(r.qtyBase) + onOrder)), 0);
}
