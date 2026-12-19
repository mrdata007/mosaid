// M-PT-02 Ajouter un journalier (plan-construction C-6; Ali 2026-11-18): a new day labourer seen on the site. The
// chief takes the FACE photo and the ID CARD photo on the spot, types the name, may type the CIN (else the office copies it from the card), picks the trade. The ID
// card photo goes first as an encrypted Drive file (POST /v1/files?kind=drive: jpeg / png / webp), the face as a
// photo (kind face, 0113), then workers.propose with both. The ID photo is never shown back on this screen (no
// preview before or after the upload: only "Carte prise"); the office reads it. A shared site phone cannot propose
// (403: the chief logs in with his own face + PIN). The CIN goes as workers.propose idNumber (0105: stored apart,
// read back only by the RH folder's readers with employees.view); never in the note.
// BTP-013: a photo's pending file id is dropped once the proposal is made (and after invalid_event, the server's
// "this file already went into a Drive document"), so the same picture chosen again for the next worker is a new
// upload; before, the third worker in a row re-sent an already used file and got invalid_event with no word on top.
import { WORKER_TRADES, workersPropose } from '@erp/contract';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { Dialog } from '../../views/dialog/Dialog';
import { CameraPlusIcon, CheckIcon } from '../../views/icons';
import { tradeLabel } from '../../i18n/trade-label';
import { InfoHint } from '../../views/info/InfoHint';
import { useToast } from '../../views/states/states';
import { PhoneOnlyHint } from '../../pwa/PhoneHint';
import { fileKey, forgetFile, uploadPhoto, withEvent } from './events';
import { FACE_MAX_BYTES, ID_MAX_BYTES, normalizeSiteCin, PHOTO_TYPES, photoProblem, proposalInputOk, refusalOf, type PhotoProblem, type Refusal } from './logic';

type FieldError = 'name' | 'cin' | 'face' | 'id' | null;

function PhotoButton({ id, label, taken, problem, capture, onPick, preview }: { id: string; label: string; taken: string; problem: PhotoProblem; capture: 'user' | 'environment'; onPick: (f: File | null) => void; preview: string | null }) {
  const { t } = useTranslation('pointage');
  return (
    <div className="o-pt-shot" data-taken={Boolean(taken) || undefined}>
      <label className="o-btn o-btn--secondary o-pt-big o-pt-shot__btn" htmlFor={id}>
        <CameraPlusIcon className="o-pt-camera" />
        {label}
      </label>
      <input id={id} className="o-pt-shot__input" type="file" accept={PHOTO_TYPES.join(',')} capture={capture} onChange={(e: ChangeEvent<HTMLInputElement>) => onPick(e.target.files?.[0] ?? null)} />
      {preview && <img className="o-pt-shot__preview" src={preview} alt={''} />}
      {/* with a preview, a tick beside it (the words stay for screen readers): the words would drop under the button on a phone */}
      {taken && (
        <span className="o-pt-shot__taken">
          {preview && <CheckIcon className="o-pt-shot__tick" />}
          <span className={preview ? 'o-sr-only' : undefined}>{taken}</span>
        </span>
      )}
      {problem && (
        <span className="o-pt-shot__problem" role="alert">
          {t(`add.photo.${problem}`)}
        </span>
      )}
    </div>
  );
}

export function AddWorkerDialog({ siteId, onClose, onDone }: { siteId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('pointage');
  const client = useApiClient();
  const session = useSession();
  const toast = useToast();
  const ids = useId();
  const [name, setName] = useState('');
  const [cin, setCin] = useState('');
  const [trade, setTrade] = useState('');
  const [note, setNote] = useState('');
  const [face, setFace] = useState<File | null>(null);
  const [card, setCard] = useState<File | null>(null);
  const [faceProblem, setFaceProblem] = useState<PhotoProblem>(null);
  const [cardProblem, setCardProblem] = useState<PhotoProblem>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<FieldError>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | 'photo_used' | null>(null);
  const sending = useRef(false);

  // the face's local preview (blob: address) is freed when it changes and when the dialog closes
  const previewRef = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  const pickFace = (f: File | null) => {
    const p = f ? photoProblem(f, FACE_MAX_BYTES) : null;
    setFaceProblem(p);
    const ok = f && !p ? f : null;
    setFace(ok);
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = ok && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(ok) : null;
    setPreview(previewRef.current);
  };
  const pickCard = (f: File | null) => {
    const p = f ? photoProblem(f, ID_MAX_BYTES) : null;
    setCardProblem(p);
    setCard(f && !p ? f : null);
  };

  const submit = async () => {
    if (sending.current) return;
    // the CIN goes as idNumber (0105: stored apart, read back only by the RH folder's readers), never in the note
    const cinRef = normalizeSiteCin(cin);
    const missing: FieldError = !name.trim() ? 'name' : cin.trim() && !cinRef ? 'cin' : !face ? 'face' : !card ? 'id' : null;
    setError(missing);
    if (missing || !face || !card) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    const idKey = fileKey('id', card);
    const faceKey = fileKey('face', face);
    // what the server would refuse as invalid_event for another reason than a used photo, checked here first
    const inputOk = proposalInputOk({ displayName: name, trade, note: note.trim() }, card);
    try {
      // the ID card first (encrypted Drive file), then the face; both ids stay the same on "Réessayer"
      const idFileId = await uploadPhoto(session.transport, idKey, 'drive', card);
      // the face as kind 'face' (0113): read only by the site's roll call, the office and the person, not every member
      const faceId = await uploadPhoto(session.transport, faceKey, 'face', face);
      const input = { projectId: siteId, displayName: name.trim(), trade: trade.trim(), facePhotoPath: `file:${faceId}`, idFileId, note: note.trim(), idNumber: cinRef };
      await withEvent(`propose|${JSON.stringify(input)}`, (clientEventId) => client.callOp(workersPropose, { clientEventId, ...input }));
      // the files now belong to this proposal: the same pictures chosen again are new uploads
      forgetFile(idKey);
      forgetFile(faceKey);
      // the face's local preview is freed as soon as it is sent
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
      setPreview(null);
      toast.success(t('add.done', { name: input.displayName }));
      onDone();
    } catch (e) {
      const r = refusalOf(e);
      // invalid_event with a valid name / trade / note / card type = a photo file already used (a Drive document of
      // an earlier worker): nothing of THIS proposal was written; the next send uploads both again. Otherwise the
      // generic invalid_event words.
      const photoUsed = e instanceof ApiFailure && e.code === 'invalid_event' && inputOk;
      if (photoUsed) {
        forgetFile(idKey);
        forgetFile(faceKey);
      }
      setRefusal(photoUsed ? 'photo_used' : r);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const fieldError = (k: FieldError) =>
    k && error === k ? (
      <span className="o-pt-field-error" role="alert">
        {t(`add.required.${k as 'name'}`)}
      </span>
    ) : null;

  return (
    <Dialog
      title={t('add.title')}
      onClose={onClose}
      buttons={[
        { label: busy ? t('add.sending') : t('add.send'), primary: true, disabled: busy, onClick: () => void submit() },
        { label: t('add.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-pt-add">
        {/* BTP-013: the refusal on top of the dialog, where the chief sees it without scrolling */}
        {refusal && (
          <p className="o-pt-refusal" role="alert">
            {refusal === 'forbidden' ? t('add.forbidden') : refusal === 'photo_used' ? t('add.photoUsed') : t(`refusal.${refusal}`)}
          </p>
        )}
        <p className="o-pt-add__help">
          {t('add.help')}
          <InfoHint label={t('add.infoLabel')}>{t('add.info')}</InfoHint>
        </p>
        <PhoneOnlyHint />
        <div className="o-pt-add__shots">
          <PhotoButton id={`${ids}-face`} label={t('add.face')} capture="user" taken={face ? t('add.faceTaken') : ''} problem={faceProblem} onPick={pickFace} preview={preview} />
          {fieldError('face')}
          {/* the ID card photo is never drawn back: only the words "Carte prise" */}
          <PhotoButton id={`${ids}-id`} label={t('add.card')} capture="environment" taken={card ? t('add.cardTaken') : ''} problem={cardProblem} onPick={pickCard} preview={null} />
          {fieldError('id')}
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-name`}>
            {t('add.name')}
          </label>
          <div className="o-field__value">
            <input id={`${ids}-name`} className="o-field__input o-pt-input" maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            {fieldError('name')}
          </div>
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-cin`}>
            {t('add.cinOptional')}
          </label>
          <div className="o-field__value">
            <input id={`${ids}-cin`} className="o-field__input o-pt-input" maxLength={30} autoComplete="off" autoCapitalize="characters" value={cin} onChange={(e) => setCin(e.target.value)} />
            {fieldError('cin')}
          </div>
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-trade`}>
            {t('add.trade')}
          </label>
          <div className="o-field__value">
            <select id={`${ids}-trade`} className="o-field__input o-pt-input" value={trade} onChange={(e) => setTrade(e.target.value)}>
              <option value="">{t('add.noTrade')}</option>
              {WORKER_TRADES.map((w) => (
                <option key={w} value={w}>
                  {tradeLabel(w)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-note`}>
            {t('add.note')}
          </label>
          <div className="o-field__value">
            <textarea id={`${ids}-note`} className="o-field__input o-pt-input" maxLength={400} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
