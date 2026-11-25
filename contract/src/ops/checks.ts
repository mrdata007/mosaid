// L2 Vérification: bulk decide, paged lists, count (docs/specs/2026-11-25/L2-verification.md). Lane L2 owns this file.
// Pre-wiring (lead, 2026-11-25): empty on purpose. The lane adds its ops here and nowhere else in the
// shared index files (contract/src/index.ts and api/src/registry/index.ts already include this list).
import type { OpDef } from '../op.js';

export const CHECKS_OPS: readonly OpDef[] = [];
