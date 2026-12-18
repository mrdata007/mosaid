// Global search dialog (audit S2): one box, results grouped by record type, each a link to the record's screen.
// See global-search.ts for what is asked and how. Loaded on the first click of the navbar's magnifier (lazy).
import '../i18n/ns/views';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient } from '../api/query';
import { grantedRecordPath } from '../apps/record-links';
import { Dialog } from '../views/dialog/Dialog';
import { SearchIcon } from '../views/icons';
import { Loading } from '../views/states/states';
import { useHiddenActions } from '../apps/comptabilite/finance/agent-menu';
import { showStubs } from '../views/replica';
import { useLabel, usePermissions, useShellConfig } from './context';
import { AppIcon } from './AppIcon';
import { findPages } from './global-search-pages';
import { searchText, SEARCH_MIN, SOURCES, type Hit } from './global-search';
import { useMediaQuery } from '../styles/useMediaQuery';
import './global-search.css';

const DEBOUNCE_MS = 250;
const NO_HIDDEN: ReadonlySet<string> = new Set();

export default function GlobalSearch({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('shell');
  const { t: tv } = useTranslation('views');
  const client = useApiClient();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const financeHidden = useHiddenActions('comptabilite');
  const [raw, setRaw] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const narrow = useMediaQuery('(max-width: 47.99em)');

  // one ask per pause in typing, not per key
  useEffect(() => {
    const text = searchText(raw);
    const id = window.setTimeout(() => setAsked(text), text === null ? 0 : DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [raw]);

  // pages: instant, no ask; the menu's own visibility rule (global-search-pages.ts)
  const typed = searchText(raw);
  const shortcuts = raw.trim() === '';
  const pageGroup = shortcuts ? t('search.shortcuts') : t('search.pages');
  const pages = useMemo(
    () => findPages(apps, granted, shortcuts ? null : typed ?? '', label,
      (id) => (id === 'comptabilite' ? financeHidden : NO_HIDDEN), showStubs()),
    [shortcuts, typed, apps, granted, label, financeHidden],
  );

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

  const groups = (typed === null ? [] : sources)
    .map((s, i) => ({ source: s, hits: (results[i]?.data ?? []) as Hit[], pending: results[i]?.isPending === true && asked !== null }))
    .filter((g) => g.hits.length > 0);
  const waiting = typed !== null && asked !== null && results.some((r) => r.isPending);
  const typing = typed !== asked;
  const allFailed = asked !== null && sources.length > 0 && results.every((r) => r.isError);
  const empty = asked !== null && !waiting && !typing && !allFailed && groups.length === 0 && pages.length === 0;

  return (
    <Dialog title={t('search.title')} onClose={onClose} buttons={[{ label: t('search.close'), onClick: onClose }]}>
      <div className="o-gsearch">
        <div className="o-gsearch__field">
          <SearchIcon />
          <input
            className="o-gsearch__input"
            type="search"
            role="searchbox"
            aria-label={t('search.title')}
            placeholder={t(narrow ? 'search.placeholderShort' : 'search.placeholder')}
            maxLength={100}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
          />
        </div>
        {asked === null && !waiting && <p className="o-gsearch__hint">{t('search.hint', { count: SEARCH_MIN })}</p>}
        {waiting && <Loading rows={1} />}
        {empty && <p className="o-gsearch__hint">{t('search.none')}</p>}
        {allFailed && !typing && pages.length === 0 && (
          <p className="o-gsearch__hint" role="alert">
            {t('search.failed')}
          </p>
        )}
        <div className="o-gsearch__results" aria-live="polite" data-stale={(!shortcuts && typing) || undefined}>
          {pages.length > 0 && (
            <section className="o-gsearch__group" aria-label={pageGroup}>
              <h3 className="o-gsearch__heading">{pageGroup}</h3>
              <ul className="o-gsearch__list" data-shortcuts={shortcuts || undefined}>
                {pages.map((p) => {
                  const app = apps.find((a) => a.id === p.id.split('/')[0]);
                  return (
                    <li key={p.id}>
                      <Link className="o-gsearch__hit" to={p.to} onClick={onClose}>
                        {app && <AppIcon app={app} className="o-gsearch__icon" />}
                        <span className="o-gsearch__title">{p.title}</span>
                        {p.title !== p.detail && <span className="o-gsearch__detail">{p.detail}</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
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
