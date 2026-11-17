// One operation = a name, a strict input schema and an output schema. The API's registry maps each
// name to one fixed SQL statement; the app imports the same definitions to call it.
import type { z } from 'zod';

export interface OpDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly input: I;
  readonly output: O;
  /** Needs a PIN check in the last 5 minutes (posting, payments, role and people changes). */
  readonly stepUp: boolean;
  /** Meant for shop-phone sessions too. The API refuses every other op to a shop session (403); the database's draft-only role is the second lock. */
  readonly shop: boolean;
}

export function defineOp<I extends z.ZodType, O extends z.ZodType>(d: {
  name: string;
  input: I;
  output: O;
  stepUp?: boolean;
  shop?: boolean;
}): OpDef<I, O> {
  if (!/^[a-z_]+\.[a-z_]+$/.test(d.name)) throw new Error(`bad op name: ${d.name}`);
  return Object.freeze({ name: d.name, input: d.input, output: d.output, stepUp: d.stepUp ?? false, shop: d.shop ?? false });
}

export type OpInput<T> = T extends OpDef<infer I, z.ZodType> ? z.output<I> : never;
export type OpOutput<T> = T extends OpDef<z.ZodType, infer O> ? z.output<O> : never;
