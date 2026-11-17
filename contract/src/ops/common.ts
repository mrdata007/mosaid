// Small shared shapes for the operations.
import { z } from 'zod';

export const Id = z.uuid();
export const IdAnswer = z.strictObject({ id: z.uuid() });
export const Ok = z.strictObject({ ok: z.literal(true) });
/** A decimal quantity as the database prints it (e.g. "12.500"): never a float on the way out. */
export const Decimal = z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/);
/** ISO 8601 timestamp. */
export const Timestamp = z.string();
/** A photo reference: `file:<id>` from POST /v1/files, nothing else (0041). */
export const PhotoPath = z.string().trim().regex(/^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const Name = z.string().trim().min(1).max(120);
/** A quantity sent by the app (the database checks the sign and rounds to 3 decimals). */
export const Qty = z.number().finite();
