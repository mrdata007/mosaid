import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite, useApiClient } from '../../../api/query';
import { useSession } from '../../../auth/session';
import { useLabel } from '../../../shell/context';
import { useToast } from '../../../views/states/states';
import type { LabelKey } from '../../registry';

export const closeKey = (s: string) => `compta:close.${s}` as LabelKey;

export function messageKey(error: unknown): LabelKey | undefined {
  if (!(error instanceof ApiFailure)) return;
  switch (error.code) {
    case 'period_locked': case 'year_closed': case 'ledger_mismatch': case 'ledger_not_live': case 'vat_review_changed':
    case 'account_not_postable': case 'control_account': case 'unbalanced_entry':
    case 'ledger_cli_required': case 'basis_conflict': case 'supplier_discount_activation_blocked': case 'test_company_ledger_disabled':
      return `compta:ledgerErrors.${error.code}` as LabelKey;
    case 'invalid_date': case 'invalid_transition': case 'document_linked': case 'already_decided':
      return closeKey(error.code);
    default: return;
  }
}

/** Keep one event id over transport retries of identical input. Never reuse one for a changed reason or period. */
export function useLedgerCommand() {
  const session = useSession();
  const query = useQueryClient();
  const client = useApiClient();
  const toast = useToast();
  const label = useLabel();
  const event = useRef<{ key: string; id: string } | null>(null);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(key: string, success: LabelKey, call: (id: string) => Promise<unknown>, requirePin = false) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      if (requirePin && !(await session.requestStepUp())) return;
      if (event.current?.key !== key) event.current = { key, id: crypto.randomUUID() };
      await call(event.current.id);
      event.current = null;
      toast.success(label(success));
      await refreshAfterWrite(query);
    } catch (e) {
      setError(e);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error, client, clearError: () => setError(null) };
}
