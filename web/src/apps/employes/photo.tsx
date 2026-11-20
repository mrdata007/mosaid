// Employés › "photo à prendre" (0198): an employee made without a face (Excel import) carries the company's grey
// silhouette. "Ajouter la photo" on the form (employees.edit) picks the real face, uploads it (kind face, same
// file id on a retry) and saves it with workers.save; the server then no longer lists the employee as
// "Photo manquante". The silhouette is never a login face (server rule).
import { useQueryClient } from '@tanstack/react-query';
import { workersSave } from '@erp/contract';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState } from '../../views/states/states';
import { FacePicker, uploadFace } from '../parametres/ui';
import type { Employee } from './logic';
import '../parametres/parametres.css';

export function AddPhotoDialog({ rec, onClose }: { rec: Employee; onClose: () => void }) {
  const { t } = useTranslation('employes');
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  // made once per picked file: the same face sent again is the same file
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const uploaded = useRef<string | null>(null);
  const [face, setFace] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);

  async function save() {
    setTried(true);
    if (!face || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      uploaded.current ??= await uploadFace(session.transport, fileId, face);
      await client.callOp(workersSave, { id: rec.id, facePhotoPath: uploaded.current });
      await queryClient.invalidateQueries();
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  const localError = failure instanceof Error && (failure.message === 'too_large' || failure.message === 'unsupported') ? t(`new.${failure.message}`) : undefined;
  return (
    <Dialog
      title={t('photo.dialogTitle', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('photo.save'), primary: true, disabled: busy, onClick: () => void save() },
        { label: t('new.cancel'), disabled: busy, onClick: onClose },
      ]}
    >
      <p className="o-settings__desc">{t('photo.help')}</p>
      {failure !== null && <ErrorState error={failure} message={localError} />}
      <FacePicker
        label={t('fields.face')}
        file={face}
        disabled={busy}
        onChange={(f) => {
          // another file is another upload
          setFace(f);
          setFileId(crypto.randomUUID());
          uploaded.current = null;
        }}
      />
      {tried && !face && (
        <div className="o-field__error" role="alert">
          {t('new.faceRequired')}
        </div>
      )}
    </Dialog>
  );
}
