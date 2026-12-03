// 1086: Owner transfer card inside Paramètres généraux › Utilisateurs (owner only).
// Lets the owner propose handing the owner role to another active personal member (picking the
// owner's own demoted role) and cancel a pending request before confirmation; both ops ask for the
// owner's fresh PIN via the client's step-up flow.
import {
  meCompany,
  mePermissions,
  ownerTransferCancel,
  ownerTransferGet,
  ownerTransferRequest,
  peopleList,
  rolesAssignable,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { maskedPhone, roleLabel } from './logic';

type TransferErrorCode = 'owner_transfer_pending' | 'owner_transfer_expired' | 'nominee_no_pin' | 'nominee_pin_reset' | 'nominee_no_recovery' | 'forbidden_role';

function transferErrorText(t: TFunction<'parametres'>, err: unknown): string {
  if (err instanceof ApiFailure) {
    switch (err.code as TransferErrorCode) {
      case 'owner_transfer_pending':
        return t('ownerTransfer.errors.owner_transfer_pending');
      case 'owner_transfer_expired':
        return t('ownerTransfer.errors.owner_transfer_expired');
      case 'nominee_no_pin':
        return t('ownerTransfer.errors.nominee_no_pin');
      case 'nominee_pin_reset':
        return t('ownerTransfer.errors.nominee_pin_reset');
      case 'nominee_no_recovery':
        return t('ownerTransfer.errors.nominee_no_recovery');
      case 'forbidden_role':
        return t('ownerTransfer.errors.forbidden_role');
    }
  }
  return t('ownerTransfer.errors.generic');
}

export function OwnerTransferBox() {
  const { t } = useTranslation('parametres');
  const qc = useQueryClient();
  const toast = useToast();
  const company = useOp(meCompany, {});
  const isOwner = company.data?.isOwner === true;
  const transfer = useOp(ownerTransferGet, {}, { enabled: isOwner, retry: false });
  const people = useOp(peopleList, {}, { enabled: isOwner });
  const roles = useOp(rolesAssignable, {}, { enabled: isOwner });
  const reqMut = useOpMutation(ownerTransferRequest);
  const cancelMut = useOpMutation(ownerTransferCancel);
  const [targetId, setTargetId] = useState('');
  const [demoteId, setDemoteId] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const targetFieldId = useId();
  const demoteFieldId = useId();

  if (!isOwner) return null;

  const candidates = (people.data ?? []).filter((p) => p.active && !p.isShopAccount && !p.isOwner);
  const demoteRoles = (roles.data ?? []).filter((r) => !r.isOwner && !r.draftOnly);
  const defaultDemote = demoteRoles.find((r) => r.templateKey === 'admin')?.id ?? demoteRoles[0]?.id ?? '';
  const chosenDemote = demoteRoles.some((r) => r.id === demoteId) ? demoteId : defaultDemote;
  const chosenTarget = candidates.find((p) => p.userId === targetId) ?? null;
  const chosenDemoteRole = demoteRoles.find((r) => r.id === chosenDemote) ?? null;

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: opKey(ownerTransferGet, {}) });
    void qc.invalidateQueries({ queryKey: opKey(meCompany, {}) });
    void qc.invalidateQueries({ queryKey: opKey(mePermissions, {}) });
  };

  function sendRequest() {
    if (!chosenTarget || !chosenDemoteRole || reqMut.isPending) return;
    reqMut.mutate(
      { toUserId: chosenTarget.userId, demoteRoleId: chosenDemoteRole.id },
      {
        onSuccess: () => {
          setConfirmOpen(false);
          setTargetId('');
          invalidate();
          toast.success(t('ownerTransfer.requested'));
        },
        onError: () => {
          setConfirmOpen(false);
        },
      },
    );
  }

  function sendCancel(transferId: string) {
    if (cancelMut.isPending) return;
    cancelMut.mutate(
      { transferId },
      {
        onSuccess: () => {
          invalidate();
          toast.success(t('ownerTransfer.cancelled'));
        },
      },
    );
  }

  const pending = transfer.data;
  return (
    <div className="o-settings__box">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        <div className="o-settings__title">{t('ownerTransfer.title')}</div>
        <div className="o-settings__desc">{t('ownerTransfer.help')}</div>
        {transfer.isPending && <Loading rows={1} />}
        {transfer.error && <ErrorState error={transfer.error} onRetry={() => void transfer.refetch()} />}
        {!transfer.isPending && !transfer.error && pending && (
          <div className="mo-admin__recovery">
            <div className="o-settings__title">{t('ownerTransfer.pendingTitle')}</div>
            <div className="o-settings__desc">
              {t('ownerTransfer.pendingDesc', { name: pending.toName, role: roleLabel(pending.demoteRoleName) })}
            </div>
            <div className="o-settings__desc">
              {t('ownerTransfer.pendingExpires', { date: formatDateValue(pending.expiresAt) })}
            </div>
            {pending.canCancel && (
              <div>
                <button
                  type="button"
                  className="o-btn o-btn--secondary"
                  disabled={cancelMut.isPending}
                  onClick={() => sendCancel(pending.id)}
                >
                  {t('ownerTransfer.cancelTransfer')}
                </button>
              </div>
            )}
            {cancelMut.isError && cancelMut.error.code !== 'pin_required' && (
              <div className="o-field__error" role="alert">
                {transferErrorText(t, cancelMut.error)}
              </div>
            )}
          </div>
        )}
        {!transfer.isPending && !transfer.error && !pending && (
          <div className="mo-admin__recovery">
            <div className="o-field">
              <label className="o-field__label" htmlFor={targetFieldId}>
                {t('ownerTransfer.targetLabel')}
              </label>
              <div className="o-field__value">
                <select
                  id={targetFieldId}
                  className="o-field__input"
                  value={chosenTarget?.userId ?? ''}
                  disabled={reqMut.isPending || people.isPending}
                  onChange={(e) => setTargetId(e.target.value)}
                >
                  <option value="">{t('ownerTransfer.targetPlaceholder')}</option>
                  {candidates.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {p.phoneTail ? `${p.displayName} (${maskedPhone(p.phoneTail)})` : p.displayName}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {chosenTarget && !chosenTarget.hasPin && (
              <div className="o-settings__desc mo-admin__warn" role="status">
                {t('ownerTransfer.noPinWarn')}
              </div>
            )}
            <div className="o-field">
              <label className="o-field__label" htmlFor={demoteFieldId}>
                {t('ownerTransfer.demoteLabel')}
              </label>
              <div className="o-field__value">
                <select
                  id={demoteFieldId}
                  className="o-field__input"
                  value={chosenDemote}
                  disabled={reqMut.isPending || roles.isPending}
                  onChange={(e) => setDemoteId(e.target.value)}
                >
                  {demoteRoles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {roleLabel(r.name)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="o-settings__desc">{t('ownerTransfer.demoteHelp')}</div>
            <div>
              <button
                type="button"
                className="o-btn o-btn--secondary"
                disabled={reqMut.isPending || !chosenTarget || !chosenDemoteRole}
                onClick={() => setConfirmOpen(true)}
              >
                {t('ownerTransfer.submit')}
              </button>
            </div>
            {reqMut.isError && reqMut.error.code !== 'pin_required' && (
              <div className="o-field__error" role="alert">
                {transferErrorText(t, reqMut.error)}
              </div>
            )}
          </div>
        )}
      </div>
      {confirmOpen && chosenTarget && chosenDemoteRole && (
        <Dialog
          title={t('ownerTransfer.confirmTitle')}
          onClose={() => setConfirmOpen(false)}
          buttons={[
            { label: t('ownerTransfer.confirmButton'), primary: true, disabled: reqMut.isPending, onClick: sendRequest },
            { label: t('ownerTransfer.cancel'), onClick: () => setConfirmOpen(false) },
          ]}
        >
          <p>{t('ownerTransfer.confirmBody', { name: chosenTarget.displayName, role: roleLabel(chosenDemoteRole.name) })}</p>
        </Dialog>
      )}
    </div>
  );
}
