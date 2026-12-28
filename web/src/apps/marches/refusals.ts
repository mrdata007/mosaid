// The sentences of each window that differ from the general ones (marches:errors.*). The general sentences name no
// document, so a window that has none for a code still says something true.
import type { LabelKey } from '../registry';

const e = (k: string) => `marches:errors.${k}` as LabelKey;
type Keys = Partial<Record<string, LabelKey>>;

// ---- tenders ------------------------------------------------------------------------------------------
export const TENDER: Keys = { already_decided: e('tender_decided'), duplicate_document: e('tender_duplicate') };
export const NEW_TENDER: Keys = { ...TENDER, invalid_date: e('deadline_future') };
export const DEPOSIT: Keys = { ...TENDER, invalid_date: e('deposit_date'), check_required: e('tender_check') };
export const LOTS: Keys = { ...TENDER, document_linked: e('lot_linked') };
export const TEMPLATE: Keys = { code_taken: e('name_taken') };

// ---- contracts ----------------------------------------------------------------------------------------
const CONTRACT: Keys = { already_decided: e('contract_closed') };
export const CONTRACT_WINDOWS = {
  create: { invalid_event: e('invalid_event_contract'), duplicate_document: e('contract_number_taken'), invalid_date: e('invalid_date_contract'), invalid_transition: e('tender_not_won') },
  terminate: { ...CONTRACT, invalid_transition: e('terminate_state') },
  serviceOrder: { ...CONTRACT, invalid_date: e('contract_step_date') },
  reception: { ...CONTRACT, invalid_date: e('contract_step_date'), invalid_transition: e('provisional_first') },
  newAttachement: { ...CONTRACT, invalid_date: e('period_order') },
  attachement: { already_decided: e('attachement_locked'), invalid_date: e('period_order') },
  newDecompte: {
    ...CONTRACT,
    invalid_date: e('decompte_period'),
    invalid_transition: 'marches:dec.notNow' as LabelKey,
    vat_rate_retired: e('decompteVatRetired'),
  },
  decompte: { already_decided: e('decompte_locked'), invalid_date: e('decompte_period') },
  approved: { invalid_date: e('approval_date'), invalid_transition: e('approval_state') },
  clock: { invalid_date: e('clock_date'), invalid_transition: e('clock_state') },
  amendment: { already_decided: e('amendment_locked') },
  guarantee: {
    already_decided: e('contract_guarantee_decided'),
    duplicate_document: e('contract_guarantee_duplicate'),
    invalid_amount: e('contract_guarantee_amount'),
    invalid_date: e('invalid_date_issued'),
    invalid_event: e('activate_missing'),
  },
} satisfies Record<string, Keys>;
