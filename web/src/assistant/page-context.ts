// The screen the user is looking at, sent with each text-chat question so "cette facture" / "ce client"
// can be answered (contract TextChatPage). Route ids ONLY, and only for a known screen (TEXT_CHAT_PAGES):
// never page text, DOM, field values or a title. The server names the screen itself and reads the record
// with the caller's own rights.
import { isTextChatPage } from '@erp/contract';
import { APPS, type ActionDef } from '../apps/registry';

export interface AssistantPage {
  app: string;
  action: string;
  recordId?: string;
}

/** A payroll right (payroll.view, payroll.prepare ...): a screen gated by one shows pay. */
const isPayCode = (code: string) => code.startsWith('payroll.');
const anyPay = (codes: readonly string[] | undefined) => (codes ?? []).some(isPayCode);

/** The apps whose own rights are payroll rights (every screen of theirs shows pay), from the registry. */
export const PAY_APPS: ReadonlySet<string> = new Set(APPS.filter((a) => anyPay(a.needs) || anyPay(a.anyOf)).map((a) => a.id));

/** 1400: the Calculateur de devis shows costs, margins and rates (architecture D9 / 6): its screens are never named either. */
export const COST_APPS: ReadonlySet<string> = new Set(APPS.filter((a) => [...a.needs, ...(a.anyOf ?? [])].some((c) => c.startsWith('calc.'))).map((a) => a.id));

/**
 * True when the screen shows or hosts pay (spec 2026-11-30 §5.2: payroll data never goes to an AI model), derived
 * from the registry: an app gated by a payroll right, an action gated by one, or an action whose record form has a
 * tab gated by one (ActionDef.tabNeeds, e.g. Employés › Paie). Fail closed: an action the registry does not know,
 * in an app that hosts any pay screen, counts as pay. Such a screen is never named to the assistant, even if a
 * later contract change listed it in TEXT_CHAT_PAGES.
 */
export function isPayScreen(appId: string, actionId: string): boolean {
  if (PAY_APPS.has(appId)) return true;
  const app = APPS.find((a) => a.id === appId);
  if (!app) return false;
  const pay = (x: ActionDef) => anyPay(x.needs) || anyPay(x.anyOf) || anyPay(x.tabNeeds);
  const action = Object.hasOwn(app.actions, actionId) ? app.actions[actionId] : undefined;
  return action ? pay(action) : Object.values(app.actions).some(pay);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** /a/<app>/<action>[/<uuid>] of a known screen -> { app, action, recordId? }; anything else -> undefined. */
export function pageContext(pathname: string): AssistantPage | undefined {
  const parts = pathname.split('?')[0]!.split('/').filter(Boolean);
  if (parts[0] !== 'a' || parts.length < 3) return undefined;
  const app = parts[1]!;
  const action = parts[2]!;
  if (isPayScreen(app, action) || COST_APPS.has(app)) return undefined;
  if (!isTextChatPage(app, action)) return undefined;
  const page: AssistantPage = { app, action };
  const rec = parts[3];
  if (rec && UUID.test(rec)) page.recordId = rec.toLowerCase();
  return page;
}
