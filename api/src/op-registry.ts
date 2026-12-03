// Types and helpers for the operation registry (the lists themselves live in src/registry/, which
// the meta-test scans: nothing there but op definitions with literal SQL).
import type { OpDef, z } from '@erp/contract';
import type { DbConn } from './db.js';
import type { MasterKey } from './files/crypto.js';

/**
 * Who the DATABASE lets through (declared here for the tests, never checked by the API):
 *   member      — any member of the company (shop phone included)
 *   member_no_shop — any member, but not meant for the shop phone (the API refuses it to a shop
 *                 session; e.g. chatter reads on a record every member may see)
 *   owner       — the owner role only (role editing)
 *   users_admin — the owner, or a role holding users.manage (within its limits, 0039)
 *   { permission } — a role holding that code (the owner holds every code)
 *   { anyOf }    — a role holding at least one of these codes (the database accepts either, e.g. ledger.document_option_set)
 *   { allOf }    — a role holding all of these codes (the database requires every code, e.g. cash_forecast.get)
 * api/test/setup-ops.test.ts runs every op for every template role and compares the real answer
 * with this declaration.
 */
export type Guard =
  | 'member'
  | 'member_no_shop'
  | 'owner'
  | 'users_admin'
  | { readonly permission: string }
  | { readonly anyOf: readonly string[]; readonly allowShop?: boolean }
  | { readonly allOf: readonly string[] };

export interface OpPreparation {
  readonly conn: DbConn;
  readonly companyId: string;
  readonly filesMasterKey: MasterKey | null;
  readonly customerSessionHash: string | null;
}

export interface RegistryEntry {
  readonly op: OpDef;
  readonly sql: string;
  readonly params: (input: never) => unknown[];
  readonly prepare?: (input: never, ctx: OpPreparation) => Promise<unknown[]>;
  readonly map?: (rows: Record<string, unknown>[]) => unknown;
  readonly guard: Guard;
}

export type Registry = Map<string, RegistryEntry>;

export function registerOp<I extends z.ZodType, O extends z.ZodType>(
  op: OpDef<I, O>,
  impl: {
    sql: string;
    map?: (rows: Record<string, unknown>[]) => z.input<O>;
    guard: Guard;
  } & (
    | { params: (input: z.output<I>) => unknown[]; prepare?: never }
    | { params?: never; prepare: (input: z.output<I>, ctx: OpPreparation) => Promise<unknown[]> }
  ),
): RegistryEntry {
  return Object.freeze({
    op: op as unknown as OpDef,
    sql: impl.sql,
    params: impl.params ?? (() => { throw new Error('op_requires_preparation'); }),
    ...(impl.prepare ? { prepare: impl.prepare } : {}),
    guard: impl.guard,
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
