// Phone-first Mosaid Capture upload screen (Section 4 & 4.1).
// Every upload enters the server's RH gatekeeper in 'pending' state (no client-side bypass).
import { FileUploadAnswer } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { request } from '../../api/client';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { formatNumber } from '../../i18n/format';
import { PageTitle } from '../page-title';
import { useToast } from '../../views/states/states';
import {
  CameraIcon,
  CheckCircleIcon,
  HandwrittenModeIcon,
  InfoCircleIcon,
  InvoiceModeIcon,
  ReceiptModeIcon,
  StockPhotoModeIcon,
  UploadFileIcon,
  XMarkIcon,
} from './icons';
import {
  CAPTURE_ACCEPT,
  CAPTURE_MODES,
  captureErrorKey,
  checkCaptureFileBeforeResize,
  MAX_CAPTURE_FILES,
  prepareCaptureFile,
} from './logic';
import { captureUpload, type CaptureMode } from './ops';
import { WhatsAppLinkCard } from './WhatsAppLinkCard';

interface SelectedFile {
  key: string;
  file: File;
  fileId: string;
  previewUrl: string | null;
}

/** The size of a chosen file, in the reader's units (« Ko », « ك.ب »). */
function fileSize(bytes: number): { key: 'b' | 'kb' | 'mb'; n: string } {
  if (bytes < 1024) return { key: 'b', n: String(bytes) };
  if (bytes < 1024 * 1024) return { key: 'kb', n: String(Math.round(bytes / 1024)) };
  return { key: 'mb', n: formatNumber(bytes / (1024 * 1024), { maximumFractionDigits: 1 }) };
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
  const queryClient = useQueryClient();
  const toast = useToast();

  const [mode, setMode] = useState<CaptureMode>('receipt');
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);

  const sendingRef = useRef(false);
  const eventIdRef = useRef<string>(crypto.randomUUID());
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const noteId = useId();

  // Revoke object URLs on unmount
  const filesRef = useRef<SelectedFile[]>([]);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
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
      const problem = checkCaptureFileBeforeResize(file);
      if (problem === 'heic_unsupported') {
        setErrorKey('errors.heicUnsupported');
        continue;
      }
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
      const previewUrl =
        file.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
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
    setErrorKey(null);
    setSentId(null);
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
        const prepared = await prepareCaptureFile(item.file);
        await request(() => upload(`/v1/files?id=${item.fileId}&kind=inbox`, prepared), FileUploadAnswer, false);
        fileIds.push(item.fileId);
      }
      const trimmed = note.trim();
      const created = await client.callOp(captureUpload, {
        clientEventId: eventIdRef.current,
        fileIds,
        note: trimmed === '' ? null : trimmed,
        mode,
      });
      await queryClient.invalidateQueries();
      toast.success(t('upload.sentTitle'));
      setSentId(created.id);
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
          <PageTitle id="cap-upload-title">{t('upload.title')}</PageTitle>
        </div>
        <Link to="/a/capture/a-valider" className="mo-cap__btn mo-cap__btn--secondary">
          {t('menu.review')}
        </Link>
      </div>

      <div className="mo-cap-upload">
        <div className="mo-cap-upload__hero">
          <h2 className="mo-cap-upload__heading">{t('upload.heroTitle')}</h2>
          <p className="mo-cap-upload__lead">{t('upload.heroSub')}</p>
        </div>

        {sentId ? (
          <div className="mo-cap-card mo-cap-sent" role="status">
            <span className="mo-cap-sent__icon">
              <CheckCircleIcon />
            </span>
            <div>
              <h3 className="mo-cap-empty__title">{t('upload.sentTitle')}</h3>
              <p className="mo-cap-empty__body">{t('upload.sentBodyWaitingHr')}</p>
            </div>
            <div className="mo-cap-sent__actions">
              <Link
                to={`/a/capture/a-valider?tab=waiting_hr&item=${encodeURIComponent(sentId)}`}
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
                    className={`mo-cap__btn ${files.length === 0 ? 'mo-cap__btn--primary' : 'mo-cap__btn--secondary'} mo-cap__btn--lg`}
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
                          <img
                            src={item.previewUrl}
                            alt={t('upload.previewAlt', { name: item.file.name })}
                            className="mo-cap-file__thumb"
                          />
                        ) : (
                          <span className="mo-cap-file__thumb">{t('upload.pdfBadge')}</span>
                        )}
                        <div className="mo-cap-file__meta">
                          <span className="mo-cap-file__name">{item.file.name}</span>
                          <span className="mo-cap-file__size">{t(`upload.size.${fileSize(item.file.size).key}`, { n: fileSize(item.file.size).n })}</span>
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

              <div className="mo-cap-notice" role="note">
                <InfoCircleIcon />
                <span>{t('upload.calmNotice')}</span>
              </div>

              {errorKey && (
                <div className="mo-cap-notice mo-cap-notice--danger" role="alert" data-testid="capture-upload-error">
                  <span>{t(errorKey as 'errors.generic')}</span>
                </div>
              )}

              <button
                type="submit"
                className={`mo-cap__btn ${files.length === 0 ? 'mo-cap__btn--secondary' : 'mo-cap__btn--primary'} mo-cap__btn--lg`}
                disabled={busy}
              >
                {busy ? t('upload.submitting') : t('upload.submit')}
              </button>
            </div>
          </form>
        )}

        <WhatsAppLinkCard />

        <p className="mo-cap-reassurance">{t('upload.reassurance')}</p>
      </div>
    </section>
  );
}
