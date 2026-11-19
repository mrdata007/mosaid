// 0106 dialogs of a person's form (Paramètres › Utilisateurs, gear menu), each asking the admin's PIN again (the
// client's step-up dialog): "Corriger le nom" (people.rename: 80 characters, the shop phone's label 60) and
// "Changer le visage" (the photo uploaded with kind 'face', then people.set_face; a shop account has no face).
// Same limits as the other people.* ops; a person also in another company: other_company. No client event: the
// same name / face again changes nothing on the server. The upload id is made once per picked file, so a retry
// with the same file is the same upload.
import { peopleRename, peopleSetFace } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, useToast } from '../../views/states/states';
import type { Person } from './logic';
import { FacePicker, Field, uploadFace } from './ui';

export type RefusalKey = 'users.errors.otherCompany' | 'users.errors.invalidFace' | 'newPerson.too_large' | 'newPerson.unsupported';

/** The label of a known refusal of people.rename / people.set_face (or of the upload), else undefined (the generic error). */
export function personEditRefusal(e: unknown): RefusalKey | undefined {
  if (e instanceof ApiFailure && e.code === 'other_company') return 'users.errors.otherCompany';
  if (e instanceof ApiFailure && e.code === 'invalid_event') return 'users.errors.invalidFace';
  if (e instanceof Error && e.message === 'too_large') return 'newPerson.too_large';
  if (e instanceof Error && e.message === 'unsupported') return 'newPerson.unsupported';
  return undefined;
}

function Refusal({ failure }: { failure: unknown }) {
  const { t } = useTranslation('parametres');
  const key = personEditRefusal(failure);
  return <ErrorState error={failure} message={key ? t(key) : undefined} />;
}

export function RenameDialog({ rec, onClose }: { rec: Person; onClose: () => void }) {
  const { t } = useTranslation('parametres');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [name, setName] = useState(rec.displayName);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const max = rec.isShopAccount ? 60 : 80;
  const empty = name.trim() === '';

  async function save() {
    setTried(true);
    if (empty || busy) return;
    if (name.trim() === rec.displayName) {
      onClose();
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await client.callOp(peopleRename, { userId: rec.userId, displayName: name.trim() });
      await queryClient.invalidateQueries();
      toast.success(t('users.rename.done'));
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={rec.isShopAccount ? t('users.rename.titleShop') : t('users.rename.title', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('users.rename.save'), primary: true, disabled: busy, onClick: () => void save() },
        { label: t('users.rename.cancel'), onClick: onClose },
      ]}
    >
      <p>{t('users.rename.help')}</p>
      <Field label={t('users.rename.label')} htmlFor={id} error={tried && empty ? t('users.rename.required') : null}>
        <input id={id} className="o-field__input" value={name} maxLength={max} disabled={busy} onChange={(e) => setName(e.target.value)} />
      </Field>
      {failure !== null && <Refusal failure={failure} />}
    </Dialog>
  );
}

export function FaceDialog({ rec, onClose }: { rec: Person; onClose: () => void }) {
  const { t } = useTranslation('parametres');
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [face, setFace] = useState<File | null>(null);
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const uploaded = useRef<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);

  async function save() {
    setTried(true);
    if (!face || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      uploaded.current ??= await uploadFace(session.transport, fileId, face);
      await client.callOp(peopleSetFace, { userId: rec.userId, facePhotoPath: uploaded.current });
      await queryClient.invalidateQueries();
      toast.success(t('users.face.done'));
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={t('users.face.title', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('users.face.save'), primary: true, disabled: busy, onClick: () => void save() },
        { label: t('users.face.cancel'), onClick: onClose },
      ]}
    >
      <p>{t('users.face.help')}</p>
      <FacePicker
        label={t('newPerson.face')}
        file={face}
        disabled={busy}
        onChange={(f) => {
          setFace(f);
          setFileId(crypto.randomUUID());
          uploaded.current = null;
        }}
      />
      {tried && !face && (
        <div className="o-field__error" role="alert">
          {t('users.face.required')}
        </div>
      )}
      {failure !== null && <Refusal failure={failure} />}
    </Dialog>
  );
}
