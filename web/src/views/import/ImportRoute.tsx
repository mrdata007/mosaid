// The import screens inside an action (shell/ActionPage): `?import=new` makes the job id once, when the screen
// opens, and keeps it in the address (a reload or a retry reuses it); `?import=<id>` opens that job (resume);
// `?import=recent` lists the recent imports of the target. Lists name their target (ListViewDef.importTarget);
// a record page (price list, tender) passes `&target=` and its id fills the target's record option.
// Lazy chunk: nothing here is in the first load.
import '../../i18n/ns/views';
import { useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { ControlPanel } from '../ControlPanel';
import { Loading } from '../states/states';
import { ImportHistory } from './ImportHistory';
import { ImportScreen } from './ImportScreen';
import { canImport } from './access';
import { IMPORT_PARAM, IMPORT_TARGET_PARAM, isJobId } from './route';

export default function ImportRoute({ target }: { target: string }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const granted = usePermissions();
  const [params, setParams] = useSearchParams();
  const value = params.get(IMPORT_PARAM) ?? '';
  const location = useLocation();
  const unuploaded = (location.state as { unuploadedImport?: string } | null)?.unuploadedImport === value;

  // the list (or the record) as it was, without the import
  const backTo = useMemo(() => {
    const p = new URLSearchParams(params);
    p.delete(IMPORT_PARAM);
    p.delete(IMPORT_TARGET_PARAM);
    const q = p.toString();
    return `/a/${a.app.id}/${a.actionId}${a.recordId ? `/${encodeURIComponent(a.recordId)}` : ''}${q ? `?${q}` : ''}`;
  }, [params, a.app.id, a.actionId, a.recordId]);

  const open = useCallback(
    (v: string, replace: boolean, newJob = false) => {
      const p = new URLSearchParams(params);
      p.set(IMPORT_PARAM, v);
      setParams(p, { replace, state: newJob ? { unuploadedImport: v } : null });
    },
    [params, setParams],
  );

  // the job id is made once, here, and written into the address before anything is sent. "Nouvel import"
  // replaces the old job's entry too (replace), so Back leads to the list, not to the closed job.
  useEffect(() => {
    if (value === 'new') open(crypto.randomUUID(), true, true);
  }, [value, open]);

  const crumbs: Crumb[] = [...a.crumbs.map((c, i) => (i === a.crumbs.length - 1 ? { label: c.label, to: backTo } : c)), { label: t(value === 'recent' ? 'import.crumbRecent' : 'import.crumb') }];

  let body;
  if (!canImport(granted, target)) body = <p className="o-import__note">{t('import.notAllowed')}</p>;
  else if (value === 'recent') body = <ImportHistory onOpen={(id) => open(id, false)} />;
  else if (isJobId(value))
    body = (
      <ImportScreen
        key={value}
        jobId={value}
        target={target}
        recordId={a.recordId}
        backTo={backTo}
        onNewJob={() => open('new', true)}
        onFirstUpload={unuploaded ? () => open(value, true) : undefined}
      />
    );
  else body = <Loading rows={4} />;

  return (
    <div className="o-import-view">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content o-import-content">{body}</div>
    </div>
  );
}
