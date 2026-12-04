// W5-7 (1251-1255): Company-side operations for the read-only customer portal.
// Portal visitors NEVER call /v1/op; these ops are exclusively for internal Mosaid users holding `portal.manage`.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok, Timestamp } from './common.js';

export const PortalContact = z.strictObject({
  id: Id,
  customerId: Id,
  customerName: z.string(),
  name: z.string(),
  email: z.string(),
  language: z.enum(['fr', 'ar']),
  active: z.boolean(),
  invitedAt: Timestamp,
  lastLoginAt: Timestamp.nullable(),
  lastVisitAt: Timestamp.nullable().optional(),
  revokedAt: Timestamp.nullable(),
});

export const portalContactsList = defineOp({
  name: 'portal.contacts_list',
  input: z.strictObject({ customerId: Id.optional() }),
  output: z.array(PortalContact),
});

export const portalContactsInvite = defineOp({
  name: 'portal.contacts_invite',
  input: z.strictObject({
    customerId: Id,
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
    language: z.enum(['fr', 'ar']).default('fr'),
  }),
  output: z.strictObject({
    id: Id,
    customerId: Id,
    customerName: z.string(),
    companyName: z.string(),
    portalCode: z.string().nullable(),
    name: z.string(),
    email: z.string(),
    language: z.enum(['fr', 'ar']),
    emailSent: z.boolean().optional(),
  }),
});

export const portalContactsRevoke = defineOp({
  name: 'portal.contacts_revoke',
  input: z.strictObject({ contactId: Id }),
  output: Ok,
});

export const PortalSharedDocument = z.strictObject({
  id: Id,
  customerId: Id,
  customerName: z.string(),
  driveDocumentId: Id,
  documentName: z.string(),
  sharedAt: Timestamp,
});

export const portalShareDocument = defineOp({
  name: 'portal.share_document',
  input: z.strictObject({
    customerId: Id,
    driveDocumentId: Id,
  }),
  output: IdAnswer,
});

export const portalUnshareDocument = defineOp({
  name: 'portal.unshare_document',
  input: z.strictObject({ shareId: Id }),
  output: Ok,
});

export const portalSharedDocumentsList = defineOp({
  name: 'portal.shared_documents_list',
  input: z.strictObject({
    customerId: Id.optional(),
    driveDocumentId: Id.optional(),
  }),
  output: z.array(PortalSharedDocument),
});

export const PortalEvent = z.strictObject({
  id: Id,
  customerId: Id,
  contactId: Id,
  contactName: z.string(),
  contactEmail: z.string(),
  action: z.enum([
    'sign_in',
    'view_invoices',
    'view_invoice',
    'download_invoice_pdf',
    'view_statement',
    'view_documents',
    'download_document',
  ]),
  refType: z.enum(['invoice', 'document', 'statement']).nullable(),
  refId: Id.nullable(),
  at: Timestamp,
});

export const portalEventsList = defineOp({
  name: 'portal.events_list',
  input: z.strictObject({
    customerId: Id.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  output: z.array(PortalEvent),
});

export const PORTAL_OPS = [
  portalContactsList,
  portalContactsInvite,
  portalContactsRevoke,
  portalShareDocument,
  portalUnshareDocument,
  portalSharedDocumentsList,
  portalEventsList,
] as const;
