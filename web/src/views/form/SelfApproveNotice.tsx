// S2 (2026-12-21): UI-only convenience — when the owner is currently the sole holder of text.check
// (no other active non-shop member with an active role holds text.check), show "Vous êtes le
// vérificateur" and a "Valider maintenant" button right on the company / customer / supplier record
// so he does not have to hunt for the Vérification app. Server-side approval still goes through
// checks.decide / checks.decideCompanyLegal, where app.decide_text_check already lets owners
// self-approve (app._owner_may_self_approve() returns true; 0076:114, 0231), so this neither
// weakens nor strengthens server-side four-eyes. soleChecker is live.
import { checksDecide, checksDecideCompanyLegal, checksWaiting, companyLegalGet, customersGet, meCompany, suppliersGet } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../api/query';
import { grants } from '../../apps/permissions';
import { usePermissions } from '../../shell/context';
import { useToast } from '../states/states';

export type SelfApproveSubject = 'company_legal' | 'customer' | 'supplier';

export interface SelfApproveNoticeProps {
  subjectType: SelfApproveSubject;
  subjectId: string;
  checkStatus: string | null | undefined;
  expectedRev?: number;
}

export function SelfApproveNotice({ subjectType, subjectId, checkStatus, expectedRev }: SelfApproveNoticeProps) {
  const { t } = useTranslation('common');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const toast = useToast();
  const company = useOp(meCompany, {}, { enabled: checkStatus === 'waiting' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allowed = checkStatus === 'waiting'
    && company.data?.isOwner === true
    && company.data?.soleChecker === true
    && grants(granted, ['text.check']);

  if (!allowed) return null;

  async function approve() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const waiting = await client.callOp(checksWaiting, {});
      const check = waiting.find((w) => w.subjectType === subjectType && w.subjectId === subjectId);
      if (!check) {
        setError(t('selfCheck.notFound'));
        return;
      }
      if (subjectType === 'company_legal') {
        await client.callOp(checksDecideCompanyLegal, {
          checkId: check.id,
          approve: true,
          note: null,
          ...(expectedRev !== undefined ? { expectedRev } : {}),
        });
      } else {
        await client.callOp(checksDecide, { checkId: check.id, approve: true, note: null });
      }
      const refreshOps = [companyLegalGet.name, customersGet.name, suppliersGet.name, checksWaiting.name, meCompany.name];
      await Promise.all([
        refreshAfterWrite(queryClient, 'document'),
        ...refreshOps.map((name) => queryClient.invalidateQueries({ queryKey: [name] })),
      ]);
      toast.success(t('selfCheck.done'));
    } catch (e) {
      const code = e instanceof ApiFailure ? e.code : 'network';
      if (code === 'forbidden_role') setError(t('selfCheck.forbidden'));
      else if (code === 'stale') setError(t('selfCheck.stale'));
      else if (code === 'pin_required') setError(t('selfCheck.pinCancelled'));
      else setError(t('selfCheck.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="o-form-banner o-form-banner--row" role="status" data-tone="info" data-testid="self-approve-notice">
      <span>{t(subjectType === 'company_legal' ? 'selfCheck.introPin' : 'selfCheck.intro')}</span>
      <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void approve()}>
        {t('selfCheck.action')}
      </button>
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
