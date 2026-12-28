import { useTranslation } from 'react-i18next';
// Sur le chantier (M-CW-30): the site chief's page, phone width first (Ali 19: same look, big clear buttons, icon
// + short word, few choices). ?p=<projectId> = one site (the only one opens by itself); three buttons: Demander
// (M-CW-22), Demandes (this site's requests), Stock (the site store, Utilisé / Compter for a stock.post holder).
import { chantiersGet, siteRequestsList } from '@erp/contract';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import { ck } from './logic';
import { requestPath, SitePicker, useMySites } from './requests';
import { StoreStock } from './store';
import { BigButton, Progress, RequestBadge } from './ui';

export type TerrainView = 'stock' | 'demandes';
export const terrainPath = (projectId: string, v?: TerrainView) => `/a/chantiers/terrain?p=${projectId}${v ? `&v=${v}` : ''}`;

export function TerrainPage() {
  const a = useAction();
  const [params] = useSearchParams();
  const projectId = params.get('p');
  const mine = useMySites();
  const only = !projectId && mine.data?.rows.length === 1 ? mine.data.rows[0]!.projectId : null;
  const id = projectId ?? only;
  return (
    <div className="o-cw-page o-cw-phone" data-bureau="list" data-std="">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-cw-phone__body">
        {id ? (
          <SiteHome key={id} projectId={id} view={(params.get('v') as TerrainView | null) ?? null} />
        ) : mine.isPending ? (
          <Loading rows={3} />
        ) : (
          <SitePicker basePath="/a/chantiers/terrain" />
        )}
      </div>
    </div>
  );
}

function SiteHome({ projectId, view }: { projectId: string; view: TerrainView | null }) {
  const label = useLabel();
  const { t } = useTranslation();
  const granted = usePermissions();
  const navigate = useNavigate();
  const q = useOp(chantiersGet, { projectId });
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Empty title={label(ck('terrain.notFoundTitle'))} help={label(ck('terrain.notFoundHelp'))} secondary={{ label: t('creation.back', { ns: 'views' }), onClick: () => void navigate('/a/chantiers/terrain') }} />;
  const s = q.data;
  const open = !s.archived && s.projectStatus !== 'closed' && s.projectStatus !== 'cancelled';
  return (
    <div className="o-cw-home">
      <header className="o-cw-home__head">
        <h2 className="o-cw-home__name">{s.name}</h2>
        {s.city && <span className="o-cw-muted">{s.city}</span>}
        <Progress bp={s.progress.physicalBp} />
      </header>
      <div className="o-cw-bigs">
        {open && grants(granted, ['site_requests.draft']) && <BigButton icon="ask" labelKey={ck('terrain.ask')} primary onClick={() => void navigate(`/a/chantiers/demande?p=${projectId}`)} />}
        <BigButton icon="list" labelKey={ck('terrain.requests')} onClick={() => void navigate(terrainPath(projectId, 'demandes'), { replace: true })} />
        <BigButton icon="box" labelKey={ck('terrain.stock')} onClick={() => void navigate(terrainPath(projectId, 'stock'), { replace: true })} />
      </div>
      {view === 'stock' && (
        <section aria-label={label(ck('terrain.stock'))}>
          <h3 className="o-cw-h3">{label(ck('terrain.stock'))}</h3>
          <StoreStock site={s} big />
        </section>
      )}
      {view === 'demandes' && <SiteRequests projectId={projectId} />}
    </div>
  );
}

function SiteRequests({ projectId }: { projectId: string }) {
  const label = useLabel();
  const q = useOp(siteRequestsList, { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 20, groupKey: null, projectId });
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.rows.length === 0) body = <Empty title={label(ck('requests.emptyTitle'))} help={label(ck('requests.emptyHelp'))} />;
  else
    body = (
      <ul className="o-cw-cards">
        {q.data.rows.map((r) => (
          <li key={r.id} className="o-cw-card">
            <Link className="o-cw-card__link" to={requestPath(r.id)}>
              <span className="o-cw-card__name">{r.displayNumber}</span>
              <RequestBadge status={r.status} />
              <span className="o-cw-muted" dir="ltr">
                {formatDateValue(r.createdAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );
  return (
    <section aria-label={label(ck('terrain.requests'))}>
      <h3 className="o-cw-h3">{label(ck('terrain.requests'))}</h3>
      {body}
    </section>
  );
}
