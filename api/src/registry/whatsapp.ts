// WhatsApp sender links (1581 + 1584): public ops.
// Note: whatsapp.link_set ALWAYS passes app.current_user_id() in SQL so a caller can never target another user.
//       whatsapp.link_revoke defaults p_user_id to app.current_user_id(); SQL allows self-revoke OR manager revoke.
//       whatsapp.links_list guard is { permission: 'inbox.manage' } matching app._wa_require_manager() (owner holds all codes).
import {
  whatsappLinkRevoke,
  whatsappLinkSet,
  whatsappLinksList,
  whatsappMyLinks,
  whatsappStatus,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { ok } from '../rows.js';

const json = (v: unknown): never => v as never;

export interface WhatsAppStatusOptions {
  enabled: boolean;
  displayNumber: string | null;
}

export function whatsappStatusEntry(opts: WhatsAppStatusOptions): RegistryEntry {
  const displayNumber = opts.enabled && opts.displayNumber ? opts.displayNumber : null;
  const enabled = opts.enabled && displayNumber !== null;
  return registerOp(whatsappStatus, {
    sql: `SELECT app.whatsapp_status() AS ok`,
    params: () => [],
    guard: 'member_no_shop',
    map: () => ({ enabled, displayNumber }),
  });
}

export const WHATSAPP_ENTRIES = [
  whatsappStatusEntry({ enabled: false, displayNumber: null }),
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

/** Binds server WhatsApp webhook availability and Mosaid display number into the registry. */
export function withWhatsAppStatus(
  registry: ReadonlyMap<string, RegistryEntry>,
  opts: WhatsAppStatusOptions,
): ReadonlyMap<string, RegistryEntry> {
  if (!registry.has('whatsapp.status')) return registry;
  const copy = new Map(registry);
  if (copy.get('whatsapp.status')?.op === whatsappStatus) {
    copy.set('whatsapp.status', whatsappStatusEntry(opts));
  }
  return copy;
}
