import {
  contactClassificationGet,
  contactClassificationSave,
  contactDirectoryList,
  contactDirectorySave,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, ok } from '../rows.js';

// All four functions enforce these rights in the database. Supplier lookups also
// require purchases.view. Directory banks have no access to bank account details.
const guard = { allOf: ['partners.view', 'partners.edit'] } as const;
const result = (rows: Record<string, unknown>[]): never => rows[0]?.result as never;

export const CONTACT_DIRECTORY_ENTRIES = [
  registerOp(contactDirectoryList, {
    guard,
    sql: 'SELECT app.contact_directory_list() AS result',
    params: () => [],
    map: result,
  }),
  registerOp(contactDirectorySave, {
    guard,
    sql: 'SELECT app.contact_directory_save($1, $2, $3, $4::jsonb)::text AS id',
    params: (i) => [i.clientEventId, i.target.id, i.target.revision, JSON.stringify(i.entry)],
    map: idOf,
  }),
  registerOp(contactClassificationGet, {
    guard,
    sql: 'SELECT app.contact_classification_get($1, $2) AS result',
    params: (i) => [i.kind, i.id],
    map: result,
  }),
  registerOp(contactClassificationSave, {
    guard,
    sql: 'SELECT app.contact_classification_save($1, $2, $3, $4, $5::jsonb)',
    params: (i) => [i.clientEventId, i.partner.kind, i.partner.id, i.revision, JSON.stringify(i.classification)],
    map: ok,
  }),
] as const;
