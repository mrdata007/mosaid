// The import targets of this build (plan 2026-11-19 §3), by key. One line per target; S1 ships none
// (the engine is proved by a test-only target, api/test/fixtures/import-test-target.ts). Each key must
// also have its meta in contract IMPORT_TARGET_METAS (api/test/imports-engine.test.ts checks it).
import { customerOpenItemsTarget, supplierOpenItemsTarget } from './open-items.js';
import { priceRulesTarget } from './price-rules.js';
import { tenderLinesTarget } from './tender-lines.js';
import type { AnyImportTarget } from './types.js';

export const IMPORT_TARGETS: ReadonlyMap<string, AnyImportTarget> = new Map<string, AnyImportTarget>([
  // ['customers', customersTarget],   <- S2
  ['customer_open_items', customerOpenItemsTarget],
  ['supplier_open_items', supplierOpenItemsTarget],
  ['price_rules', priceRulesTarget],
  ['tender_lines', tenderLinesTarget],
]);

export type { AnyImportTarget, FieldCells, ImportIssue, ImportStep, ImportTarget, LookupContext, ParsedLine } from './types.js';
