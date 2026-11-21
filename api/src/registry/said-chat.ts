// Chat Said (0430): said_chat.status (any member, shop phone too) and the internal said_chat.begin
// used only by api/src/said-chat/routes.ts.
import {
  SAID_CHAT_DEFAULT_DAY_LIMIT,
  SAID_CHAT_DEFAULT_HOUR_LIMIT,
  SAID_CHAT_MODEL,
  saidChatBegin,
  saidChatStatus,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { bool, int, str } from '../rows.js';

export interface SaidChatStatusOptions {
  /** The server has SAID_CHAT != 'off'. */
  available: boolean;
  model: string;
  hourCap: number;
  dayCap: number;
}

export function saidChatStatusEntry(o: SaidChatStatusOptions): RegistryEntry {
  return registerOp(saidChatStatus, {
    sql: `SELECT * FROM app.said_chat_status($1, $2::int, $3::int)`,
    params: () => [o.model, o.hourCap, o.dayCap],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        available: o.available,
        allowed: bool(r.allowed),
        isOwner: bool(r.is_owner),
        budgetBlocked: bool(r.budget_blocked),
        hourLeft: int(r.hour_left),
        dayLeft: int(r.day_left),
      };
    },
  });
}

export const SAID_CHAT_ENTRIES = [
  saidChatStatusEntry({
    available: false,
    model: SAID_CHAT_MODEL,
    hourCap: SAID_CHAT_DEFAULT_HOUR_LIMIT,
    dayCap: SAID_CHAT_DEFAULT_DAY_LIMIT,
  }),
];

export const SAID_CHAT_INTERNAL_ENTRIES = [
  registerOp(saidChatBegin, {
    sql: `SELECT app.said_chat_begin($1, $2::int, $3::int, $4::int) AS turn_id`,
    params: (i) => [i.model, i.maxOutputTokens, i.hourCap, i.dayCap],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'forbidden_role');
      return { turnId: str(r.turn_id) };
    },
  }),
];
