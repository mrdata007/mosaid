// quotes.confirm and quotes.cancel (plan W10b-7, W-D4b §5) live on the API branch (feature/plan-4b-api
// bd5fc82, migration 0049) and are not merged into this branch yet. Their contract shape is copied here
// (same names, same input / output) so the form can be built against it, behind one flag:
//   VITE_QUOTE_CONFIRM_CANCEL=1  -> Confirmer on a draft and Annuler are live.
//   unset (default)              -> they are stubs (drawn in the replica build only, never faked).
// When the API branch merges: import quotesConfirm / quotesCancel from '@erp/contract', delete this file's
// two definitions and the flag (Confirmer and Annuler then always live). The browser never chains
// quotes.send + quotes.accept to fake Confirmer on a draft.
import { defineOp, z } from '@erp/contract';

export function quoteConfirmCancelLive(): boolean {
  return import.meta.env.VITE_QUOTE_CONFIRM_CANCEL === '1';
}

const Id = z.uuid();

/** sales.manage. draft OR sent -> accepted + sales order in one transaction. 409 already_decided when decided. */
export const quotesConfirm = defineOp({ name: 'quotes.confirm', input: z.strictObject({ quoteId: Id }), output: z.strictObject({ orderId: Id }) });

/** sales.manage. draft or sent -> cancelled. 409 already_decided otherwise. */
export const quotesCancel = defineOp({ name: 'quotes.cancel', input: z.strictObject({ quoteId: Id }), output: z.strictObject({ ok: z.literal(true) }) });
