// Global search dialog (audit S2): one box, results grouped by record type, each a link to the record's screen.
// See global-search.ts for what is asked and how. Loaded on the first click of the navbar's magnifier (lazy).
import '../i18n/ns/views';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient } from '../api/query';
import { grantedRecordPath } from '../apps/record-links';
import { Dialog } from '../views/dialog/Dialog';
import { Loading } from '../views/states/states';
import { usePermissions, useShellConfig } from './context';
import { searchText, SEARCH_MIN, SOURCES, type Hit } from './global-search';
import './global-search.css';

const DEBOUNCE_MS = 250;

export default function GlobalSearch({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('shell');
  const { t: tv } = useTranslation('views');
  const client = useApiClient();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const [raw, setRaw] = useState('');
  const [asked, setAsked] = useState<string | null>(null);

  // one ask per pause in typing, not per key
  useEffect(() => {
    const text = searchText(raw);
    const id = window.setTimeout(() => setAsked(text), text === null ? 0 : DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [raw]);

  // only the sources whose screen this person may open
  const sources = SOURCES.filter((s) => grantedRecordPath(apps, granted, s.type, 'probe') !== null);
  const results = useQueries({
    queries: sources.map((s) => ({
      queryKey: ['global-search', s.id, asked] as const,
      queryFn: () => s.run(client, asked ?? ''),
      enabled: asked !== null,
      staleTime: 30_000,
      retry: false,
    })),
  });

  const groups = sources
    .map((s, i) => ({ source: s, hits: (results[i]?.data ?? []) as Hit[], pending: results[i]?.isPending === true && asked !== null }))
    .filter((g) => g.hits.length > 0);
  const waiting = asked !== null && results.some((r) => r.isPending);
  const typing = searchText(raw) !== asked;
  const allFailed = asked !== null && sources.length > 0 && results.every((r) => r.isError);
  const empty = asked !== null && !waiting && !typing && !allFailed && groups.length === 0;

  return (
    <Dialog title={t('search.title')} onClose={onClose} buttons={[{ label: t('search.close'), onClick: onClose }]}>
      <div className="o-gsearch">
        <input
          className="o-gsearch__input"
          type="search"
          role="searchbox"
          aria-label={t('search.title')}
          placeholder={t('search.placeholder')}
          maxLength={100}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
        />
        {asked === null && !waiting && <p className="o-gsearch__hint">{t('search.hint', { count: SEARCH_MIN })}</p>}
        {waiting && <Loading rows={1} />}
        {empty && <p className="o-gsearch__hint">{t('search.none')}</p>}
        {allFailed && !typing && (
          <p className="o-gsearch__hint" role="alert">
            {t('search.failed')}
          </p>
        )}
        <div className="o-gsearch__results" aria-live="polite" data-stale={typing || undefined}>
          {groups.map(({ source, hits }) => (
            <section key={source.id} className="o-gsearch__group" aria-label={tv(`chatter.recordTypes.${source.type}` as 'chatter.recordTypes.quote')}>
              <h3 className="o-gsearch__heading">{tv(`chatter.recordTypes.${source.type}` as 'chatter.recordTypes.quote')}</h3>
              <ul className="o-gsearch__list">
                {hits.map((h) => {
                  const to = grantedRecordPath(apps, granted, source.type, h.id);
                  return (
                    <li key={h.id}>
                      {to ? (
                        <Link className="o-gsearch__hit" to={to} onClick={onClose}>
                          <span className="o-gsearch__title">{h.title}</span>
                          {h.detail && <span className="o-gsearch__detail">{h.detail}</span>}
                        </Link>
                      ) : (
                        <span className="o-gsearch__hit">
                          <span className="o-gsearch__title">{h.title}</span>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
