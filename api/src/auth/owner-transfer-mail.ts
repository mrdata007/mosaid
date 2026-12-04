// 1086 (lead 2026-12-03): one security e-mail to the owner who gives up the company, when the transfer
// is requested (from his own session) and when the new owner accepts it. Sent through the existing code
// sender (the owner-recovery e-mail provider), French and Arabic in one message, no code, no link, no name.
// The address comes from app.owner_transfer_mail_to (verified e-mail only, once per event, right caller
// only) and is never logged nor returned to the browser. No sender, no e-mail channel or no verified
// address: nothing is sent and the op's answer is unchanged.
import type { MailLang } from '../mail/templates.js';
import { runOp, type ExecDeps } from '../executor.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { senderChannels, type RecoverySender } from './recovery.js';

export type OwnerTransferMailEvent = 'requested' | 'transferred';

/** The op whose success triggers an e-mail, and the event it sends; null for every other op. */
export function ownerTransferMailEvent(opName: string): OwnerTransferMailEvent | null {
  if (opName === 'company.owner_transfer_request') return 'requested';
  if (opName === 'company.owner_transfer_confirm') return 'transferred';
  return null;
}

/** The transfer id of a successful request (its answer) or confirm (its input). */
export function ownerTransferMailId(event: OwnerTransferMailEvent, input: unknown, answer: unknown): string | null {
  const v = event === 'requested' ? (answer as { id?: unknown } | null)?.id : (input as { transferId?: unknown } | null)?.transferId;
  return typeof v === 'string' ? v : null;
}

/**
 * Claims the address (awaited: one short transaction as the caller), then hands the message to the sender
 * without waiting for the provider. Never throws: a failure is reported through `onError` with a fixed
 * code only.
 */
export async function sendOwnerTransferMail(
  deps: ExecDeps,
  sender: RecoverySender | null,
  token: string,
  event: OwnerTransferMailEvent,
  transferId: string,
  lang: MailLang,
  onError: (code: string) => void,
): Promise<void> {
  if (!sender || !senderChannels(sender).email) return;
  const entry = INTERNAL_REGISTRY.get('company.owner_transfer_mail_to');
  if (!entry) return onError('owner_transfer_mail_missing_op');
  let to: string | null;
  try {
    to = (await runOp(deps, entry, token, { transferId, event })) as string | null;
  } catch {
    return onError('owner_transfer_mail_claim_failed');
  }
  if (!to) return;
  const purpose = event === 'requested' ? 'owner_transfer_requested' : 'owner_transferred';
  void sender.send({ channel: 'email', to, code: '', lang, purpose }).catch(() => onError('owner_transfer_mail_send_failed'));
}
