// W5-7 (W5-7f): Drive document inspector box — "Partager avec le client".
// Allows portal.manage holders to share a non-RH Drive document with a specific customer's portal,
// or revoke existing shares. The database refuses RH/identity documents (forbidden_role).
import {
  LIST_MAX,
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
import { usePermissions } from '../../shell/context';
import { useToast } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';

const CUSTOMERS_QUERY = {
  filters: ['active'] as ('active' | 'archived' | 'companies' | 'individuals')[],
  groupBy: null,
  groupKey: null,
  sort: { field: 'name' as const, dir: 'asc' as const },
  limit: LIST_MAX,
};

export function PortalShareBox({ docId }: { docId: string }) {
  const { t } = useTranslation('documents');
  const toast = useToast();
  const qc = useQueryClient();

  const company = useOp(meCompany, {});
  const enabled = company.data?.customerPortal === true;
  const canList = usePermissions().has('partners.view');
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const shares = useOp(portalSharedDocumentsList, { driveDocumentId: docId }, { enabled });
  const customers = useOp(customersList, {
    ...CUSTOMERS_QUERY, offset, search: text.trim() ? { field: 'all', text: text.trim() } : null,
  }, { enabled: enabled && canList });
  const shareMut = useOpMutation(portalShareDocument);
  const unshareMut = useOpMutation(portalUnshareDocument);

  const [customerId, setCustomerId] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!enabled) return null;

  const currentShares = shares.data ?? [];
  const sharedIds = new Set(currentShares.map((s) => s.customerId));
  const options = (customers.data?.rows ?? []).filter((c) => !sharedIds.has(c.id));
  const selected = options.find((c) => c.id === customerId);
  const more = offset + LIST_MAX < (customers.data?.total ?? 0);

  function page(next: number) {
    setOffset(next);
    setCustomerId('');
    setErrorMsg(null);
  }

  function onShare() {
    if (!selected || shareMut.isPending) return;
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
    <section className="o-docs__section o-docs__sharing" aria-label={t('portalShare.title')}>
      <div className="o-docs__head">
        <h3 className="o-docs__section-title">{t('portalShare.title')}</h3>
        <InfoHint label={t('portalShare.title')}>{t('portalShare.help')}</InfoHint>
      </div>

      {shares.isError ? (
        <p role="alert">{t('portalShare.readError')}</p>
      ) : shares.isPending ? (
        <p role="status">{t('portalShare.loading')}</p>
      ) : currentShares.length === 0 ? (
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

      {!canList && <p className="o-docs__muted">{t('portalShare.needContacts')}</p>}
      {canList && shares.isSuccess && (
        <div className="o-docs__actions">
          <input type="search" className="o-docs__input" maxLength={100}
            aria-label={t('portalShare.search')} placeholder={t('portalShare.search')} value={text}
            disabled={shareMut.isPending} onChange={(e) => { setText(e.target.value); page(0); }} />
          {customers.isError ? (
            <p role="alert">{t('portalShare.readError')}</p>
          ) : customers.isPending ? (
            <p role="status">{t('portalShare.loading')}</p>
          ) : options.length === 0 && <p role="status">{t('portalShare.empty')}</p>}
          {(offset > 0 || more) && (
            <>
              <button type="button" className="o-btn o-btn--link" disabled={!offset || shareMut.isPending} onClick={() => page(offset - LIST_MAX)}>
                {t('portalShare.previous')}
              </button>
              <button type="button" className="o-btn o-btn--link" disabled={!more || shareMut.isPending} onClick={() => page(offset + LIST_MAX)}>
                {t('portalShare.next')}
              </button>
            </>
          )}
          <select
            aria-label={t('portalShare.chooseCustomer')}
            className="o-docs__select"
            value={selected?.id ?? ''}
            disabled={shareMut.isPending || options.length === 0}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">{t('portalShare.chooseCustomer')}</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {[c.name, c.city, c.ice].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="o-btn o-btn--secondary"
            disabled={!selected || shareMut.isPending}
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
