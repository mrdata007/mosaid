// Shared shop / site device (0155): the faces of the people who may sign in here; tap yours, type your
// own PIN. A picture to pick from, not face recognition. The photos come with the device cookie only
// (GET /v1/shared-faces/:id, never cached); the PIN lives in this component's state while it is typed.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { PIN_LENGTH, PinField } from './PinField';
import { MAX_TRIES, useSession } from './session';
import { sharedFaceUrl, type FaceTile } from './web-api';

/** First word of the name: big and short on a tile. */
const shortName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** 1 or 2 initials when the person has no face photo (or the photo failed to load). */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 1).toUpperCase();
  return `${words[0]!.slice(0, 1)}${words[words.length - 1]!.slice(0, 1)}`.toUpperCase();
}

function Face({ tile, size }: { tile: FaceTile; size: 'tile' | 'big' }) {
  const [broken, setBroken] = useState(false);
  return broken || !tile.faceFileId ? (
    <span className={`mo-face mo-face--${size} mo-face--empty`} aria-hidden="true">
      {initialsOf(tile.displayName)}
    </span>
  ) : (
    <img className={`mo-face mo-face--${size}`} src={sharedFaceUrl(tile.faceFileId)} alt={''} onError={() => setBroken(true)} />
  );
}

export function FacePickerPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [faces, setFaces] = useState<FaceTile[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<FaceTile | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrong = useRef(0);

  const load = useCallback(() => {
    setLoadError(null);
    s.auth.faces().then(setFaces, (err: unknown) => {
      // The device is no longer the shared device (revoked, re-enrolled): show what it is now.
      if (err instanceof ApiFailure && err.status === 401) return void s.refresh();
      setLoadError(t(authErrorKey(err)));
    });
  }, [s, t]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- load() reads the tiles from the server; its setState runs after the answer
    load();
  }, [load]);

  function pick(tile: FaceTile) {
    wrong.current = 0;
    setPin('');
    setError(null);
    setLocked(false);
    setChosen(tile);
  }

  function back() {
    setChosen(null);
    setPin('');
    setError(null);
    setLocked(false);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!chosen || pin.length !== PIN_LENGTH || busy || locked) return;
    setBusy(true);
    setError(null);
    try {
      await s.auth.faceLogin(chosen.userId, pin);
      wrong.current = 0;
      await s.signedIn();
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'invalid_login') {
        wrong.current += 1;
        if (wrong.current >= MAX_TRIES) setLocked(true);
      }
      setError(t(authErrorKey(err)));
    } finally {
      setPin('');
      setBusy(false);
    }
  }

  if (chosen) {
    return (
      <AuthCard title={t('shared.pinTitle')}>
        <div className="mo-face-chosen">
          <Face tile={chosen} size="big" />
          <p className="mo-auth__hello">{t('login.hello', { name: chosen.displayName })}</p>
        </div>
        {locked ? (
          <p className="mo-auth__help" role="alert">
            {t('locked.help')}
          </p>
        ) : (
          <form onSubmit={submit} noValidate>
            <PinField label={t('pin.label')} value={pin} onChange={setPin} invalid={error !== null} autoFocus />
            <AuthError text={error} />
            <button className="mo-auth__submit" type="submit" disabled={pin.length !== PIN_LENGTH || busy}>
              {t('pin.submit')}
            </button>
          </form>
        )}
        <button className="mo-auth__secondary mo-face-back" type="button" onClick={back}>
          {t('shared.notMe')}
        </button>
      </AuthCard>
    );
  }

  return (
    <main className="mo-auth">
      <section className="mo-auth__card mo-auth__card--wide" aria-labelledby="mo-faces-title">
        <AuthLanguageToggle />
        <h1 id="mo-faces-title" className="mo-auth__title">
          {t('shared.title')}
        </h1>
        {loadError !== null ? (
          <>
            <AuthError text={loadError} />
            <button className="mo-auth__submit" type="button" onClick={load}>
              {t('states.retry', { ns: 'common' })}
            </button>
          </>
        ) : faces === null ? (
          <p className="mo-auth__help" aria-busy="true">
            {t('loading')}
          </p>
        ) : faces.length === 0 ? (
          <p className="mo-auth__help">{t('shared.empty')}</p>
        ) : (
          <>
            <p className="mo-auth__help">{t('shared.help')}</p>
            <ul className="mo-faces" aria-label={t('shared.title')}>
              {faces.map((f) => (
                <li key={f.userId}>
                  <button className="mo-faces__tile" type="button" onClick={() => pick(f)} aria-label={f.displayName}>
                    <Face tile={f} size="tile" />
                    <span className="mo-faces__name">{shortName(f.displayName)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </main>
  );
}
