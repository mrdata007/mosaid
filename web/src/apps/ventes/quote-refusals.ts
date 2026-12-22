// What the server refuses on a quote, in the words of the quote. Two places need them: its own buttons (devis.form.ts: Confirmer,
// Marquer comme envoyé) and « Envoyer par e-mail » (send-document.tsx), which numbers and marks a draft as sent before the mail leaves.
// Every other refusal keeps the shared sentence of views/states (a closed project, a VAT rate no longer active…).
import type { FailureCode } from '../../api/errors';
import type { LabelKey } from '../registry';

export const QUOTE_REFUSALS: Partial<Record<FailureCode, LabelKey>> = {
  empty_document: 'ventes:devisForm.errors.empty_document',
  vat_rate_retired: 'ventes:devisForm.errors.vat_rate_retired',
};
