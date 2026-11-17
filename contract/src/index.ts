// @erp/contract — the shared shape of every API operation (one source of truth for api/ and app/).
// Zod is re-exported so api/ and app/ use the very same Zod instance as the schemas here.
import type { OpDef } from './op.js';
import { AUTH_OPS } from './ops/auth.js';
import { CORE_OPS } from './ops/core.js';

export { z } from 'zod';
export { defineOp, type OpDef, type OpInput, type OpOutput } from './op.js';
export { API_ERROR_CODES, API_ONLY_CODES, DB_CODES, type ApiErrorCode } from './errors.js';
export * from './ops/core.js';
export * from './ops/auth.js';

/** Every public operation. The API registry must hold exactly these (api/test/registry-meta). */
export const ALL_OPS: readonly OpDef[] = [...CORE_OPS, ...AUTH_OPS];
