// Phone-first Mosaid Capture upload screen (Section 4 & 4.1).
import { FileUploadAnswer, inboxConfirmNotHr } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { request } from '../../api/client';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { usePermissions } from '../../shell/context';
import { useToast } from '../../views/states/states';
import {
  CameraIcon,
  CheckCircleIcon,
  HandwrittenModeIcon,
  InfoCircleIcon,
  InvoiceModeIcon,
  ReceiptModeIcon,
  ShieldCheckIcon,
  StockPhotoModeIcon,
  UploadFileIcon,
  XMarkIcon,
} from './icons';
import { CAPTURE_ACCEPT, CAPTURE_MODES, captureErrorKey, checkCaptureFile, MAX_CAPTURE_FILES } from './logic';
import { captureUpload, type CaptureMode } from './ops';

interface SelectedFile {
  key: string;
  file: File;
  fileId: string;
  previewUrl: string | null;
}

function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function ModeIcon({ mode }: { mode: CaptureMode }) {
  switch (mode) {
    case 'invoice':
      return <InvoiceModeIcon />;
    case 'receipt':
      return <ReceiptModeIcon />;
    case 'handwritten':
      return <HandwrittenModeIcon />;
    case 'stock_photo':
      return <StockPhotoModeIcon />;
  }
}

export function UploadPage() {
  const { t } = useTranslation('capture');
  const client = useApiClient();
  const session = useSession();
  const granted = usePermissions();
  const queryClient = useQueryClient();
  const toast = useToast();
  const canProcess = granted.has('inbox.process');

  const [mode, setMode] = useState<CaptureMode>('receipt');
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [note, setNote] = useState('');
  // Explicitly UNCHECKED by default (Section 1 invariant 4: RH wall untouched)
  const [hrAttested, setHrAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{ id: string; cleared: boolean } | null>(null);

  const sendingRef = useRef(false);
  const eventIdRef = useRef<string>(crypto.randomUUID());
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const hrCheckId = useId();

  // Revoke object URLs on unmount
  const filesRef = useRef<SelectedFile[]>([]);
  filesRef.current = files;
  useEffect(() => {
    return () => {
      for (const f of filesRef.current) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
    };
  }, []);

  function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setErrorKey(null);
    const next = [...files];
    for (const file of list) {
      const problem = checkCaptureFile(file);
      if (problem === 'too_large') {
        setErrorKey('errors.tooLarge');
        continue;
      }
      if (problem === 'invalid_file') {
        setErrorKey('errors.invalidFile');
        continue;
      }
      if (next.length >= MAX_CAPTURE_FILES) {
        setErrorKey('errors.tooManyFiles');
        break;
      }
      const key = `${file.name}|${file.size}|${file.lastModified}`;
      if (next.some((item) => item.key === key)) continue;
      const previewUrl = file.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
      next.push({ key, file, fileId: crypto.randomUUID(), previewUrl });
    }
    setFiles(next);
  }

  function removeFile(key: string) {
    const target = files.find((f) => f.key === key);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    setFiles((prev) => prev.filter((f) => f.key !== key));
  }

  function resetForm() {
    for (const f of files) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
    setFiles([]);
    setNote('');
    setHrAttested(false);
    setErrorKey(null);
    setSentResult(null);
    eventIdRef.current = crypto.randomUUID();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sendingRef.current) return;
    if (files.length === 0) {
      setErrorKey('errors.noFile');
      return;
    }
    sendingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    try {
      const upload = session.transport.upload?.bind(session.transport);
      if (!upload) throw new Error('upload_unsupported');
      const fileIds: string[] = [];
      for (const item of files) {
        await request(() => upload(`/v1/files?id=${item.fileId}&kind=inbox`, item.file), FileUploadAnswer, false);
        fileIds.push(item.fileId);
      }
      const trimmed = note.trim();
      const created = await client.callOp(captureUpload, {
        clientEventId: eventIdRef.current,
        fileIds,
        note: trimmed === '' ? null : trimmed,
        mode,
      });
      let cleared = false;
      if (canProcess && hrAttested) {
        await client.callOp(inboxConfirmNotHr, { id: created.id });
        cleared = true;
      }
      await queryClient.invalidateQueries();
      toast.success(t('upload.sentTitle'));
      setSentResult({ id: created.id, cleared });
      eventIdRef.current = crypto.randomUUID();
    } catch (err) {
      setErrorKey(captureErrorKey(err));
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="mo-cap" aria-labelledby="cap-upload-title">
      <div className="mo-cap__header">
        <div className="mo-cap__header-start">
          <h1 className="mo-cap__title" id="cap-upload-title">{t('upload.title')}</h1>
        </div>
        <Link to="/a/capture/a-valider" className="mo-cap__btn mo-cap__btn--secondary">
          {t('menu.review')}
        </Link>
      </div>

      <div className="mo-cap-upload">
        <div className="mo-cap-upload__hero">
          <span className="mo-cap-upload__eyebrow">
            <ShieldCheckIcon />
            {t('upload.eyebrow')}
          </span>
          <h2 className="mo-cap-upload__heading">{t('upload.heroTitle')}</h2>
          <p className="mo-cap-upload__lead">{t('upload.heroSub')}</p>
        </div>

        {sentResult ? (
          <div className="mo-cap-card mo-cap-sent" role="status">
            <span className="mo-cap-sent__icon">
              <CheckCircleIcon />
            </span>
            <div>
              <h3 className="mo-cap-empty__title">{t('upload.sentTitle')}</h3>
              <p className="mo-cap-empty__body">
                {t(sentResult.cleared ? 'upload.sentBodyClear' : 'upload.sentBodyWaitingHr')}
              </p>
            </div>
            <div className="mo-cap-sent__actions">
              <Link
                to={`/a/capture/a-valider?tab=${sentResult.cleared ? 'to_validate' : 'waiting_hr'}&item=${encodeURIComponent(sentResult.id)}`}
                className="mo-cap__btn mo-cap__btn--primary mo-cap__btn--lg"
              >
                {t('upload.goToReview')}
              </Link>
              <button type="button" className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--lg" onClick={resetForm}>
                {t('upload.sendAnother')}
              </button>
            </div>
          </div>
        ) : (
          <form className="mo-cap-card" onSubmit={(e) => void handleSubmit(e)} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <fieldset className="mo-cap-fieldset">
                <legend className="mo-cap-fieldset__legend">{t('upload.modeLegend')}</legend>
                <div className="mo-cap-modes">
                  {CAPTURE_MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="mo-cap-mode"
                      aria-pressed={mode === m}
                      data-mode={m}
                      onClick={() => setMode(m)}
                    >
                      <span className="mo-cap-mode__icon">
                        <ModeIcon mode={m} />
                      </span>
                      <span className="mo-cap-mode__label">{t(`modes.${m}.label`)}</span>
                      <span className="mo-cap-mode__sub">{t(`modes.${m}.sub`)}</span>
                    </button>
                  ))}
                </div>
              </fieldset>

              <div>
                <div className="mo-cap-pickers">
                  <button
                    type="button"
                    className="mo-cap__btn mo-cap__btn--primary mo-cap__btn--lg"
                    disabled={busy}
                    onClick={() => cameraInputRef.current?.click()}
                  >
                    <CameraIcon />
                    {t('upload.cameraBtn')}
                  </button>
                  <button
                    type="button"
                    className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--lg"
                    disabled={busy}
                    onClick={() => pickerInputRef.current?.click()}
                  >
                    <UploadFileIcon />
                    {t('upload.pickerBtn')}
                  </button>
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept={CAPTURE_ACCEPT}
                    capture="environment"
                    className="mo-cap__sr"
                    aria-label={t('upload.cameraBtn')}
                    data-testid="capture-camera-input"
                    onChange={(e) => {
                      addFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <input
                    ref={pickerInputRef}
                    type="file"
                    multiple
                    accept={CAPTURE_ACCEPT}
                    className="mo-cap__sr"
                    aria-label={t('upload.pickerBtn')}
                    data-testid="capture-picker-input"
                    onChange={(e) => {
                      addFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </div>
                <p className="mo-cap-upload__hint">{t('upload.fileHint')}</p>

                {files.length > 0 && (
                  <ul className="mo-cap-files" aria-label={t('upload.selectedFiles', { count: files.length })}>
                    {files.map((item) => (
                      <li key={item.key} className="mo-cap-file">
                        {item.previewUrl ? (
                          <img src={item.previewUrl} alt="" className="mo-cap-file__thumb" />
                        ) : (
                          <span className="mo-cap-file__thumb">PDF</span>
                        )}
                        <div className="mo-cap-file__meta">
                          <span className="mo-cap-file__name">{item.file.name}</span>
                          <span className="mo-cap-file__size">{fileSizeLabel(item.file.size)}</span>
                        </div>
                        <button
                          type="button"
                          className="mo-cap-file__remove"
                          aria-label={t('upload.removeFile', { name: item.file.name })}
                          disabled={busy}
                          onClick={() => removeFile(item.key)}
                        >
                          <XMarkIcon />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="mo-cap-field">
                <label className="mo-cap-field__label" htmlFor={noteId}>{t('upload.noteLabel')}</label>
                <textarea
                  id={noteId}
                  className="mo-cap-textarea"
                  value={note}
                  maxLength={1000}
                  disabled={busy}
                  placeholder={t('upload.notePlaceholder')}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              {canProcess && (
                <label className="mo-cap-hr-box" htmlFor={hrCheckId}>
                  <input
                    id={hrCheckId}
                    type="checkbox"
                    checked={hrAttested}
                    disabled={busy}
                    onChange={(e) => setHrAttested(e.target.checked)}
                  />
                  <span>
                    <span className="mo-cap-hr-box__text">{t('upload.hrCheck')}</span>
                    <span className="mo-cap-hr-box__hint">{t('upload.hrCheckHint')}</span>
                  </span>
                </label>
              )}

              <div className="mo-cap-notice" role="note">
                <InfoCircleIcon />
                <span>{t('upload.calmNotice')}</span>
              </div>

              {errorKey && (
                <div className="mo-cap-notice mo-cap-notice--danger" role="alert">
                  <span>{t(errorKey as 'errors.generic')}</span>
                </div>
              )}

              <button
                type="submit"
                className="mo-cap__btn mo-cap__btn--primary mo-cap__btn--lg"
                disabled={busy}
              >
                {busy ? t('upload.submitting') : t('upload.submit')}
              </button>
            </div>
          </form>
        )}

        <p className="mo-cap-reassurance">{t('upload.reassurance')}</p>
      </div>
    </section>
  );
}
