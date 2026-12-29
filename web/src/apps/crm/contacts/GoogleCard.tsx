// The Google card above the list: connect, what was read and when, read again, connect again when Google cut the access,
// disconnect. Shown only when this server has Google switched on, or an account is still connected.
import { contactSourcesRefresh, contactSourcesStatus, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite, useOpMutation } from '../../../api/query';
import { useSession } from '../../../auth/session';
import { i18n } from '../../../i18n';
import { useLabel } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { RefreshIcon } from '../../../views/icons';
import { ErrorState, useToast } from '../../../views/states/states';
import { Shape } from '../../../mosaid/Shape';
import { ck } from '../logic';
import { googleDisconnect, googleStart } from './google-api';

type Status = OpOutput<typeof contactSourcesStatus>;

/** dd/mm/yyyy hh:mm, the numbers left to right in both languages. */
export function whenText(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `\u2066${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}\u2069`;
}

export function GoogleCard({ status }: { status: Status }) {
  const label = useLabel();
  const toast = useToast();
  const qc = useQueryClient();
  const { transport } = useSession();
  const refresh = useOpMutation(contactSourcesRefresh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [asking, ask] = useState(false);
  const g = status.google;
  if (!g && !status.googleAvailable) return null;
  const t = (k: string, o: Record<string, unknown> = {}) => i18n.t(`found.google.${k}` as 'found.google.connected', { ns: 'crm', ...o } as never) as unknown as string;

  async function connect() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await googleStart(transport); // the page is left: the button stays off
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await googleDisconnect(transport);
      ask(false);
      toast.success(label(ck('found.google.disconnected')));
      await refreshAfterWrite(qc);
    } catch (e) {
      ask(false);
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const again = () => {
    setError(null);
    refresh.mutate({}, { onError: setError, onSettled: () => void qc.invalidateQueries({ queryKey: [contactSourcesStatus.name] }) });
  };
  const notes = !g || g.broken ? [] : [
    ...(g.failing ? ['failing'] : []),
    ...(g.listFull ? ['listFull'] : []),
    ...(!g.hasContacts ? ['noContacts'] : []),
    ...(!g.hasOther ? ['noOther'] : []),
  ];
  const code = error instanceof ApiFailure ? error.code : null;
  return (
    <section className="o-crm-settings-row o-found-google" aria-labelledby="found-google">
      <div>
        <h2 id="found-google">{label(ck('found.google.title'))}</h2>
        {!g && <p>{label(ck('found.google.help'))}</p>}
        {g && <p className="o-found-google__who"><Shape s={g.broken ? 'danger' : 'ok'} />{t('connected', { email: `\u2068${g.email}\u2069` })}</p>}
        {g && !g.broken && (g.syncing || g.lastSyncAt) && (
          <p role="status">{g.syncing ? label(ck('found.google.syncing')) : t('last', { when: whenText(g.lastSyncAt!) })}</p>
        )}
        {g?.broken && <p className="o-found-google__warn">{label(ck('found.google.broken'))}</p>}
        {notes.map((n) => <p key={n}>{label(ck(`found.google.${n}`))}</p>)}
        {error !== null && <ErrorState error={error} message={code === 'google_failed' ? label(ck('found.back.google_failed')) : code === 'google_unavailable' ? label(ck('found.back.google_unavailable')) : undefined} />}
      </div>
      <div className="o-found-google__actions">
        {(!g || g.broken) && status.googleAvailable && (
          <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void connect()}>{label(ck(g ? 'found.google.reconnect' : 'found.google.connect'))}</button>
        )}
        {g && !g.broken && (
          <button type="button" className="o-btn o-btn--secondary" disabled={busy || g.syncing || refresh.isPending} onClick={again}><RefreshIcon />{label(ck('found.google.refresh'))}</button>
        )}
        {g && <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => ask(true)}>{label(ck('found.google.disconnect'))}</button>}
      </div>
      {asking && (
        <Dialog title={label(ck('found.google.disconnectTitle'))} centered compact busy={busy} onClose={() => ask(false)} buttons={[
          { label: label('views:dialog.cancel'), onClick: () => ask(false) },
          { label: label(ck('found.google.disconnect')), destructive: true, disabled: busy, onClick: () => void disconnect() },
        ]}>
          <p>{label(ck('found.google.disconnectHelp'))}</p>
        </Dialog>
      )}
    </section>
  );
}
