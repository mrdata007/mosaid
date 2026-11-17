// The operation registry: the complete list of statements the API may run for a client.
// Rules (api/test/registry-meta.test.ts): `sql` is a string literal with $n parameters, no
// template substitution, no semicolon, one statement starting with SELECT / WITH; a write is
// exactly one app.* function call. One op = one statement; bigger things are SQL functions.
import { toRegistry, type RegistryEntry } from '../op-registry.js';
import { AUTH_ENTRIES, AUTH_INTERNAL_ENTRIES } from './auth.js';
import { CORE_ENTRIES } from './core.js';

export { registerOp, type Registry, type RegistryEntry } from '../op-registry.js';

/** Ops a client may call through POST /v1/op/:name. */
export const REGISTRY: ReadonlyMap<string, RegistryEntry> = toRegistry([...CORE_ENTRIES, ...AUTH_ENTRIES]);

/** Ops run only by the API's own routes (e.g. enrolment codes made on the server). Never public. */
export const INTERNAL_REGISTRY: ReadonlyMap<string, RegistryEntry> = toRegistry([...AUTH_INTERNAL_ENTRIES]);
