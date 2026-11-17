// Types and helpers for the operation registry (the lists themselves live in src/registry/, which
// the meta-test scans: nothing there but op definitions with literal SQL).
import type { OpDef, z } from '@erp/contract';

export interface RegistryEntry {
  readonly op: OpDef;
  readonly sql: string;
  readonly params: (input: never) => unknown[];
  readonly map?: (rows: Record<string, unknown>[]) => unknown;
}

export type Registry = Map<string, RegistryEntry>;

export function registerOp<I extends z.ZodType, O extends z.ZodType>(
  op: OpDef<I, O>,
  impl: {
    sql: string;
    params: (input: z.output<I>) => unknown[];
    map?: (rows: Record<string, unknown>[]) => z.input<O>;
  },
): RegistryEntry {
  return Object.freeze({
    op: op as unknown as OpDef,
    sql: impl.sql,
    params: impl.params as (input: never) => unknown[],
    ...(impl.map ? { map: impl.map } : {}),
  });
}

export function toRegistry(entries: readonly RegistryEntry[]): Registry {
  const m: Registry = new Map();
  for (const e of entries) {
    if (m.has(e.op.name)) throw new Error(`duplicate op ${e.op.name}`);
    m.set(e.op.name, e);
  }
  return m;
}
