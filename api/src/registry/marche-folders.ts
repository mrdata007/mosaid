// Marchés > Dossiers (1627): one app.marche_folder_* call each; the database checks every right and works out every figure.
import {
  marcheFoldersAddExpense,
  marcheFoldersArchive,
  marcheFoldersCandidates,
  marcheFoldersClients,
  marcheFoldersExpenses,
  marcheFoldersFile,
  marcheFoldersGet,
  marcheFoldersInvoices,
  marcheFoldersList,
  marcheFoldersProductRemove,
  marcheFoldersProducts,
  marcheFoldersProductSave,
  marcheFoldersSave,
  marcheFoldersSetStatus,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok } from '../rows.js';

const VIEW = { permission: 'contracts.view' } as const;
const MANAGE = { permission: 'contracts.manage' } as const;
const value = (rows: Record<string, unknown>[]): never => rows[0]!.v as never;

export const MARCHE_FOLDERS_ENTRIES = [
  registerOp(marcheFoldersList, { sql: `SELECT app.marche_folders_list($1::jsonb) AS v`, params: (i) => [jsonOf(i)], guard: VIEW, map: value }),
  registerOp(marcheFoldersClients, { sql: `SELECT app.marche_folder_clients() AS v`, params: () => [], guard: VIEW, map: value }),
  registerOp(marcheFoldersGet, { sql: `SELECT app.marche_folder_get($1) AS v`, params: (i) => [i.folderId], guard: VIEW, map: value }),
  registerOp(marcheFoldersExpenses, { sql: `SELECT app.marche_folder_expenses($1) AS v`, params: (i) => [i.folderId], guard: { allOf: ['contracts.view', 'costs.view'] }, map: value }),
  registerOp(marcheFoldersProducts, { sql: `SELECT app.marche_folder_products($1) AS v`, params: (i) => [i.folderId], guard: VIEW, map: value }),
  registerOp(marcheFoldersInvoices, { sql: `SELECT app.marche_folder_invoices($1) AS v`, params: (i) => [i.folderId], guard: { allOf: ['contracts.view', 'sales.view'] }, map: value }),
  registerOp(marcheFoldersCandidates, {
    sql: `SELECT app.marche_folder_candidates($1, $2, $3) AS v`,
    params: (i) => [i.folderId, i.kind, i.search],
    guard: VIEW,
    map: value,
  }),
  registerOp(marcheFoldersSave, {
    sql: `SELECT app.marche_folder_save_once($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.folderId, jsonOf(i.fields)],
    guard: MANAGE,
    map: idOf,
  }),
  registerOp(marcheFoldersSetStatus, {
    sql: `SELECT app.marche_folder_set_status($1, $2, $3)`,
    params: (i) => [i.folderId, i.status, i.reason],
    guard: VIEW,
    map: ok,
  }),
  registerOp(marcheFoldersArchive, { sql: `SELECT app.marche_folder_archive($1, $2)`, params: (i) => [i.folderId, i.archived], guard: MANAGE, map: ok }),
  registerOp(marcheFoldersAddExpense, {
    sql: `SELECT app.marche_folder_expense_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: ({ clientEventId, folderId, receipt, ...fields }) => [clientEventId, folderId, receipt, jsonOf(fields)],
    guard: { allOf: ['contracts.view', 'expenses.draft'] },
    map: idOf,
  }),
  registerOp(marcheFoldersProductSave, {
    sql: `SELECT app.marche_folder_product_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.folderId, i.productId, jsonOf(i.fields)],
    guard: MANAGE,
    map: idOf,
  }),
  registerOp(marcheFoldersProductRemove, { sql: `SELECT app.marche_folder_product_delete($1, $2)`, params: (i) => [i.folderId, i.productId], guard: MANAGE, map: ok }),
  registerOp(marcheFoldersFile, { sql: `SELECT app.marche_folder_file($1, $2, $3, $4)`, params: (i) => [i.folderId, i.kind, i.id, i.on], guard: VIEW, map: ok }),
];
