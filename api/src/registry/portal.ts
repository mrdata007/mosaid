// W5-7 (1251-1255): Company-side operations for the customer portal (all require portal.manage + non-AI channel in plpgsql).
import {
  portalContactsInvite,
  portalContactsList,
  portalContactsRevoke,
  portalEventsList,
  portalShareDocument,
  portalSharedDocumentsList,
  portalUnshareDocument,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, ok } from '../rows.js';

export const PORTAL_ENTRIES = [
  registerOp(portalContactsList, {
    sql: `SELECT app.portal_contacts_list($1::uuid) AS list`,
    params: (i) => [i.customerId ?? null],
    guard: { permission: 'portal.manage' },
    map: (rows) => (rows[0]?.list ?? []) as never,
  }),
  registerOp(portalContactsInvite, {
    sql: `SELECT app.portal_contact_invite($1::uuid, $2::text, $3::text, $4::text) AS res`,
    params: (i) => [i.customerId, i.name, i.email, i.language],
    guard: { permission: 'portal.manage' },
    map: (rows) => (rows[0]?.res ?? {}) as never,
  }),
  registerOp(portalContactsRevoke, {
    sql: `SELECT app.portal_contact_revoke($1::uuid) AS done`,
    params: (i) => [i.contactId],
    guard: { permission: 'portal.manage' },
    map: ok,
  }),
  registerOp(portalShareDocument, {
    sql: `SELECT app.portal_share_document($1::uuid, $2::uuid)::text AS id`,
    params: (i) => [i.customerId, i.driveDocumentId],
    guard: { permission: 'portal.manage' },
    map: idOf,
  }),
  registerOp(portalUnshareDocument, {
    sql: `SELECT app.portal_unshare_document($1::uuid) AS done`,
    params: (i) => [i.shareId],
    guard: { permission: 'portal.manage' },
    map: ok,
  }),
  registerOp(portalSharedDocumentsList, {
    sql: `SELECT app.portal_shared_documents_list($1::uuid, $2::uuid) AS list`,
    params: (i) => [i.customerId ?? null, i.driveDocumentId ?? null],
    guard: { permission: 'portal.manage' },
    map: (rows) => (rows[0]?.list ?? []) as never,
  }),
  registerOp(portalEventsList, {
    sql: `SELECT app.portal_events_list($1::uuid, $2::int) AS list`,
    params: (i) => [i.customerId ?? null, i.limit ?? 50],
    guard: { permission: 'portal.manage' },
    map: (rows) => (rows[0]?.list ?? []) as never,
  }),
];
