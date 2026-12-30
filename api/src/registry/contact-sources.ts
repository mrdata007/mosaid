// 1635: contacts from Google and from the phone (docs/contact-sources.md). The database decides every right.
import {
  contactSourcesConnectBegin, contactSourcesConnectSave, contactSourcesConnectTake, contactSourcesDisconnect, contactSourcesEdit,
  contactSourcesImport, contactSourcesList, contactSourcesRefresh, contactSourcesSort, contactSourcesStatus,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { ok, str, strOrNull } from '../rows.js';

const guard = { permission: 'crm.manage' } as const;
const result = (rows: Record<string, unknown>[]) => rows[0]?.v as never;
const revoked = (rows: Record<string, unknown>[]) => ({ revoke: strOrNull(rows[0]?.revoke), companyId: str(rows[0]?.company_id), userId: str(rows[0]?.user_id) });

/** Whether this server can talk to Google; server.ts swaps in the real answer (withContactSources). */
const statusEntry = (googleAvailable: boolean): RegistryEntry =>
  registerOp(contactSourcesStatus, {
    sql: `SELECT app.contact_sources_status() AS v`,
    params: () => [],
    guard,
    map: (rows) => {
      const google = (rows[0]?.v ?? null) as { syncing: boolean } | null;
      // Google switched off on this server: nobody is reading
      return { googleAvailable, google: (google && { ...google, syncing: google.syncing && googleAvailable }) as never };
    },
  });

export function withContactSources(registry: ReadonlyMap<string, RegistryEntry>, googleAvailable: boolean): ReadonlyMap<string, RegistryEntry> {
  if (registry.get(contactSourcesStatus.name)?.op !== contactSourcesStatus) return registry;
  return new Map(registry).set(contactSourcesStatus.name, statusEntry(googleAvailable));
}

export const CONTACT_SOURCES_ENTRIES = [
  statusEntry(false),
  registerOp(contactSourcesList, {
    sql: `SELECT app.contact_sources_list($1, $2, $3, $4) AS v`,
    params: (i) => [i.view, i.search ?? null, i.limit, i.offset],
    guard,
    map: result,
  }),
  registerOp(contactSourcesImport, { sql: `SELECT app.contact_sources_import($1::jsonb) AS v`, params: (i) => [JSON.stringify(i.rows)], guard, map: result }),
  registerOp(contactSourcesEdit, {
    sql: `SELECT app.contact_sources_edit($1, $2, $3, $4, $5, $6)`,
    params: (i) => [i.id, i.name, i.companyName, i.phone, i.email, i.city],
    guard,
    map: ok,
  }),
  registerOp(contactSourcesSort, {
    sql: `SELECT * FROM app.contact_sources_sort($1::uuid[], $2)`,
    params: (i) => [i.ids, i.as],
    guard,
    map: (rows) => rows.map((r) => ({ id: str(r.id), result: str(r.result) as never })),
  }),
  registerOp(contactSourcesRefresh, { sql: `SELECT app.contact_sources_refresh()`, params: () => [], guard, map: ok }),
];

export const CONTACT_SOURCES_INTERNAL_ENTRIES = [
  registerOp(contactSourcesConnectBegin, { sql: `SELECT app.contact_connect_begin($1, $2)`, params: (i) => [i.stateHash, i.verifierSealed], guard, map: ok }),
  registerOp(contactSourcesConnectTake, {
    sql: `SELECT app.contact_connect_take($1) AS v, app.current_company_id()::text AS company_id, app.current_user_id()::text AS user_id`,
    params: (i) => [i.stateHash],
    guard,
    map: (rows) => ({ verifierSealed: str(rows[0]?.v), companyId: str(rows[0]?.company_id), userId: str(rows[0]?.user_id) }),
  }),
  registerOp(contactSourcesConnectSave, {
    sql: `SELECT app.contact_connect_save($1, $2, $3, $4) AS revoke, app.current_company_id()::text AS company_id, app.current_user_id()::text AS user_id`,
    params: (i) => [i.email, i.tokenSealed, i.hasContacts, i.hasOther],
    guard,
    map: revoked,
  }),
  registerOp(contactSourcesDisconnect, { sql: `SELECT app.contact_sources_disconnect() AS revoke, app.current_company_id()::text AS company_id, app.current_user_id()::text AS user_id`, params: () => [], guard: 'member_no_shop', map: revoked }),
];
