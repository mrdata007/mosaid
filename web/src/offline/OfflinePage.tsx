// /hors-ligne: what waits on this phone, what the server refused and needs a decision, what the phone keeps.
import '../i18n/ns/offline';
import '../i18n/ns/views';
import { moroccoFormat } from '@erp/contract';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiFailure } from '../api/errors';
import { useApiClient } from '../api/query';
import { outboxSnapshot, subscribeOutbox } from '../apps/pointage/outbox';
import { useSession } from '../auth/session';
import { LOCALE } from '../i18n';
import { Shape } from '../mosaid/Shape';
import { Dialog } from '../views/dialog/Dialog';
import { Empty, useToast } from '../views/states/states';
import type { Engine, Kept } from './engine';
import { lastReadAhead, onNews, readAhead } from './start';
import { useEngine } from './use-engine';
import { PageTitle } from '../apps/page-title';
import './offline.css';

/** The refusals said in their own words; the figure moved = the person may insist (engine.resend). */
const WHY = {
  stale: 'why.changed',
  value_changed: 'why.changed',
  insufficient_stock: 'why.insufficient_stock',
  project_closed: 'why.closed',
  already_decided: 'why.closed',
  invalid_transition: 'why.closed',
  forbidden: 'why.forbidden',
  forbidden_role: 'why.forbidden',
  not_found: 'why.not_found',
  pin_required: 'why.pin_required',
  batch_required: 'why.batch_required',
} as const;
const whyKey = (code: string | undefined) => (code && code in WHY ? WHY[code as keyof typeof WHY] : 'why.other');
const moved = (k: Kept) => k.code === 'stale' || k.code === 'value_changed';

const time = (at: string | number, lang: string) =>
  moroccoFormat(lang === 'ar' ? 'ar-MA' : LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', numberingSystem: 'latn' })(new Date(at));

function What({ k }: { k: Kept }) {
  const { t, i18n } = useTranslation('offline');
  return (
    <div className="mo-offline-item__what">
      <span className="mo-offline-item__kind">{t(`kind.${k.info.kind}`)}</span>
      <strong dir="auto">{k.info.title}</strong>
      {k.info.amount && <bdi className="mo-offline-item__amount">{k.info.amount}</bdi>}
      <span className="mo-offline-item__more">
        {k.info.place && <bdi>{k.info.place}</bdi>}
        <time dateTime={k.at}>{time(k.at, i18n.language)}</time>
      </span>
    </div>
  );
}

function CheckItem({ k, engine, onDelete }: { k: Kept; engine: Engine; onDelete: () => void }) {
  const { t } = useTranslation('offline');
  const client = useApiClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const resend = async (insist: boolean) => {
    setBusy(true);
    try {
      await engine.resend(client, k.id, insist);
    } catch (e) {
      toast.warning(t(e instanceof ApiFailure && e.code === 'network' ? 'again.network' : 'again.refused'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="mo-offline-item" data-check="">
      <What k={k} />
      <p className="mo-offline-item__why">
        <Shape s="danger" />
        {t(whyKey(k.code))}
      </p>
      <div className="mo-offline-item__actions">
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void resend(moved(k))}>
          {t(moved(k) ? 'action.keepMine' : k.code === 'pin_required' ? 'action.pin' : 'action.retry')}
        </button>
        <Link className="o-btn o-btn--link" to={k.info.path}>
          {t('action.open')}
        </Link>
        <button type="button" className="o-btn o-btn--link" disabled={busy} onClick={onDelete}>
          {t('action.delete')}
        </button>
      </div>
    </li>
  );
}

function CopyBox({ engine, down }: { engine: Engine; down: boolean }) {
  const { t, i18n } = useTranslation('offline');
  const { shared } = useSession();
  const [last, setLast] = useState<number | null>(null);
  const [step, setStep] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  useEffect(() => {
    let live = true;
    const look = () => void lastReadAhead().then((at) => live && setLast(at));
    look();
    // the read-ahead that runs by itself may end while the page is open
    const off = onNews(look);
    return () => {
      live = false;
      off();
    };
  }, [step]);
  const refresh = async () => {
    setStep('busy');
    setStep((await readAhead(engine, true)) ? 'done' : 'failed');
  };
  return (
    <section className="mo-offline-box">
      <h2>{t('copy.title')}</h2>
      {shared ? (
        <p>{t('copy.shared')}</p>
      ) : (
        <>
          <p>{t('copy.body')}</p>
          <p className="mo-offline-muted">{last === null ? t('copy.never') : t('copy.last', { when: time(last, i18n.language) })}</p>
          <button type="button" className="o-btn o-btn--secondary" disabled={down || step === 'busy'} onClick={() => void refresh()}>
            {t(step === 'busy' ? 'copy.refreshing' : 'copy.refresh')}
          </button>
          {(step === 'done' || step === 'failed') && <p role="status">{t(step === 'done' ? 'copy.done' : 'copy.failed')}</p>}
        </>
      )}
      <h2>{t('can.title')}</h2>
      <p>{t('can.yes')}</p>
      <p className="mo-offline-muted">{t('can.no')}</p>
    </section>
  );
}

export function OfflinePage() {
  const { t } = useTranslation('offline');
  const on = useEngine();
  const { pwa } = useSession();
  const [deleting, setDeleting] = useState<Kept | null>(null);
  const rollCalls = useSyncExternalStore(subscribeOutbox, outboxSnapshot).filter((e) => e.who === on?.state.person?.name).length;
  if (!on) {
    return (
      <div className="mo-offline">
        <PageTitle>{t('title')}</PageTitle>
        <Empty title={t('off.title')} help={t('off.help')} />
        <div className="o-state__actions">
          <Link className="o-btn o-btn--primary" to="/">
            {t('off.home')}
          </Link>
        </div>
      </div>
    );
  }
  const { engine, state } = on;
  const down = !state.reachable || state.unconfirmed;
  const mine = state.kept.filter((k) => k.who === state.person?.key);
  const waiting = mine.filter((k) => k.status === 'waiting');
  const check = mine.filter((k) => k.status === 'check');
  const others = new Map<string, { name: string; count: number }>();
  for (const k of state.kept) if (k.who !== state.person?.key) others.set(k.who, { name: k.whoName, count: (others.get(k.who)?.count ?? 0) + 1 });
  return (
    <div className="mo-offline">
      <PageTitle>{t('title')}</PageTitle>
      <div className="mo-offline-state" data-down={down || undefined} role="status">
        <Shape s={down ? 'warn' : 'ok'} />
        <div>
          <strong>{t(down ? 'state.offline' : 'state.online')}</strong>
          <p>{t(down ? 'state.offlineHelp' : 'state.onlineHelp')}</p>
        </div>
      </div>

      {check.length > 0 && (
        <section className="mo-offline-box" aria-labelledby="offline-check">
          <h2 id="offline-check">{t('check.title')}</h2>
          <p>{t('check.help')}</p>
          <ul className="mo-offline-list">
            {check.map((k) => (
              <CheckItem key={k.id} k={k} engine={engine} onDelete={() => setDeleting(k)} />
            ))}
          </ul>
        </section>
      )}

      <section className="mo-offline-box" aria-labelledby="offline-waiting">
        <h2 id="offline-waiting">{t('waiting.title')}</h2>
        {waiting.length + rollCalls === 0 && <p className="mo-offline-muted">{t('waiting.none')}</p>}
        {waiting.length > 0 && (
          <ul className="mo-offline-list">
            {waiting.map((k) => (
              <li key={k.id} className="mo-offline-item">
                <What k={k} />
                <div className="mo-offline-item__actions">
                  <Link className="o-btn o-btn--link" to={k.info.path}>
                    {t('action.open')}
                  </Link>
                  <button type="button" className="o-btn o-btn--link" onClick={() => setDeleting(k)}>
                    {t('action.delete')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {rollCalls > 0 && (
          <p>
            {t('waiting.rollCalls', { count: rollCalls })} <Link to="/a/pointage/appel">{t('waiting.openRollCalls')}</Link>
          </p>
        )}
        {waiting.length > 0 && (
          <button type="button" className="o-btn o-btn--primary" disabled={state.sending || state.unconfirmed} onClick={() => void engine.flush()}>
            {t(state.sending ? 'bar.sending' : 'send')}
          </button>
        )}
      </section>

      {others.size > 0 && (
        <section className="mo-offline-box" aria-labelledby="offline-others">
          <h2 id="offline-others">{t('others.title')}</h2>
          {[...others].map(([who, o]) => (
            <p key={who}>{t('others.help', { name: o.name || t('others.someone'), count: o.count })}</p>
          ))}
        </section>
      )}

      {pwa === 'on' && <CopyBox engine={engine} down={down} />}

      {deleting && (
        <Dialog
          title={t('delete.title')}
          onClose={() => setDeleting(null)}
          buttons={[
            {
              label: t('action.delete'),
              destructive: true,
              onClick: () => {
                void engine.discard(deleting.id);
                setDeleting(null);
              },
            },
            { label: t('delete.keep'), onClick: () => setDeleting(null) },
          ]}
        >
          <p>{t('delete.body', { what: [deleting.info.title, deleting.info.amount].filter(Boolean).join(' · ') })}</p>
        </Dialog>
      )}
    </div>
  );
}
