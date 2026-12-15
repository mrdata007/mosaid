// Why « Écrire à Mosaid IA » cannot be used right now: exactly ONE true reason, the first that applies (live test
// 2026-12-14: a company with the switch off read « Budget Mosaid IA du mois atteint » in the panel while Paramètres
// showed nothing used). The figures of text_chat.status never read the switch or the role (db test 1521 + switch),
// so the ranking lives here, not in SQL.
//   1. consent      the owner has not accepted the latest « Données et IA » text (the existing pop-up asks it)
//   2. off          the company's switch is off (owner / admin: a way straight to it)
//   3. role         this person may not write to Mosaid IA (owner and admins only)
//   4. budget       the month's allowance is really used up (the reset day is told)
//   5. unavailable  anything else that stops it now (server feature off, status not readable, no allowance)
// The usage bar shows only with no reason or with 4: never 100 % for 1, 2, 3 or 5.
import type { OpOutput, textChatStatus } from '@erp/contract';

export type TextBlock = 'consent' | 'off' | 'role' | 'budget' | 'unavailable';

export function textBlock({
  status,
  failed,
  aiClosed,
  budgetHit,
}: {
  status: OpOutput<typeof textChatStatus> | undefined;
  /** text_chat.status could not be read (not: still loading). */
  failed: boolean;
  /** The AI wall is closed (useAiGateClosed). */
  aiClosed: boolean;
  /** The server just refused a turn with ai_budget_exceeded (before the refreshed status arrives). */
  budgetHit: boolean;
}): TextBlock | null {
  if (aiClosed) return 'consent';
  if (!status) return failed ? 'unavailable' : null;
  if (!status.available) return 'unavailable';
  if (!status.on) return 'off';
  if (!status.allowed) return 'role';
  if (budgetHit) return 'budget';
  if (status.budgetBlocked) {
    // used up = the server's level says so; a database without the share (pre-1521) keeps the old reading
    return !status.usage || status.usage.level === 'exhausted' ? 'budget' : 'unavailable';
  }
  return null;
}

/** The usage bar is drawn only when it tells the true story: writing works, or the allowance is really used up. */
export function showsUsage(block: TextBlock | null): boolean {
  return block === null || block === 'budget';
}
