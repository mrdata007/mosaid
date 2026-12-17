import { projectsCollaborators, projectsSetCollaborator, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading } from '../../views/states/states';
import { refusalOf, withProjectEvent } from './events';
import type { Project } from './projects';
import { Refusal } from './ui';

type Person = OpOutput<typeof projectsCollaborators>[number];

export function ProjectCollaborators({ rec }: { rec: Project }) {
  const [params, setParams] = useSearchParams();
  if (!rec.canManage || rec.filingVersion == null || rec.filingState === 'removed' || params.get('collaborators') !== '1') return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('collaborators');
    setParams(next, { replace: true });
  };
  return <Roster key={rec.id} rec={rec} close={close} />;
}

function Roster({ rec, close }: { rec: Project; close: () => void }) {
  const { t } = useTranslation('projet');
  const client = useApiClient();
  const cache = useQueryClient();
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const editable = rec.filingState === 'active';
  const people = useOp(projectsCollaborators, { projectId: rec.id, q: search.trim() || null }, { retry: false });
  const change = async (person: Person) => {
    if (sending.current || !editable) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const { userId, revision } = person;
      const assigned = !person.assigned;
      await withProjectEvent(`project.team.${rec.id}.${userId}.${revision}.${assigned}`, clientEventId =>
        client.callOp(projectsSetCollaborator, { projectId: rec.id, userId, revision, assigned, clientEventId }));
    } catch (e) {
      setError(e);
    } finally {
      await cache.invalidateQueries({ queryKey: [projectsCollaborators.name] });
      sending.current = false;
      setBusy(false);
    }
  };
  const group = (assigned: boolean) => {
    const rows = people.data?.filter(p => p.assigned === assigned) ?? [];
    const title = t(assigned ? 'team.assigned' : 'team.available');
    const action = t(assigned ? 'team.remove' : 'team.add');
    return (
      <section aria-label={title}>
        <h3>{title}</h3>
        {rows.length === 0 && <p>{t(assigned ? 'team.empty' : 'team.noMatch')}</p>}
        {rows.map(person => (
          <div key={person.userId} className="o-pj-member">
            <span><bdi>{person.name}</bdi> {!person.available && t('team.inactive')}</span>
            {editable && <button type="button" className="o-btn o-btn--link" disabled={busy}
              aria-label={`${action} ${person.name}`} onClick={() => void change(person)}>{action}</button>}
          </div>
        ))}
      </section>
    );
  };
  return (
    <Dialog title={t('smart.collaborators')} busy={busy} onClose={close}
      buttons={[{ label: i18n.t('dialog.close', { ns: 'views' }), onClick: close }]}>
      <strong><bdi>{rec.name}</bdi></strong>
      <p>{t('team.help')}</p>
      {editable && <label className="o-dialog__field">
        {t('team.search')}
        <input className="o-field__input" type="search" maxLength={60} value={search}
          onChange={e => setSearch(e.target.value)} disabled={busy} />
      </label>}
      {error != null && (refusalOf(error) === 'value_changed'
        ? <p role="alert">{t('team.changed')}</p>
        : <Refusal error={error} />)}
      {people.isPending ? <Loading /> : people.isError
        ? <ErrorState error={people.error} onRetry={() => void people.refetch()} hideForbiddenRetry />
        : <>{group(true)}{editable && group(false)}</>}
    </Dialog>
  );
}
