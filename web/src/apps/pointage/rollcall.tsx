// M-PT-01 Appel du jour (plan-construction M-CH-20, C-6): the site chief's roll call on the site phone, phone width
// first. One site and one day (today or the 7 days before): a grid of faces, three big buttons each (Présent /
// ½ journée / Absent), overtime by +30 min steps, "Ajouter un journalier" (journalier.tsx), Enregistrer
// (attendance.sheet_save) and Signer (save if changed, then attendance.sheet_sign: the API asks the chief's PIN).
// A signed / validated sheet is read only; a sheet refused by the office opens again with the office's reason.
// What the site sees: names, faces, trade, a red "Sans CNSS" chip. Never a CIN, a CNSS number, a rate or a gross.
import { attendanceList, attendanceSheetSave, attendanceSheetSign, chantiersList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { withEvent } from './events';
import { AddWorkerDialog } from './journalier';
import {
  addDays,
  attendanceSheetGetLocal,
  countMarks,
  dayLabel,
  daysInput,
  faces,
  formatMinutes,
  marksFrom,
  pickDay,
  refusalOf,
  rollCallDays,
  sameMarks,
  type DayState,
  type Face,
  type Mark,
  type Marks,
  type Refusal,
} from './logic';
import { FacePhoto, RefusalLine, SheetBadge } from './ui';
import './pointage.css';

export interface SiteOption {
  id: string;
  name: string;
}

/**
 * The sites the caller may call the roll for. With sites.view: chantiers.list (row rule: owner, sites.view_all,
 * members). A shared site phone holds attendance.draft only (sites.view is not shop-safe): the sites of its
 * sheets (attendance.list, shop-safe). Gap: no shop-safe "my sites" read for a site phone with no sheet yet.
 */
export function useSites(): { sites: SiteOption[]; isPending: boolean; error: unknown; refetch: () => void } {
  const granted = usePermissions();
  const bySites = granted.has('sites.view');
  const list = useOp(chantiersList, { filters: ['active'], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 80, groupKey: null }, { enabled: bySites });
  const sheets = useOp(attendanceList, { projectId: null, statuses: [], from: null, to: null, limit: 200 }, { enabled: !bySites });
  const q = bySites ? list : sheets;
  const sites = useMemo<SiteOption[]>(() => {
    if (bySites) return (list.data?.rows ?? []).filter((r) => !r.archived).map((r) => ({ id: r.projectId, name: r.name }));
    const seen = new Map<string, string>();
    for (const s of sheets.data ?? []) if (!seen.has(s.projectId)) seen.set(s.projectId, s.projectName);
    return [...seen.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [bySites, list.data, sheets.data]);
  return { sites, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const STATES: DayState[] = ['present', 'demi', 'absent'];
const OT_STEP = 30;
const OT_MAX = 480;

function FaceCard({ face, mark, editable, onMark }: { face: Face; mark: Mark | undefined; editable: boolean; onMark: (m: Mark | undefined) => void }) {
  const { t } = useTranslation('pointage');
  const ot = mark?.overtimeMinutes ?? 0;
  return (
    <li className="o-pt-face" data-state={mark?.state ?? 'none'} data-face={face.key}>
      <div className="o-pt-face__who">
        <FacePhoto path={face.facePhotoPath} name={face.displayName} size="lg" />
        <div className="o-pt-face__text">
          <span className="o-pt-face__name">{face.displayName}</span>
          {face.trade && <span className="o-pt-face__trade">{face.trade}</span>}
          <span className="o-pt-face__chips">
            {face.proposed && (
              <span className="o-pt-chip" data-tone="info">
                {t('roll.new')}
              </span>
            )}
            {face.noCnss && (
              <span className="o-pt-chip" data-tone="danger">
                {t('roll.noCnss')}
              </span>
            )}
          </span>
        </div>
      </div>
      <div className="o-pt-face__states" role="group" aria-label={face.displayName}>
        {STATES.map((s) => (
          <button
            key={s}
            type="button"
            className="o-pt-state"
            data-s={s}
            aria-pressed={mark?.state === s}
            disabled={!editable}
            onClick={() => onMark(mark?.state === s ? undefined : { state: s, overtimeMinutes: s === 'absent' ? 0 : ot })}
          >
            <span className="o-pt-state__dot" aria-hidden="true" />
            {t(`state.${s}`)}
          </button>
        ))}
      </div>
      {mark && mark.state !== 'absent' && (
        <div className="o-pt-face__ot">
          <span className="o-pt-face__ot-label">{t('roll.overtime')}</span>
          <button type="button" className="o-pt-step" aria-label={t('roll.otLess', { name: face.displayName })} disabled={!editable || ot <= 0} onClick={() => onMark({ ...mark, overtimeMinutes: Math.max(0, ot - OT_STEP) })}>
            {t('roll.minus')}
          </button>
          <output className="o-pt-face__ot-value" aria-live="polite">
            {formatMinutes(ot)}
          </output>
          <button type="button" className="o-pt-step" aria-label={t('roll.otMore', { name: face.displayName })} disabled={!editable || ot >= OT_MAX} onClick={() => onMark({ ...mark, overtimeMinutes: Math.min(OT_MAX, ot + OT_STEP) })}>
            {t('roll.plus')}
          </button>
        </div>
      )}
    </li>
  );
}

/** The roll call of one site and day. */
function Sheet({ siteId, siteName, day }: { siteId: string; siteName: string; day: string }) {
  const { t } = useTranslation('pointage');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useOp(attendanceSheetGetLocal, { projectId: siteId, workDate: day });
  // the site's team: the faces of its previous sheet
  const prevList = useOp(attendanceList, { projectId: siteId, statuses: [], from: null, to: addDays(day, -1), limit: 1 });
  const prevDay = prevList.data?.[0]?.workDate ?? null;
  const prev = useOp(attendanceSheetGetLocal, { projectId: siteId, workDate: prevDay ?? day }, { enabled: prevDay !== null });
  const [edit, setEdit] = useState<{ key: string; marks: Marks } | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<'save' | 'sign' | null>(null);
  const [refusal, setRefusal] = useState<{ r: Refusal; what: 'save' | 'sign' } | null>(null);
  const sending = useRef(false);
  const viewKey = `${siteId}|${day}`;

  if (q.isPending || (prevDay !== null && prev.isPending) || prevList.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data === null) return <Empty title={t('roll.noSite')} />;
  const view = q.data;
  const sheet = view.sheet;
  const base = marksFrom(view);
  const marks = edit && edit.key === viewKey ? edit.marks : base;
  const dirty = !sameMarks(marks, base);
  const editable = !sheet || sheet.status === 'brouillon' || sheet.status === 'rejete';
  const { team, others } = faces(view, prevDay ? (prev.data?.days ?? []) : []);
  const shown = showOthers ? [...team, ...others] : team;
  const c = countMarks(marks, shown.length);
  const setMark = (key: string, m: Mark | undefined) => {
    const next = { ...marks };
    if (m) next[key] = m;
    else delete next[key];
    setEdit({ key: viewKey, marks: next });
    setRefusal(null);
  };

  /** attendance.sheet_save with the event id of this content; answers the sheet id. */
  const save = async (): Promise<string> => {
    const days = daysInput(marks);
    const out = await withEvent(`save|${viewKey}|${JSON.stringify(days)}`, (clientEventId, deviceAt) =>
      client.callOp(attendanceSheetSave, { clientEventId, projectId: siteId, workDate: day, deviceAt, proofPhotoPath: null, days }),
    );
    return out.id;
  };

  const run = async (what: 'save' | 'sign') => {
    if (sending.current) return;
    sending.current = true;
    setBusy(what);
    setRefusal(null);
    try {
      let sheetId = sheet?.id ?? null;
      if (dirty || !sheetId || sheet?.status === 'rejete') sheetId = await save();
      if (what === 'sign') await withEvent(`sign|${sheetId}`, (clientEventId) => client.callOp(attendanceSheetSign, { clientEventId, sheetId: sheetId! }));
      await queryClient.invalidateQueries();
      setEdit(null);
      toast.success(t(what === 'sign' ? 'roll.signed' : 'roll.saved'));
    } catch (e) {
      const r = refusalOf(e);
      setRefusal({ r, what });
      if (r === 'invalid_transition' || r === 'invalid_event' || r === 'other') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };

  const marked = c.present + c.demi + c.absent;
  return (
    <div className="o-pt-roll">
      <header className="o-pt-roll__head">
        <div className="o-pt-roll__title">
          <h2 className="o-pt-roll__site">{siteName}</h2>
          <SheetBadge status={sheet?.status ?? null} />
        </div>
        {editable && (
          <button type="button" className="o-btn o-btn--secondary o-pt-big" onClick={() => setAdding(true)}>
            <span aria-hidden="true" className="o-pt-plus" />
            {t('roll.addWorker')}
          </button>
        )}
      </header>
      {sheet?.status === 'signe' && <p className="o-pt-note" data-tone="info">{sheet.signedAtLocal ? t('roll.signedNoteAt', { name: sheet.signedByName ?? '', time: sheet.signedAtLocal }) : t('roll.signedNote', { name: sheet.signedByName ?? '' })}</p>}
      {sheet?.status === 'valide' && <p className="o-pt-note" data-tone="success">{t('roll.validNote', { name: sheet.validatedByName ?? '' })}</p>}
      {sheet?.status === 'rejete' && (
        <p className="o-pt-note" data-tone="danger" role="status">
          {t('roll.rejectedNote', { note: sheet.rejectNote ?? '' })}
        </p>
      )}
      {shown.length === 0 ? (
        <Empty title={t('roll.noFaces')} help={editable ? t('roll.noFacesHelp') : undefined} />
      ) : (
        <ul className="o-pt-grid" aria-label={t('roll.grid')}>
          {shown.map((f) => (
            <FaceCard key={f.key} face={f} mark={marks[f.key]} editable={editable} onMark={(m) => setMark(f.key, m)} />
          ))}
        </ul>
      )}
      {others.length > 0 && !showOthers && (
        <button type="button" className="o-btn o-btn--link o-pt-others" onClick={() => setShowOthers(true)}>
          {t('roll.others', { count: others.length })}
        </button>
      )}
      <footer className="o-pt-bar">
        <p className="o-pt-bar__counts" role="status">
          {t('roll.counts', { present: c.present, demi: c.demi, absent: c.absent })}
          {c.unmarked > 0 && <span className="o-pt-bar__left">{t('roll.unmarked', { count: c.unmarked })}</span>}
        </p>
        {refusal?.what === 'sign' && refusal.r === 'forbidden' ? (
          <p className="o-pt-refusal" role="alert">
            {t('roll.signForbidden')}
          </p>
        ) : (
          <RefusalLine refusal={refusal?.r ?? null} />
        )}
        {editable && (
          <div className="o-pt-bar__buttons">
            <button type="button" className="o-btn o-btn--secondary o-pt-big" disabled={busy !== null || (!dirty && sheet?.status !== 'rejete')} onClick={() => void run('save')}>
              {t('roll.save')}
            </button>
            <button type="button" className="o-btn o-btn--primary o-pt-big" disabled={busy !== null || marked === 0} onClick={() => void run('sign')}>
              {busy === 'sign' ? t('roll.signing') : t('roll.sign')}
            </button>
          </div>
        )}
      </footer>
      {adding && (
        <AddWorkerDialog
          siteId={siteId}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            void queryClient.invalidateQueries();
          }}
        />
      )}
    </div>
  );
}

export function RollCallPage() {
  const { t } = useTranslation('pointage');
  const a = useAction();
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  const { sites, isPending, error, refetch } = useSites();
  const days = rollCallDays();
  const day = pickDay(params.get('d'));
  const siteId = sites.find((s) => s.id === params.get('site'))?.id ?? sites[0]?.id ?? null;
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    p.set(k, v);
    setParams(p, { replace: true });
  };

  let body;
  if (isPending) body = <Loading rows={6} />;
  else if (error) body = <ErrorState error={error} onRetry={refetch} />;
  else if (!siteId) body = <Empty title={t('roll.noSites')} help={t('roll.noSitesHelp')} />;
  else body = <Sheet key={`${siteId}|${day}`} siteId={siteId} siteName={sites.find((s) => s.id === siteId)?.name ?? ''} day={day} />;

  return (
    <div className="o-list-view o-pt">
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />}
        middle={
          <div className="o-pt-pick" role="group" aria-label={t('roll.pick')}>
            {sites.length > 1 && (
              <select className="o-field__input o-pt-pick__site" aria-label={t('roll.site')} value={siteId ?? ''} onChange={(e) => set('site', e.target.value)}>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <select className="o-field__input o-pt-pick__day" aria-label={t('roll.day')} value={day} onChange={(e) => set('d', e.target.value)}>
              {days.map((d, i) => (
                <option key={d} value={d}>
                  {i === 0 ? t('roll.today', { day: dayLabel(d) }) : i === 1 ? t('roll.yesterday', { day: dayLabel(d) }) : dayLabel(d)}
                </option>
              ))}
            </select>
          </div>
        }
      />
      <div className="o-content">{body}</div>
    </div>
  );
}
