// @erp/contract — the shared shape of every API operation (one source of truth for api/ and app/).
// Zod is re-exported so api/ and app/ use the very same Zod instance as the schemas here.
import type { OpDef } from './op.js';
import { ACCOUNTING_OPS } from './ops/accounting.js';
import { ANALYSIS_OPS } from './ops/analysis.js';
import { ATTENDANCE_OPS } from './ops/attendance.js';
import { AUTH_OPS } from './ops/auth.js';
import { CHATTER_OPS } from './ops/chatter.js';
import { CATALOG_OPS } from './ops/catalog.js';
import { CORE_OPS } from './ops/core.js';
import { DRIVE_OPS } from './ops/drive.js';
import { MONEY_OPS } from './ops/money.js';
import { INVENTORY_OPS } from './ops/inventory.js';
import { INVOICING_OPS } from './ops/invoicing.js';
import { PARTNERS_OPS } from './ops/partners.js';
import { PEOPLE_OPS } from './ops/people.js';
import { PLAN_OPS } from './ops/plan.js';
import { PRODUCTION_OPS } from './ops/production.js';
import { PROJECTS_OPS } from './ops/projects.js';
import { PURCHASING_OPS } from './ops/purchasing.js';
import { SALES_OPS } from './ops/sales.js';
import { SITES_OPS } from './ops/sites.js';
import { STOCK_OPS } from './ops/stock.js';
import { TENDERS_OPS } from './ops/tenders.js';
import { WHOLESALE_OPS } from './ops/wholesale.js';
import { VOICE_OPS } from './ops/voice.js';

export { z } from 'zod';
export { defineOp, type OpDef, type OpInput, type OpOutput } from './op.js';
export { API_ERROR_CODES, API_ONLY_CODES, DB_CODES, type ApiErrorCode } from './errors.js';
export * from './ops/core.js';
export * from './ops/auth.js';
export * from './ops/common.js';
export * from './ops/people.js';
export * from './ops/catalog.js';
export * from './ops/stock.js';
export * from './ops/production.js';
export * from './ops/files.js';
export * from './ops/partners.js';
export * from './ops/sales.js';
export * from './ops/invoicing.js';
export * from './ops/analysis.js';
export * from './ops/chatter.js';
export * from './ops/accounting.js';
export * from './ops/money.js';
export * from './speech/index.js';
export * from './ops/purchasing.js';
export * from './ops/inventory.js';
export * from './ops/plan.js';
export * from './ops/drive.js';
export * from './ops/sites.js';
export * from './ops/projects.js';
export * from './ops/attendance.js';
export * from './ops/tenders.js';
export * from './ops/wholesale.js';
export * from './ops/voice.js';

/** Every public operation. The API registry must hold exactly these (api/test/registry-meta). */
export const ALL_OPS: readonly OpDef[] = [...CORE_OPS, ...AUTH_OPS, ...PEOPLE_OPS, ...CATALOG_OPS, ...STOCK_OPS, ...PRODUCTION_OPS, ...PARTNERS_OPS, ...SALES_OPS, ...INVOICING_OPS, ...ANALYSIS_OPS, ...CHATTER_OPS, ...ACCOUNTING_OPS, ...MONEY_OPS, ...PURCHASING_OPS, ...INVENTORY_OPS, ...PLAN_OPS, ...DRIVE_OPS, ...SITES_OPS, ...PROJECTS_OPS, ...ATTENDANCE_OPS, ...TENDERS_OPS, ...WHOLESALE_OPS, ...VOICE_OPS];
