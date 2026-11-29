// The screen the user is looking at, sent with each text-chat question so "cette facture" / "ce client"
// can be answered (contract TextChatPage). Route ids and the screen title ONLY: never page text, DOM or
// field values. The server reads the record itself with the caller's own rights.
import type { AppDef } from '../apps/registry';
import { findAction } from '../apps/registry';

export interface AssistantPage {
  app: string;
  action: string;
  recordId?: string;
  title?: string;
}

const SEGMENT = /^[a-z][a-z0-9-]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_DROP = /[^\p{L}\p{M}\p{N} '’.,()/&-]+/gu;

/** A title the contract accepts (letters, digits, simple punctuation, 80 chars), or undefined. */
export function safeTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const t = raw.replace(TITLE_DROP, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  return t === '' ? undefined : t;
}

/**
 * /a/<app>/<action>[/<uuid>] -> { app, action, recordId?, title? }; anything else (home, login...) -> undefined.
 * `translate` resolves the registry's title key in the user's language and returns undefined when missing.
 */
export function pageContext(
  pathname: string,
  apps: readonly AppDef[],
  translate: (key: string) => string | undefined,
): AssistantPage | undefined {
  const parts = pathname.split('?')[0]!.split('/').filter(Boolean);
  if (parts[0] !== 'a' || parts.length < 3) return undefined;
  const app = parts[1]!;
  const action = parts[2]!;
  if (!SEGMENT.test(app) || !SEGMENT.test(action)) return undefined;
  const page: AssistantPage = { app, action };
  const rec = parts[3];
  if (rec && UUID.test(rec)) page.recordId = rec.toLowerCase();
  const found = findAction(apps, app, action);
  const title = safeTitle(found ? translate(found.action.titleKey) : undefined);
  if (title) page.title = title;
  return page;
}
