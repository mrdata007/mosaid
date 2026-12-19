// WhatsApp sender links (1581 + 1584): self-service linking, listing own numbers,
// self-revoke (or manager revoke), and manager-only company listing.
// Never exposes verify_code_hash.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok, Timestamp } from './common.js';

export const WHATSAPP_LINK_STATUSES = ['pending', 'verified', 'revoked'] as const;
export const WhatsAppLinkStatus = z.enum(WHATSAPP_LINK_STATUSES);
export type WhatsAppLinkStatus = z.infer<typeof WhatsAppLinkStatus>;

export const WhatsAppPhoneE164 = z
  .string()
  .trim()
  .regex(/^\+[1-9][0-9]{7,14}$/);

export const WhatsAppMyLinkRow = z.strictObject({
  userId: Id,
  phoneE164: WhatsAppPhoneE164,
  status: WhatsAppLinkStatus,
  active: z.boolean(),
  verifyExpiresAt: Timestamp.nullable(),
  verifiedAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type WhatsAppMyLinkRow = z.infer<typeof WhatsAppMyLinkRow>;

export const WhatsAppCompanyLinkRow = z.strictObject({
  userId: Id,
  displayName: z.string(),
  phoneE164: WhatsAppPhoneE164,
  status: WhatsAppLinkStatus,
  active: z.boolean(),
  verifyExpiresAt: Timestamp.nullable(),
  verifiedBy: Id,
  verifiedAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type WhatsAppCompanyLinkRow = z.infer<typeof WhatsAppCompanyLinkRow>;

/** Any non-shop member: server WhatsApp webhook availability and Mosaid display number. */
export const whatsappStatus = defineOp({
  name: 'whatsapp.status',
  input: z.strictObject({}),
  output: z.strictObject({
    enabled: z.boolean(),
    displayNumber: z.string().nullable(),
  }),
});

/** Any non-shop member: lists the caller's own WhatsApp sender links in the current company. */
export const whatsappMyLinks = defineOp({
  name: 'whatsapp.my_links',
  input: z.strictObject({}),
  output: z.array(WhatsAppMyLinkRow),
});

/** inbox.submit: creates or rotates a pending 15-min one-time verification code for the caller ONLY. */
export const whatsappLinkSet = defineOp({
  name: 'whatsapp.link_set',
  input: z.strictObject({
    phoneE164: WhatsAppPhoneE164,
  }),
  output: z.strictObject({
    phoneE164: WhatsAppPhoneE164,
    status: WhatsAppLinkStatus,
    verifyCode: z.string().regex(/^MOSAID-[0-9A-F]{8}$/),
    verifyExpiresAt: Timestamp,
  }),
});

/** Self-revoke (any non-shop member when userId omitted or equals caller) OR manager revoke (owner / inbox.manage). */
export const whatsappLinkRevoke = defineOp({
  name: 'whatsapp.link_revoke',
  input: z.strictObject({
    phoneE164: WhatsAppPhoneE164,
    userId: Id.optional(),
  }),
  output: Ok,
});

/** Manager only (owner / inbox.manage): lists all WhatsApp sender links in the current company. */
export const whatsappLinksList = defineOp({
  name: 'whatsapp.links_list',
  input: z.strictObject({}),
  output: z.array(WhatsAppCompanyLinkRow),
});

export const WHATSAPP_OPS = [
  whatsappStatus,
  whatsappMyLinks,
  whatsappLinkSet,
  whatsappLinkRevoke,
  whatsappLinksList,
] as const;
