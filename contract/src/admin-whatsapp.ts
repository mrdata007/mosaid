// Admin dashboard: the WhatsApp inbox (migration 1612). Bodies and answers of /admin/v1/whatsapp/*. The admin program
// reads and queues; the customer API sends. Role exploitation (people's messages); deleting is admin.
import { z } from 'zod';
import { AdminWriteBase, cleanReason, noNul, visibleLength } from './admin.js';

/** WhatsApp's own limit for one text message. */
export const WA_TEXT_MAX = 4096;
export const WA_PAGE_SIZE = 50;

export const WA_DIRECTIONS = ['in', 'bot', 'staff'] as const;
export const WA_KINDS = ['text', 'button', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'contacts', 'reaction', 'company_document', 'other'] as const;
export const WA_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'unknown'] as const;
export const WA_FILE_STATUSES = ['pending', 'stored', 'refused', 'failed', 'expired'] as const;
export const WA_FILE_REASONS = ['type', 'too_big', 'virus', 'gone', 'limit', 'unavailable'] as const;

const Companies = z.array(z.strictObject({ id: z.uuid(), name: z.string() }));
const Contact = { id: z.uuid(), name: z.string().nullable(), phone: z.string().nullable(), companies: Companies };

/** The text of an answer as it is sent: edges cleaned, one visible character at least, 4096 at most. */
export const waTextOk = (s: string): boolean => noNul(s) && cleanReason(s).length <= WA_TEXT_MAX && visibleLength(s) > 0;

/** GET /admin/v1/whatsapp/unread — conversations that wait for a reader (the menu badge). */
export const AdminWaUnreadAnswer = z.strictObject({ unread: z.number().int().min(0) });

/** GET /admin/v1/whatsapp/conversations?filter=&page= — the last message first, 50 a page. */
export const AdminWaListQuery = z.strictObject({
  filter: z.enum(['all', 'unread']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export const AdminWaListAnswer = z.strictObject({
  total: z.number().int().min(0),
  rows: z.array(
    z.strictObject({
      ...Contact,
      lastMessageAt: z.string(),
      unread: z.number().int().min(0),
      preview: z
        .strictObject({ direction: z.enum(WA_DIRECTIONS), kind: z.enum(WA_KINDS), body: z.string().nullable(), status: z.enum(WA_STATUSES).nullable() })
        .nullable(),
    }),
  ),
});

export const AdminWaMessage = z.strictObject({
  id: z.uuid(),
  direction: z.enum(WA_DIRECTIONS),
  kind: z.enum(WA_KINDS),
  /** company_document: 'passed' | 'capture_off' | 'not_kept'; other: 'number_changed' | null; the words of the person otherwise. */
  body: z.string().nullable(),
  status: z.enum(WA_STATUSES).nullable(),
  /** meta_<number>, http_<status>, window_closed, ...: a code, never a text of Meta. */
  errorCode: z.string().nullable(),
  staffName: z.string().nullable(),
  at: z.string(),
  /** With microseconds: sent back to "read". */
  createdAt: z.string(),
  media: z
    .strictObject({
      status: z.enum(WA_FILE_STATUSES),
      reason: z.enum(WA_FILE_REASONS).nullable(),
      mime: z.string().nullable(),
      fileName: z.string().nullable(),
      bytes: z.number().int().nullable(),
    })
    .nullable(),
});

/** GET /admin/v1/whatsapp/conversations/:id?before= — 50 messages, the oldest first (before: a message id). */
export const AdminWaThreadQuery = z.strictObject({ before: z.uuid().optional() });
export const AdminWaThreadAnswer = z.strictObject({
  ...Contact,
  botPaused: z.boolean(),
  /** The incoming message an answer written now is for: sent back with it. null = there is none. */
  answersId: z.uuid().nullable(),
  /** false = the number and the ID of that message are no longer theirs: no answer until they write again. */
  reachable: z.boolean(),
  unread: z.number().int().min(0),
  /** WhatsApp accepts an answer until then; null = no longer. */
  replyUntil: z.string().nullable(),
  older: z.boolean(),
  messages: z.array(AdminWaMessage),
});

/** POST /admin/v1/whatsapp/conversations/:id/read — upTo = createdAt of the last message shown. */
export const AdminWaReadBody = z.strictObject({ upTo: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,6}Z$/) });

/** POST /admin/v1/whatsapp/conversations/:id/reply — answersId: of the conversation as it was on screen; the answer goes to who wrote it. */
export const AdminWaReplyBody = z.strictObject({ clientEventId: z.uuid(), answersId: z.uuid(), text: z.string().max(4 * WA_TEXT_MAX).refine(waTextOk) });
export const AdminWaReplyAnswer = z.strictObject({ data: z.strictObject({ conversationId: z.uuid(), messageId: z.uuid() }) });

/** POST /admin/v1/whatsapp/conversations/:id/bot — paused true = no automatic answer in this conversation. */
export const AdminWaBotBody = z.strictObject({ clientEventId: z.uuid(), paused: z.boolean() });
export const AdminWaBotAnswer = z.strictObject({ data: z.strictObject({ conversationId: z.uuid(), paused: z.boolean() }) });

/** POST /admin/v1/whatsapp/conversations/:id/delete — admin, with a reason: messages and files go for good. */
export const AdminWaDeleteBody = AdminWriteBase;
export const AdminWaDeleteAnswer = z.strictObject({ data: z.strictObject({ conversationId: z.uuid() }) });
