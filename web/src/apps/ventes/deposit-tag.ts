// 1568: the one "Facture d'acompte" tag of the invoice lists (Ventes › Factures clients, Comptabilité › Factures),
// drawn only on a deposit invoice (invoices.list isDeposit); an ordinary invoice shows nothing there.
import type { Status } from '../../mosaid/Shape';
import type { BadgeTone } from '../../views/list/types';
import type { LabelKey } from '../registry';

export const DEPOSIT_TAG: { tone: BadgeTone; s: Status; labelKey: LabelKey } = { tone: 'info', s: 'info', labelKey: 'ventes:factureForm.depositSubtitle' as LabelKey };
