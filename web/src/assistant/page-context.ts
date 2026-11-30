// The screen the user is looking at, sent with each text-chat question so "cette facture" / "ce client"
// can be answered (contract TextChatPage). Route ids ONLY, and only for a known screen (TEXT_CHAT_PAGES):
// never page text, DOM, field values or a title. The server names the screen itself and reads the record
// with the caller's own rights.
import { isTextChatPage } from '@erp/contract';

export interface AssistantPage {
  app: string;
  action: string;
  recordId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** /a/<app>/<action>[/<uuid>] of a known screen -> { app, action, recordId? }; anything else -> undefined. */
export function pageContext(pathname: string): AssistantPage | undefined {
  const parts = pathname.split('?')[0]!.split('/').filter(Boolean);
  if (parts[0] !== 'a' || parts.length < 3) return undefined;
  const app = parts[1]!;
  const action = parts[2]!;
  if (!isTextChatPage(app, action)) return undefined;
  const page: AssistantPage = { app, action };
  const rec = parts[3];
  if (rec && UUID.test(rec)) page.recordId = rec.toLowerCase();
  return page;
}
