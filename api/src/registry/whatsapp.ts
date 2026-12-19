// WhatsApp sender links (1581 + 1584): public ops.
// Note: whatsapp.link_set ALWAYS passes app.current_user_id() in SQL so a caller can never target another user.
//       whatsapp.link_revoke defaults p_user_id to app.current_user_id(); SQL allows self-revoke OR manager revoke.
//       whatsapp.links_list guard is { permission: 'inbox.manage' } matching app._wa_require_manager() (owner holds all codes).
import {
  whatsappLinkRevoke,
  whatsappLinkSet,
  whatsappLinksList,
  whatsappMyLinks,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

const json = (v: unknown): never => v as never;

export const WHATSAPP_ENTRIES = [
  registerOp(whatsappMyLinks, {
    sql: `SELECT app.whatsapp_my_links() AS item`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => json(rows.map((r) => r.item)),
  }),
  registerOp(whatsappLinkSet, {
    sql: `SELECT app.whatsapp_sender_link_set(app.current_user_id(), $1::text) AS item`,
    params: (i) => [i.phoneE164],
    guard: { permission: 'inbox.submit' },
    map: (rows) => {
      const item = (rows[0]?.item ?? {}) as Record<string, unknown>;
      return {
        phoneE164: String(item.phoneE164 ?? ''),
        status: item.status as 'pending' | 'verified' | 'revoked',
        verifyCode: String(item.verifyCode ?? ''),
        verifyExpiresAt: String(item.verifyExpiresAt ?? ''),
      };
    },
  }),
  registerOp(whatsappLinkRevoke, {
    sql: `SELECT app.whatsapp_sender_link_revoke(coalesce($1::uuid, app.current_user_id()), $2::text) AS done`,
    params: (i) => [i.userId ?? null, i.phoneE164],
    guard: 'member_no_shop',
    map: ok,
  }),
  registerOp(whatsappLinksList, {
    sql: `SELECT app.whatsapp_sender_links_list() AS item`,
    params: () => [],
    guard: { permission: 'inbox.manage' },
    map: (rows) => json(rows.map((r) => r.item)),
  }),
];
