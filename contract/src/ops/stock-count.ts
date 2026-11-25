// L3 Stock: inventory count sheets and stock settings (docs/specs/2026-11-25/L3-stock.md). Lane L3 owns this file.
// Pre-wiring (lead, 2026-11-25): empty on purpose. The lane adds its ops here and nowhere else in the
// shared index files (contract/src/index.ts and api/src/registry/index.ts already include this list).
import type { OpDef } from '../op.js';

export const STOCK_COUNT_OPS: readonly OpDef[] = [];
