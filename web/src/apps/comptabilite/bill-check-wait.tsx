// UI sweep B (F008): "Confirmer" on a manual bill whose verification is already asked used to answer "Vérification
// nécessaire / Demander la vérification" again, with no word on what is missing: the Checker's approval. This is the
// ErrorDialog.detail of that refusal: when the request is waiting, it says so and opens it in « Vérification ».
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

interface Rec {
  fileCheck: { checkId: string; status: string; matchesCurrent: boolean } | null;
}

/** The Vérification screen of one request (the Checker, or the owner approving their own, decides there). */
export const verificationPath = (checkId: string) => `/a/verification/attente?c=${encodeURIComponent(checkId)}`;

/** True when the bill's current content has a verification request that nobody has decided yet. */
export const checkIsWaiting = (rec: Rec): boolean => rec.fileCheck !== null && rec.fileCheck.status === 'waiting' && rec.fileCheck.matchesCurrent;

export function BillCheckWaitingDetail({ rec, onClose }: { rec: Rec; onClose?: () => void }) {
  const { t } = useTranslation('compta');
  if (!rec.fileCheck || !checkIsWaiting(rec)) return null;
  return (
    <div className="o-dialog__text" data-testid="bill-check-waiting">
      <p>{t('bills.checkRequired.waiting')}</p>
      <Link className="o-btn o-btn--secondary" to={verificationPath(rec.fileCheck.checkId)} onClick={() => onClose?.()}>
        {t('bills.checkRequired.open')}
      </Link>
    </div>
  );
}
