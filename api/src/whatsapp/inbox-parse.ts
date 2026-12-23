// What a signed Meta webhook says, for the back-office WhatsApp inbox (1612): every message of every type, the "changed
// number" events and the delivery statuses. Pure: no database, no log. Nothing here is trusted beyond its shape: a type
// we do not know becomes one line without content ('other'), never an error (a refused payload would come back for days).
// A sender may come without a phone number: only his WhatsApp user ID (from_user_id) is always there.
import { isPotentialVerifyCodeText } from './sales-bot.js';
import { extractVerificationCode, hideLinkCodes, isLinkCodeMessage, normalizeWaPhoneE164, normalizeWaUserId, timingSafeEqualStrings } from './wa-text.js';

export type InboxKind = 'text' | 'button' | 'image' | 'document' | 'audio' | 'video' | 'sticker' | 'location' | 'contacts' | 'reaction' | 'other';

export interface InboxMessage {
  type: 'message';
  providerMessageId: string;
  phone: string | null;
  userId: string | null;
  profileName: string | null;
  kind: InboxKind;
  body: string | null;
  /** What the sales bot reads: the text, or the id of the button / list row tapped. null = nothing for the bot. */
  botInput: string | null;
  /** Meta's time, as sent (seconds) and as ISO text. */
  timestamp: string | null;
  at: string | null;
  mediaId: string | null;
  fileName: string | null;
  /** A document that is not announced as an image (the capture path files it as an invoice). */
  pdfHint: boolean;
}

export interface InboxIdentityChange {
  type: 'identity';
  providerMessageId: string;
  oldPhone: string | null;
  oldUserId: string | null;
  newPhone: string | null;
  newUserId: string | null;
  at: string | null;
}

export interface InboxStatus {
  /** Our own message id, given with the send request; null when Meta does not send it back. */
  messageId: string | null;
  providerMessageId: string | null;
  status: string;
  errorCode: string | null;
}

export interface ParsedInbox {
  events: (InboxMessage | InboxIdentityChange)[];
  statuses: InboxStatus[];
  /** Messages with no usable id or sender (counted, never detailed). */
  skipped: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => x !== null && typeof x === 'object') : []);
const MSG_ID_RE = /^[^\s\x00-\x1f]{1,256}$/;
const MAX_BODY = 4096;

/** Without the lone halves of a surrogate pair (a cut emoji). */
const wellFormed = (s: string): string => s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');

/** Text Postgres can store: no NUL or other control character (new line and tab stay), no half surrogate pair. */
function str(v: unknown, max = MAX_BODY): string {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return wellFormed(s.slice(0, max));
}
const orNull = (s: string): string | null => (s.length > 0 ? s : null);

function timestampOf(v: unknown): { raw: string | null; at: string | null } {
  const raw = typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(Math.trunc(v)) : null;
  const n = raw !== null && /^[0-9]{1,11}$/.test(raw) ? Number(raw) : 0;
  return { raw, at: n > 0 ? new Date(n * 1000).toISOString() : null };
}

function locationText(l: Obj): string | null {
  const n = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
  const [lat, lng] = [n(l.latitude), n(l.longitude)];
  return orNull([lat && lng ? `${lat},${lng}` : '', str(l.name, 300), str(l.address, 600)].filter(Boolean).join(' '));
}

function contactsText(v: unknown): string | null {
  const lines = list(v).map((c) => {
    const name = str(obj(c.name).formatted_name, 120);
    const phones = list(c.phones).map((p) => str(p.phone, 40)).filter(Boolean).slice(0, 5).join(', ');
    return [name, phones].filter(Boolean).join(' : ');
  });
  return orNull(wellFormed(lines.filter(Boolean).join('\n').slice(0, MAX_BODY)));
}

type Content = Pick<InboxMessage, 'kind' | 'body' | 'botInput' | 'mediaId' | 'fileName' | 'pdfHint'>;

function contentOf(m: Obj): Content {
  const none = { body: null, botInput: null, mediaId: null, fileName: null, pdfHint: false };
  const media = (kind: 'image' | 'document' | 'audio', o: Obj): Content => ({
    ...none,
    kind,
    body: orNull(str(o.caption, 2000)),
    mediaId: orNull(str(o.id, 300)),
    fileName: kind === 'document' ? orNull(str(o.filename, 300)) : null,
    pdfHint: kind === 'document' && !(typeof o.mime_type === 'string' && o.mime_type.trim().toLowerCase().startsWith('image/')),
  });
  switch (m.type) {
    case 'text': {
      const body = str(obj(m.text).body);
      return body ? { ...none, kind: 'text', body, botInput: body } : { ...none, kind: 'other' };
    }
    case 'interactive': {
      const i = obj(m.interactive);
      const r = obj(i.button_reply ?? i.list_reply);
      const id = str(r.id, 300);
      const title = str(r.title, 300) || id;
      return title ? { ...none, kind: 'button', body: title, botInput: id.length > 0 && id.length <= 200 ? id : null } : { ...none, kind: 'other' };
    }
    case 'button': {
      const b = obj(m.button);
      const text = str(b.text, 300) || str(b.payload, 300);
      return text ? { ...none, kind: 'button', body: text, botInput: str(b.payload, 200) || text } : { ...none, kind: 'other' };
    }
    case 'image':
      return media('image', obj(m.image));
    case 'document':
      return media('document', obj(m.document));
    case 'audio':
      return media('audio', obj(m.audio));
    case 'video':
      return { ...none, kind: 'video', body: orNull(str(obj(m.video).caption, 2000)) };
    case 'sticker':
      return { ...none, kind: 'sticker' };
    case 'location':
      return { ...none, kind: 'location', body: locationText(obj(m.location)) };
    case 'contacts':
      return { ...none, kind: 'contacts', body: contactsText(m.contacts) };
    case 'reaction':
      return { ...none, kind: 'reaction', body: orNull(str(obj(m.reaction).emoji, 40)) };
    default:
      return { ...none, kind: 'other' };
  }
}

/** The contact card of a message's sender: by number, by user ID, or the only one of the change. */
function contactOf(contacts: Obj[], from: string | null, userId: string | null): Obj {
  return (
    contacts.find((c) => (from !== null && normalizeWaPhoneE164(c.wa_id) === from) || (userId !== null && normalizeWaUserId(c.user_id) === userId)) ??
    (contacts.length === 1 ? (contacts[0] as Obj) : {})
  );
}

const STATUSES = new Set(['sent', 'delivered', 'read', 'played', 'failed']);
const OUR_ID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** null = a status that means nothing here. */
function statusOf(s: Obj): InboxStatus | null {
  const status = typeof s.status === 'string' ? s.status : '';
  if (!STATUSES.has(status)) return null;
  const code = obj(list(s.errors)[0]).code;
  return {
    messageId: typeof s.biz_opaque_callback_data === 'string' && OUR_ID_RE.test(s.biz_opaque_callback_data) ? s.biz_opaque_callback_data : null,
    providerMessageId: typeof s.id === 'string' && MSG_ID_RE.test(s.id) ? s.id : null,
    status,
    errorCode: (typeof code === 'number' || typeof code === 'string') && /^[0-9]{1,10}$/.test(String(code)) ? `meta_${code}` : null,
  };
}

/** Changes of another phone_number_id are ignored, as in the capture path. A message that IS a link code is left out. */
export function parseInbox(payload: unknown, expectedPhoneNumberId?: string): ParsedInbox {
  const out: ParsedInbox = { events: [], statuses: [], skipped: 0 };
  const wanted = expectedPhoneNumberId?.trim() || null;
  for (const entry of list(obj(payload).entry)) {
    for (const change of list(entry.changes)) {
      if (change.field !== 'messages') continue;
      const value = obj(change.value);
      if (wanted !== null) {
        const id = obj(value.metadata).phone_number_id;
        if (typeof id !== 'string' || !timingSafeEqualStrings(id.trim(), wanted)) continue;
      }
      const contacts = list(value.contacts);
      for (const m of list(value.messages)) {
        const id = typeof m.id === 'string' ? m.id.trim() : '';
        let phone = normalizeWaPhoneE164(m.from);
        let userId = normalizeWaUserId(m.from_user_id);
        const ts = timestampOf(m.timestamp);
        if (!MSG_ID_RE.test(id)) {
          out.skipped++;
          continue;
        }
        if (m.type === 'system') {
          // from = the old number, system.wa_id = the new one; each is left out when it cannot be shared
          const s = obj(m.system);
          if (s.type !== 'user_changed_number' && s.type !== 'user_changed_user_id') {
            out.skipped++;
            continue;
          }
          out.events.push({
            type: 'identity',
            providerMessageId: id,
            oldPhone: phone,
            oldUserId: normalizeWaUserId(s.previous_user_id),
            newPhone: normalizeWaPhoneE164(s.wa_id),
            newUserId: normalizeWaUserId(s.user_id),
            at: ts.at,
          });
          continue;
        }
        const card = contactOf(contacts, phone, userId);
        phone ??= normalizeWaPhoneE164(card.wa_id);
        userId ??= normalizeWaUserId(card.user_id);
        if (phone === null && userId === null) {
          out.skipped++;
          continue;
        }
        const content = contentOf(m);
        if (content.kind === 'text' && content.body !== null && isLinkCodeMessage(content.body)) continue;
        if (content.body !== null && content.kind !== 'reaction') {
          // the bot stays silent on what may be a code, by its own rule; what is stored loses a real code only
          const text = hideLinkCodes(content.body);
          if (text !== content.body || isPotentialVerifyCodeText(content.body) || extractVerificationCode(content.botInput) !== null) content.botInput = null;
          content.body = text;
        }
        out.events.push({
          type: 'message',
          providerMessageId: id,
          phone,
          userId,
          profileName: orNull(hideLinkCodes(str(obj(card.profile).name, 300))),
          timestamp: ts.raw,
          at: ts.at,
          ...content,
          fileName: content.fileName === null ? null : hideLinkCodes(content.fileName),
        });
      }
      for (const s of list(value.statuses)) {
        const st = statusOf(s);
        if (st) out.statuses.push(st);
      }
    }
  }
  return out;
}
