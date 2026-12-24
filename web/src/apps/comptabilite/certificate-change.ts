// Replacing the date of a tax certificate needs a reason (server: arf_change_reason_required): the same rule on the supplier
// form and on the company form.
import type { Option } from '../../views/form/types';

export type CertificateChange = 'renewal' | 'correction';
export interface CertificateDates {
  /** The date saved now, the date typed, and whether one was recorded before (also when it was cleared since). */
  saved: string | null;
  typed: string | null;
  wasRecorded: boolean;
}

export const renewalPossible = (c: CertificateDates): boolean => c.typed !== null && (c.saved === null || c.typed > c.saved);
export const changeNeeded = (c: CertificateDates): boolean => c.typed !== c.saved && (c.saved !== null || c.wasRecorded);
/** True while the reason is missing, or is a renewal that is not one. */
export const changeMissing = (c: CertificateDates, change: CertificateChange | null): boolean =>
  (changeNeeded(c) && !change) || (change === 'renewal' && !renewalPossible(c));
export const asChange = (value: unknown): CertificateChange | null => (value === 'renewal' || value === 'correction' ? value : null);
/** The reasons offered, in the words of the form that asks. */
export const changeOptions = (c: CertificateDates, label: (value: CertificateChange) => string): Option[] =>
  (renewalPossible(c) ? (['renewal', 'correction'] as const) : (['correction'] as const)).map((value) => ({ value, label: label(value) }));
