// A read-only company (plan.status): the API refuses every write, so the shared screens grey what writes and say why.
import { useTranslation } from 'react-i18next';
import { usePlan } from '../plan/context';
import type { FormAction } from './form/types';
import './read-only.css';

export function useReadOnly(): boolean {
  return usePlan()?.access === 'read_only';
}

/** Actions that only read stay open: PDF, preview, print (ids "print...") and those marked `reads`; so do the writes the server still allows (`readOnlyAllowed`). */
export function writes<R>(a: FormAction<R>): boolean {
  return !(a.pdf || a.reads || a.readOnlyAllowed || a.opens === 'preview' || a.id.startsWith('print'));
}

export function ReadOnlyNote() {
  const { t } = useTranslation('views');
  return <p className="o-read-only-note">{t('readOnlyNote')}</p>;
}
