// One operation = a name, a strict input schema and an output schema. The API's registry maps each
// name to one fixed SQL statement; the app imports the same definitions to call it.
import type { z } from 'zod';

/**
 * A PIN decided INSIDE the database function (PIN reduction 2026-12-04, migration 1320), not by the executor:
 *   amount — PIN only above a fixed threshold (app.pin_threshold), with a daily PIN-free total per person and family;
 *   once   — PIN the first time; the same person is then free for 7 days (opening balances);
 *   when   — PIN only in the risky direction (lifting a credit hold, cancelling a POSTED document).
 * The database raises pin_required (401) when the PIN is needed; the AI channel and connectors are always refused.
 */
export type PinGate = 'amount' | 'once' | 'when';

export interface OpDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly input: I;
  readonly output: O;
  /**
   * Needs a PIN checked by the executor: typed or renewed in the last 60 minutes (sliding window), or for the
   * account-security ops (api ACCOUNT_STEP_UP_OPS) the PIN itself typed in the last 5 minutes.
   */
  readonly stepUp: boolean;
  /** The PIN is decided by the database function (see PinGate); never set together with stepUp. */
  readonly pinGate?: PinGate;
  /** Meant for shop-phone sessions too. The API refuses every other op to a shop session (403); the database's draft-only role is the second lock. */
  readonly shop: boolean;
}

export function defineOp<I extends z.ZodType, O extends z.ZodType>(d: {
  name: string;
  input: I;
  output: O;
  stepUp?: boolean;
  pinGate?: PinGate;
  shop?: boolean;
}): OpDef<I, O> {
  if (!/^[a-z_]+\.[a-z_]+$/.test(d.name)) throw new Error(`bad op name: ${d.name}`);
  if (d.stepUp && d.pinGate) throw new Error(`stepUp and pinGate both set: ${d.name}`);
  return Object.freeze({
    name: d.name,
    input: d.input,
    output: d.output,
    stepUp: d.stepUp ?? false,
    ...(d.pinGate ? { pinGate: d.pinGate } : {}),
    shop: d.shop ?? false,
  });
}

export type OpInput<T> = T extends OpDef<infer I, z.ZodType> ? z.output<I> : never;
export type OpOutput<T> = T extends OpDef<z.ZodType, infer O> ? z.output<O> : never;
