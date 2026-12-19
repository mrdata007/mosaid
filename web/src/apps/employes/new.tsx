// Employés › Nouveau: a new worker needs a name; the face is optional (tester 2026-12-14: office staff entering people
// from a PC have no photo at hand). With a photo: taken or picked, uploaded first (same file id on a retry), checked
// as before (type, size, server rules). Without: workers.save gets PHOTO_PLACEHOLDER_FACE and the server gives the
// company's grey silhouette (0198, the Excel-import path): "Photo à prendre" on the list and form, "Ajouter la photo"
// later. The silhouette is never a login face (0198): without a real photo the person has no sign-in tile, and
// the page says so. The page then opens the employee's form. CIN / CNSS and the day rate are added on the form.
import { useQueryClient } from '@tanstack/react-query';
import { PHOTO_PLACEHOLDER_FACE, workersSave } from '@erp/contract';
import { useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { Breadcrumbs } from '../../shell/ActionPage';
import { leaveTo } from '../../shell/trail-steps';
import { ControlPanel } from '../../views/ControlPanel';
import { ErrorState } from '../../views/states/states';
import { tradeLabel, tradeValue } from '../../i18n/trade-label';
import { FacePicker, Field, uploadFace } from '../parametres/ui';
import { WORKER_KINDS, WORKER_TRADES, workerCreateInput } from './logic';
import '../../views/bureau/bureau.css';
import '../parametres/parametres.css';
import { InfoHint } from '../../views/info/InfoHint';

export function NewEmployeePage() {
  const { t } = useTranslation('employes');
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const ids = { name: useId(), trade: useId(), kind: useId() };
  // made once per picked file: the same face sent again is the same file (contract files.ts)
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const uploaded = useRef<string | null>(null);
  const [name, setName] = useState('');
  const job = useLocation().state?.job;
  const [trade, setTrade] = useState<string>(() => typeof job?.trade === 'string' ? tradeLabel(job.trade.slice(0, 60)) : '');
  const [kind, setKind] = useState<string>(() => WORKER_KINDS.find((k) => k === job?.kind) ?? 'journalier');
  const [face, setFace] = useState<File | null>(null);
  // a new key empties the file input when the picked photo is removed
  const [pickerKey, setPickerKey] = useState(0);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [failure, setFailure] = useState<unknown>(null);

  const nameMissing = name.trim() === '';
  async function save() {
    if (saving.current) return;
    setTried(true);
    if (nameMissing) return;
    // Lock synchronously before the next render and keep the lock until the record replaces this page.
    saving.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const facePhotoPath = face ? (uploaded.current ??= await uploadFace(session.transport, fileId, face)) : PHOTO_PLACEHOLDER_FACE;
      const out = await client.callOp(workersSave, workerCreateInput({ displayName: name, trade: tradeValue(trade), workerKind: kind, facePhotoPath }));
      await queryClient.invalidateQueries();
      navigate(`/a/employes/employes/${encodeURIComponent(out.id)}`, { replace: true });
    } catch (e) {
      saving.current = false;
      setFailure(e);
      setBusy(false);
    }
  }

  const localError = failure instanceof Error && (failure.message === 'too_large' || failure.message === 'unsupported') ? t(`new.${failure.message}`) : undefined;
  return (
    <div className="o-form-view o-employee-new" data-bureau="form">
      <ControlPanel
        start={
          <>
            <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void save()}>
              {t('new.save')}
            </button>
            <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => leaveTo(navigate, '/a/employes/employes')}>
              {t('new.cancel')}
            </button>
            <Breadcrumbs crumbs={[{ label: t('menu.employes'), to: '/a/employes/employes' }, { label: t('new.title') }]} heading={false} />
          </>
        }
      />
      <div className="o-content">
        <div className="o-form-bg">
          <div className="o-sheet mo-admin__sheet">
            <h1 className="o-sheet__title">{t('new.title')}</h1>
            <p className="o-settings__desc">
              {t('new.help')} <InfoHint label={t('new.title')}>{t('new.helpInfo')}</InfoHint>
            </p>
            {failure !== null && <ErrorState error={failure} message={localError} />}
            <div className="o-sheet__groups">
              <div className="o-sheet__group">
                <Field label={t('fields.displayName')} htmlFor={ids.name} error={tried && nameMissing ? t('new.required') : null}>
                  <input required dir="auto" id={ids.name} className="o-field__input" value={name} disabled={busy} placeholder={t('fields.displayNamePlaceholder')} onChange={(e) => setName(e.target.value)} />
                </Field>
                <Field label={t('fields.trade')} htmlFor={ids.trade}>
                  <input id={ids.trade} className="o-field__input" list={`${ids.trade}-list`} value={trade} disabled={busy} maxLength={60} onChange={(e) => setTrade(e.target.value)} />
                  <datalist id={`${ids.trade}-list`}>
                    {WORKER_TRADES.map((x) => (
                      <option key={x} value={tradeLabel(x)} />
                    ))}
                  </datalist>
                </Field>
                <Field label={t('fields.workerKind')} htmlFor={ids.kind}>
                  <select id={ids.kind} className="o-field__input" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value)}>
                    {WORKER_KINDS.map((x) => (
                      <option key={x} value={x}>
                        {t(`kind.${x}`)}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="o-sheet__group">
                <FacePicker
                  key={pickerKey}
                  label={t('fields.faceOptional')}
                  file={face}
                  disabled={busy}
                  onChange={(f) => {
                    // another file is another upload
                    setFace(f);
                    setFileId(crypto.randomUUID());
                    uploaded.current = null;
                  }}
                />
                {face ? (
                  <button
                    type="button"
                    className="o-btn o-btn--secondary o-employee-new__remove-face"
                    disabled={busy}
                    onClick={() => {
                      setFace(null);
                      setFileId(crypto.randomUUID());
                      uploaded.current = null;
                      setPickerKey((n) => n + 1);
                    }}
                  >
                    {t('new.removeFace')}
                  </button>
                ) : (
                  // not an error: the employee is saved with the silhouette
                  <p className="o-settings__desc o-employee-new__face-hint">{t('new.faceHint')}</p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
