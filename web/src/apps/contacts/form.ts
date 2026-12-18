// Contacts › the partner form's field messages (G10, 2026-11-30). The form is the Ventes / Comptabilité one (screens.ts);
// this adds, around it and without a second copy of its fields:
//  - Téléphone: the contract's phone rule (partnerPhoneProblem, the zod the server parses), said under the field and
//    blocking the save while the typed value breaks it. A saved value left unchanged is never checked (the form sends
//    changed keys only), so an old free-text phone does not block another edit.
//  - ICE / IF / RC / patente: ONE message. The line under the field already says why in plain words ("L'ICE doit avoir
//    15 chiffres."); the save stays blocked, without the second generic "Nombre invalide" under it.
//  - a refusal of the input (invalid_input) said in words instead of the generic sentence.
// The blocking keys end in "!" (no field has that id): the form refuses to save, and the only text is the line under
// the field. (A field-level "error text" hook in views/form would let these lines turn red: reported to the G7 lane.)
import { LEGAL_ID_KINDS, partnerPhoneProblem } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { i18n } from '../../i18n';
import type { FieldDef, FormDef } from '../../views/form/types';

type Validate<R, D> = FormDef<R, D>['validate'];
type FieldErrors<R, D> = ReturnType<Validate<R, D>>;

/** The draft keys this wrapper reads (the customer and supplier drafts both have them). */
export interface PartnerFieldsDraft {
  phone: string;
}

/** The saved phone of the record, '' for a new one. */
const savedPhone = (rec: unknown): string => {
  const p = rec !== null && typeof rec === 'object' && 'phone' in rec ? (rec as { phone: unknown }).phone : null;
  return typeof p === 'string' ? p : '';
};

/** The phone typed and changed from the saved one breaks the rule: the sentence under the field; else null. */
export function phoneFieldError(typed: string, rec: unknown): string | null {
  if (typed.trim() === savedPhone(rec).trim()) return null;
  return partnerPhoneProblem(typed) === null ? null : i18n.t('fieldErrors.phone', { ns: 'contacts' });
}

/** A blocking key that no field draws (the field's own line says why). */
export const blockKey = (field: string) => `${field}!`;

/** The form's errors with the legal ids' generic "Nombre invalide" moved to blocking keys, and the phone rule added. */
export function partnerFieldErrors<R, D extends PartnerFieldsDraft>(base: FieldErrors<R, D>, d: D, rec: R | null): FieldErrors<R, D> {
  const e = { ...base };
  for (const k of LEGAL_ID_KINDS) {
    if (e[k] === 'invalidNumber') {
      delete e[k];
      e[blockKey(k)] = 'invalidNumber';
    }
  }
  if (phoneFieldError(d.phone, rec) !== null) e[blockKey('phone')] = 'invalidNumber';
  return e;
}

/** The partner form of Contacts: the given form with the field messages above. */
export function withPartnerFieldMessages<R, D extends PartnerFieldsDraft, L = unknown>(def: FormDef<R, D, L>): FormDef<R, D, L> {
  const phoneHint = (field: FieldDef<D, R>): FieldDef<D, R> => {
    if (field.id !== 'phone') return field;
    const own = field.useHint;
    // the field's own hook runs on every render (hooks rule); the phone sentence comes first
    return {
      ...field,
      // the phone's refusal stays written under the field (not behind the "i")
      hintAlways: true,
      useHint: (d, rec) => {
        const other = own ? own(d, rec) : null;
        return phoneFieldError(d.phone, rec) ?? other;
      },
    };
  };
  return {
    ...def,
    wrapTitle: true,
    groupLabels: ['contacts:directory.identity', 'contacts:directory.terms'],
    left: def.left.map(phoneHint),
    right: def.right.map(phoneHint),
    validate: (d, rec) => partnerFieldErrors<R, D>(def.validate(d, rec), d, rec),
    saveErrorText: (e) => def.saveErrorText?.(e) ?? (e instanceof ApiFailure && e.code === 'invalid_input' ? i18n.t('fieldErrors.invalidInput', { ns: 'contacts' }) : null),
  };
}
