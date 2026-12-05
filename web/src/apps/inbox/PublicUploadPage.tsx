// W5-5c: Public unauthenticated upload page (/d/<token>).
// Mounted outside SessionGate in main.tsx: never reads or requires a session.
// Low-literacy mobile-first (375 px) + FR/AR RTL toggle + 4 type tiles + camera & file pickers
// + optional name/phone + neutral privacy notice (zero CNDP/certification claim) + big "Reçu".
import '../../i18n/ns/inbox';
import { FILE_MAX_BYTES } from '@erp/contract';
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiBase } from '../../api/transport';
import { applyDirection } from '../../i18n/direction';
import { setLanguage } from '../../i18n';
import { UPLOAD_ACCEPT, UPLOAD_MIMES } from './logic';
import './public-upload.css';

export type PublicTypeTile = 'facture' | 'bon_livraison' | 'document_rh' | 'autre';
const TILES: readonly PublicTypeTile[] = ['facture', 'bon_livraison', 'document_rh', 'autre'];

interface LinkMeta {
  companyName: string;
  label: string;
  maxFileBytes: number;
}

function TileIcon({ kind }: { kind: PublicTypeTile }) {
  if (kind === 'facture') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M6 2h9l5 5v15H6z" />
        <path d="M14 2v6h6" />
        <path d="M9 13h6M9 17h4" />
      </svg>
    );
  }
  if (kind === 'bon_livraison') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="2" y="7" width="13" height="10" rx="1" />
        <path d="M15 10h4l3 3v4h-7z" />
        <circle cx="6.5" cy="18.5" r="1.5" />
        <circle cx="18.5" cy="18.5" r="1.5" />
      </svg>
    );
  }
  if (kind === 'document_rh') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c0-3.5 3.1-6 7-6s7 2.5 7 6" />
      </svg>
    );
  }
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M4 6h16v12H4z" />
      <path d="M8 10h8M8 14h5" />
    </svg>
  );
}

export function PublicUploadPage({ token }: { token: string }) {
  const { t, i18n } = useTranslation('inbox');
  const nameId = useId();
  const phoneId = useId();
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [meta, setMeta] = useState<LinkMeta | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'unavailable' | 'off'>('loading');
  const [tile, setTile] = useState<PublicTypeTile>('facture');
  const [file, setFile] = useState<File | null>(null);
  const [senderName, setSenderName] = useState('');
  const [senderPhone, setSenderPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [received, setReceived] = useState(false);

  const isAr = i18n.language === 'ar';

  useEffect(() => {
    let active = true;
    const url = `${apiBase()}/v1/public/inbox-upload/${encodeURIComponent(token)}`;
    void fetch(url, { method: 'GET', credentials: 'omit', cache: 'no-store' })
      .then(async (res) => {
        if (!active) return;
        if (res.status === 503) {
          setLoadState('off');
          return;
        }
        if (!res.ok) {
          setLoadState('unavailable');
          return;
        }
        const data = (await res.json()) as LinkMeta;
        setMeta(data);
        setLoadState('ready');
      })
      .catch(() => {
        if (active) setLoadState('unavailable');
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function toggleLang() {
    const next = isAr ? 'fr' : 'ar';
    await setLanguage(next, document, '');
    applyDirection(document, '', next);
  }

  function onFilePicked(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    e.target.value = '';
    setErrorKey(null);
    if (!f) return;
    if (f.type && !(UPLOAD_MIMES as readonly string[]).includes(f.type)) {
      setErrorKey('publicUpload.errInvalidFile');
      return;
    }
    const max = meta?.maxFileBytes ?? FILE_MAX_BYTES;
    if (f.size < 1 || f.size > max) {
      setErrorKey(f.size > max ? 'publicUpload.errTooLarge' : 'publicUpload.errInvalidFile');
      return;
    }
    setFile(f);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setErrorKey('publicUpload.errNoFile');
      return;
    }
    setSubmitting(true);
    setErrorKey(null);
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/octet-stream',
        'x-inbox-type': tile,
        'x-inbox-filename': encodeURIComponent(file.name),
      };
      if (senderName.trim()) headers['x-inbox-sender-name'] = encodeURIComponent(senderName.trim());
      if (senderPhone.trim()) headers['x-inbox-sender-phone'] = encodeURIComponent(senderPhone.trim());

      const res = await fetch(`${apiBase()}/v1/public/inbox-upload/${encodeURIComponent(token)}`, {
        method: 'POST',
        credentials: 'omit',
        headers,
        body: file,
      });

      if (res.ok) {
        setReceived(true);
        setFile(null);
        return;
      }

      let code = '';
      try {
        const j = (await res.json()) as { code?: string };
        code = j.code ?? '';
      } catch {
        code = '';
      }

      if (res.status === 413 || code === 'too_large') setErrorKey('publicUpload.errTooLarge');
      else if (code === 'invalid_file') setErrorKey('publicUpload.errInvalidFile');
      else if (code === 'invalid_phone') setErrorKey('publicUpload.errInvalidPhone');
      else if (code === 'infected_file') setErrorKey('publicUpload.errInfected');
      else if (res.status === 429 || code === 'rate_limited') setErrorKey('publicUpload.errRateLimit');
      else if (code === 'quota_exceeded') setErrorKey('publicUpload.errQuota');
      else if (res.status === 503 || code === 'inbox_public_off' || code === 'scanner_unavailable') setErrorKey('publicUpload.serviceOff');
      else setErrorKey('publicUpload.errGeneric');
    } catch {
      setErrorKey('publicUpload.errGeneric');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="o-pub-upload" dir={isAr ? 'rtl' : 'ltr'} lang={isAr ? 'ar' : 'fr'}>
      <main className="o-pub-upload__card">
        <header className="o-pub-upload__head">
          <div className="o-pub-upload__brand">
            <h1 className="o-pub-upload__company">{meta ? meta.companyName : t('publicUpload.title')}</h1>
            <p className="o-pub-upload__label">{meta ? meta.label : t('publicUpload.subtitle')}</p>
          </div>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => void toggleLang()}>
            {t('publicUpload.langSwitch')}
          </button>
        </header>

        {loadState === 'loading' && (
          <p className="o-inbox__muted" role="status">
            {t('publicUpload.loading')}
          </p>
        )}

        {loadState === 'off' && (
          <p className="o-pub-upload__error" role="alert">
            {t('publicUpload.serviceOff')}
          </p>
        )}

        {loadState === 'unavailable' && (
          <p className="o-pub-upload__error" role="alert">
            {t('publicUpload.unavailable')}
          </p>
        )}

        {loadState === 'ready' && received && (
          <section className="o-pub-upload__done" role="status">
            <div className="o-pub-upload__done-icon" aria-hidden="true">
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <path d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 className="o-pub-upload__done-title">{t('publicUpload.receivedTitle')}</h2>
            <p>{t('publicUpload.receivedBody', { company: meta?.companyName ?? '' })}</p>
            <button type="button" className="o-btn o-btn--primary o-pub-upload__submit" onClick={() => setReceived(false)}>
              {t('publicUpload.sendAnother')}
            </button>
          </section>
        )}

        {loadState === 'ready' && !received && (
          <form onSubmit={(e) => void onSubmit(e)} noValidate>
            <section>
              <h2 className="o-pub-upload__section-title">{t('publicUpload.chooseType')}</h2>
              <div className="o-pub-upload__tiles" role="group" aria-label={t('publicUpload.chooseType')}>
                {TILES.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="o-pub-upload__tile"
                    aria-pressed={tile === k}
                    data-tile={k}
                    onClick={() => setTile(k)}
                  >
                    <TileIcon kind={k} />
                    <span>{t(`publicUpload.tiles.${k}`)}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="o-pub-upload__pickers">
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="o-pub-upload__hidden"
                aria-label={t('publicUpload.takePhoto')}
                onChange={onFilePicked}
              />
              <input
                ref={fileRef}
                type="file"
                accept={UPLOAD_ACCEPT}
                className="o-pub-upload__hidden"
                aria-label={t('publicUpload.chooseFile')}
                onChange={onFilePicked}
              />
              <button type="button" className="o-btn o-btn--primary o-pub-upload__pick-btn" onClick={() => cameraRef.current?.click()}>
                {t('publicUpload.takePhoto')}
              </button>
              <button type="button" className="o-btn o-btn--secondary o-pub-upload__pick-btn" onClick={() => fileRef.current?.click()}>
                {t('publicUpload.chooseFile')}
              </button>
            </section>

            {file && (
              <div className="o-pub-upload__chosen" role="status">
                <span className="o-pub-upload__chosen-name">
                  <bdi dir="ltr">{t('publicUpload.selectedFile', { name: file.name })}</bdi>
                </span>
                <button type="button" className="o-btn o-btn--link" onClick={() => setFile(null)}>
                  {t('publicUpload.removeFile')}
                </button>
              </div>
            )}

            <section className="o-pub-upload__fields">
              <div className="o-pub-upload__field">
                <label htmlFor={nameId}>{t('publicUpload.senderName')}</label>
                <input
                  id={nameId}
                  type="text"
                  maxLength={120}
                  value={senderName}
                  placeholder={t('publicUpload.senderNamePlaceholder')}
                  onChange={(e) => setSenderName(e.target.value)}
                />
              </div>
              <div className="o-pub-upload__field">
                <label htmlFor={phoneId}>{t('publicUpload.senderPhone')}</label>
                <input
                  id={phoneId}
                  type="tel"
                  dir="ltr"
                  maxLength={40}
                  value={senderPhone}
                  placeholder={t('publicUpload.senderPhonePlaceholder')}
                  onChange={(e) => setSenderPhone(e.target.value)}
                />
              </div>
            </section>

            {errorKey && (
              <p className="o-pub-upload__error" role="alert">
                {t(errorKey as 'publicUpload.errGeneric')}
              </p>
            )}

            <p className="o-pub-upload__notice">{t('publicUpload.notice')}</p>

            <button type="submit" className="o-btn o-btn--primary o-pub-upload__submit" disabled={submitting}>
              {submitting ? t('publicUpload.submitting') : t('publicUpload.submit')}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
