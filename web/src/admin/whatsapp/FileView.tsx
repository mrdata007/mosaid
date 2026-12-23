// The file of one message: a small photo (tap = full size), a voice player, a document to download. The bytes come through
// the guarded admin API and live in a blob: address for as long as the message is on screen.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog } from '../../views/dialog/Dialog';
import { formatBytes } from '../format';
import { useAdminSession } from '../session';
import { useDates, useT } from './i18n';
import { downloadName, fileNote, type WaMessage } from './model';

function save(url: string, name: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

/** The file's blob: address, asked at once (eager) or on demand. */
function useFile(id: string, eager: boolean) {
  const { api } = useAdminSession();
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const made = useRef<string | null>(null);
  const live = useRef(true);

  const load = useCallback(async (): Promise<string | null> => {
    if (made.current) return made.current;
    setState('loading');
    try {
      const blob = await api.getBlob(`/whatsapp/messages/${encodeURIComponent(id)}/file`);
      if (!live.current) return null;
      made.current ??= URL.createObjectURL(blob);
      setUrl(made.current);
      setState('idle');
      return made.current;
    } catch {
      if (live.current) setState('failed');
      return null;
    }
  }, [api, id]);

  useEffect(() => {
    live.current = true;
    if (eager) void load();
    return () => {
      live.current = false;
      if (made.current) URL.revokeObjectURL(made.current);
      made.current = null;
    };
  }, [eager, load]);
  return { url, state, load };
}

export function FileView({ message: m }: { message: WaMessage }) {
  const t = useT();
  const dates = useDates();
  const f = m.media;
  const stored = f?.status === 'stored';
  const { url, state, load } = useFile(m.id, stored && m.kind !== 'document');
  const [big, setBig] = useState(false);
  const note = f ? fileNote(f, t) : t('file.unavailable');
  const at = dates.time(m.at);

  if (note !== null || !f) {
    return (
      <p className="mo-wa-file-note">
        {t(`kind.${m.kind}`)}
        <br />
        {note}
      </p>
    );
  }
  const download = (
    <button type="button" className="o-btn o-btn--secondary mo-wa-tap" disabled={state === 'loading'} onClick={() => void load().then((u) => u && save(u, downloadName(m)))}>
      {t('file.download')}
    </button>
  );
  const failed = state === 'failed' && (
    <p className="mo-wa-file-note" role="alert">
      <span>{t('file.loadFailed')}</span>
      {m.kind !== 'document' && (
        <button type="button" className="o-btn o-btn--secondary mo-wa-tap" onClick={() => void load()}>
          {t('file.retry')}
        </button>
      )}
    </p>
  );

  if (m.kind === 'image') {
    return (
      <>
        {url ? (
          <button type="button" className="mo-wa-photo" aria-label={t('file.open')} onClick={() => setBig(true)}>
            <img src={url} alt={t('file.photoOf', { at })} />
          </button>
        ) : (
          !failed && <span className="mo-wa-photo mo-wa-photo--wait" aria-busy="true" />
        )}
        {failed}
        {big && url && (
          <Dialog
            title={t('file.photoOf', { at })}
            centered
            onClose={() => setBig(false)}
            buttons={[
              { label: t('file.close'), primary: true, onClick: () => setBig(false) },
              { label: t('file.download'), onClick: () => save(url, downloadName(m)) },
            ]}
          >
            <img className="mo-wa-big" src={url} alt={t('file.photoOf', { at })} />
          </Dialog>
        )}
      </>
    );
  }
  if (m.kind === 'audio') {
    return (
      <div className="mo-wa-voice">
        <span>{t('kind.audio')}</span>
        {url && f.mime !== 'audio/amr' && <audio controls preload="metadata" src={url} aria-label={t('file.voice', { at })} />}
        {failed}
        {download}
      </div>
    );
  }
  return (
    <div className="mo-wa-doc">
      <span className="mo-wa-doc__name" dir="auto">
        {f.fileName ?? t('kind.document')}
      </span>
      {f.bytes !== null && <span className="mo-wa-meta"><bdi dir="ltr">{formatBytes(f.bytes)}</bdi></span>}
      {failed}
      {download}
    </div>
  );
}
