// W5-7 (W5-7f): Drive document inspector box — "Partager avec le client".
// Allows portal.manage holders to share a non-RH Drive document with a specific customer's portal,
// or revoke existing shares. The database refuses RH/identity documents (forbidden_role).
import {
  customersList,
  meCompany,
  portalShareDocument,
  portalSharedDocumentsList,
  portalUnshareDocument,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { useToast } from '../../views/states/states';

const CUSTOMERS_QUERY = {
  filters: ['active'] as ('active' | 'archived' | 'companies' | 'individuals')[],
  groupBy: null,
  groupKey: null,
  search: null,
  sort: { field: 'name' as const, dir: 'asc' as const },
  offset: 0,
  limit: 100,
};

export function PortalShareBox({ docId }: { docId: string }) {
  const { t } = useTranslation('documents');
  const toast = useToast();
  const qc = useQueryClient();

  const company = useOp(meCompany, {});
  const shares = useOp(portalSharedDocumentsList, { driveDocumentId: docId });
  const customers = useOp(customersList, CUSTOMERS_QUERY, { enabled: company.data?.customerPortal === true });
  const shareMut = useOpMutation(portalShareDocument);
  const unshareMut = useOpMutation(portalUnshareDocument);

  const [customerId, setCustomerId] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (company.isPending || !company.data?.customerPortal) return null;

  const currentShares = shares.data ?? [];
  const sharedIds = new Set(currentShares.map((s) => s.customerId));
  const options = (customers.data?.rows ?? []).filter((c) => !sharedIds.has(c.id));

  function onShare() {
    if (!customerId) return;
    setErrorMsg(null);
    shareMut.mutate(
      { customerId, driveDocumentId: docId },
      {
        onSuccess: () => {
          setCustomerId('');
          toast.success(t('portalShare.done'));
          void qc.invalidateQueries({ queryKey: opKey(portalSharedDocumentsList, { driveDocumentId: docId }) });
        },
        onError: (err) => {
          const code = err instanceof ApiFailure ? err.code : '';
          if (code === 'forbidden_role') setErrorMsg(t('portalShare.rhBlocked'));
          else if (code === 'portal_disabled') setErrorMsg(t('portalShare.disabled'));
          else setErrorMsg(t('portalShare.error'));
        },
      },
    );
  }

  function onUnshare(shareId: string) {
    setErrorMsg(null);
    unshareMut.mutate(
      { shareId },
      {
        onSuccess: () => {
          toast.success(t('portalShare.removed'));
          void qc.invalidateQueries({ queryKey: opKey(portalSharedDocumentsList, { driveDocumentId: docId }) });
        },
        onError: () => setErrorMsg(t('portalShare.error')),
      },
    );
  }

  return (
    <section className="o-docs__section" aria-label={t('portalShare.title')}>
      <h3 className="o-docs__section-title">{t('portalShare.title')}</h3>
      <p className="o-docs__muted">{t('portalShare.help')}</p>

      {currentShares.length === 0 ? (
        <p className="o-docs__muted">{t('portalShare.none')}</p>
      ) : (
        <div>
          <p className="o-docs__row-label">{t('portalShare.sharedWith')}</p>
          {currentShares.map((s) => (
            <div key={s.id} className="o-docs__row">
              <span className="o-docs__row-value">{s.customerName}</span>
              <button
                type="button"
                className="o-btn o-btn--link o-docs__inline-btn"
                disabled={unshareMut.isPending}
                onClick={() => onUnshare(s.id)}
              >
                {t('portalShare.unshareBtn')}
              </button>
            </div>
          ))}
        </div>
      )}

      {options.length > 0 && (
        <div className="o-docs__actions">
          <select
            aria-label={t('portalShare.chooseCustomer')}
            className="o-docs__select"
            value={customerId}
            disabled={shareMut.isPending}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">{t('portalShare.chooseCustomer')}</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="o-btn o-btn--secondary"
            disabled={!customerId || shareMut.isPending}
            onClick={onShare}
          >
            {t('portalShare.shareBtn')}
          </button>
        </div>
      )}

      {errorMsg && (
        <p className="o-docs__refusal" role="alert">
          {errorMsg}
        </p>
      )}
    </section>
  );
}
