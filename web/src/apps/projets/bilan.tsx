// M-PR-60 Bilan and the Journal tab of a project (Verdict PJ1 W8b). The Bilan exists in the page only for
// costs.view (the form does not draw the tab otherwise, so nothing is fetched); every figure is projects.sheet's,
// formatted, never added up here (rule 2). The "other" cost lines (projects.cost_lines) carry their kind, set line
// by line with projects.assign_run (decision 7). The Journal (projects.manage) pages with `before` = the last item
// (rule 7); an amount is shown only when the server sends one. L9: a cost line and a journal row open their source
// record when the web has a screen for it (documents/logic.ts recordPath) and the person may open it; else plain text.
import { CostKind, moroccoFormat, projectsCostLines, projectsJournal, projectsSetCostKind, projectsSheet, z, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { recordPath } from '../documents/logic';
import { useOpenable } from '../links';
import { grants } from '../permissions';
import { costBasisMarkerText, formatBp, formatMinutes, isFrozen, nextBefore } from './logic';
import type { Project } from './projects';
import { pk, Refusal } from './ui';

type Sheet = OpOutput<typeof projectsSheet>;
type Kind = z.infer<typeof CostKind>;
type JournalItem = OpOutput<typeof projectsJournal>[number];
const KINDS = ['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other'] as const satisfies readonly Kind[];
/** What a line can be filed under: the sheet's kinds, and bought materials / labour (1627: both in the sheet's "other"). */
const CHOICES: readonly Kind[] = ['materials', 'labour', ...KINDS];
const PAGE = 20;

/** The Bilan's rows: label key + planned + actual centimes (null = no figure), straight from the sheet (pure). */
export function bilanRows(s: Sheet): { id: string; planned: number | null; actual: number | null }[] {
  return [
    { id: 'materials', planned: s.planned.materialCentimes, actual: s.actual.materialsCentimes },
    { id: 'labour', planned: s.planned.labourCentimes, actual: s.actual.labourCentimes },
    { id: 'overhead', planned: s.planned.overheadCentimes, actual: null },
    { id: 'other', planned: s.planned.otherCentimes, actual: s.actual.otherCentimes },
    { id: 'total', planned: s.planned.totalCentimes, actual: s.actual.totalCostCentimes },
  ];
}

/** Where a journal row's record opens (pure): null for the project itself and for a type the web has no screen for. */
export function journalPath(it: { recordType: string; recordId: string }, projectId: string): string | null {
  if (it.recordType === 'project' && it.recordId === projectId) return null;
  return recordPath(it.recordType, it.recordId);
}

/** Where a cost line's document opens (pure): the supplier bill or the expense; null for a switch adjustment line. */
export function costLinePath(l: { source: string; docId: string }): string | null {
  if (l.source === 'cost_basis_switch') return null;
  return recordPath(l.source === 'supplier_invoice_line' ? 'supplier_invoice' : l.source, l.docId);
}

/** The text, as a link when its target opens for this person. */
function Opens({ to, children }: { to: string | null; children: ReactNode }) {
  const open = useOpenable();
  const path = open(to);
  return path ? (
    <Link className="o-link" to={path}>
      {children}
    </Link>
  ) : (
    <>{children}</>
  );
}

function Amount({ c }: { c: number | null }) {
  return c === null ? null : <Money centimes={c} />;
}

export function BilanPanel({ rec }: { rec: Project }) {
  const label = useLabel();
  const sheet = useOp(projectsSheet, { projectId: rec.id });
  const lines = useOp(projectsCostLines, { projectId: rec.id });
  if (sheet.isPending) return <Loading rows={5} />;
  if (sheet.isError) return <ErrorState hideForbiddenRetry error={sheet.error} onRetry={() => void sheet.refetch()} />;
  const s = sheet.data;
  const basisNote = costBasisMarkerText(rec.costBasisMarker, rec.costBasisSwitchDate);
  return (
    <div className="o-pj-tab o-pj-bilan">
      {basisNote && (
        <p className="o-form-banner o-pj-basis-note" role="status" data-tone="info">
          {basisNote}
        </p>
      )}
      <div className="o-pj-table-wrap" tabIndex={0} role="region" aria-label={label(pk('tabs.bilan'))}>
        <table className="o-pj-sheet" aria-label={label(pk('tabs.bilan'))}>
          <thead>
            <tr>
              <th />
              <th className="o-pj-num">{label(pk('bilan.planned'))}</th>
              <th className="o-pj-num">{label(pk('bilan.actual'))}</th>
            </tr>
          </thead>
          <tbody>
            {bilanRows(s).map((r) => (
              <tr key={r.id} data-row={r.id}>
                <th scope="row">{label(pk(`bilan.rows.${r.id}`))}</th>
                <td className="o-pj-num">
                  <Amount c={r.planned} />
                </td>
                <td className="o-pj-num">
                  <Amount c={r.actual} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="o-pj-facts">
        <div>
          <dt>{label(pk('bilan.labourDetail'))}</dt>
          <dd>
            <span dir="ltr">{formatMinutes(s.actual.timesheetMinutes)}</span>
            <Money centimes={s.actual.timesheetLabourCentimes} />
          </dd>
        </div>
        <div>
          <dt>{label(pk('bilan.stepLabour'))}</dt>
          <dd>
            <Money centimes={s.actual.stepLabourCentimes} />
          </dd>
        </div>
        {(s.actual.attendanceLabourCentimes ?? 0) > 0 && (
          <div>
            <dt>{label(pk('bilan.attendanceLabour'))}</dt>
            <dd><Money centimes={s.actual.attendanceLabourCentimes ?? 0} /></dd>
          </div>
        )}
        {s.actual.salePriceCentimes !== null && (
          <div>
            <dt>{label(pk('bilan.salePrice'))}</dt>
            <dd>
              <Money centimes={s.actual.salePriceCentimes} />
            </dd>
          </div>
        )}
        {s.actual.grossMarginCentimes !== null && (
          <div data-row="margin">
            <dt>{label(pk('bilan.margin'))}</dt>
            <dd>
              <Money centimes={s.actual.grossMarginCentimes} />
              <span dir="ltr">{formatBp(s.actual.grossMarginBp)}</span>
            </dd>
          </div>
        )}
        {s.planned.frozen === null && (
          <div>
            <dt>{label(pk('bilan.budget'))}</dt>
            <dd>{label(pk('bilan.notFrozen'))}</dd>
          </div>
        )}
      </dl>
      <h3 className="o-pj-sub">{label(pk('bilan.otherTitle'))}</h3>
      <div className="o-pj-table-wrap" tabIndex={0}>
        <table className="o-pj-sheet o-pj-kinds">
          <tbody>
            {KINDS.map((k) => (
              <tr key={k}>
                <th scope="row">{label(pk(`kinds.${k}`))}</th>
                <td className="o-pj-num">
                  <Money centimes={s.actual.otherByKind[k]} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lines.isPending ? <Loading rows={2} /> : lines.isError ? <ErrorState hideForbiddenRetry error={lines.error} onRetry={() => void lines.refetch()} /> : <CostLines rec={rec} lines={lines.data} />}
    </div>
  );
}

function CostLines({ rec, lines }: { rec: Project; lines: OpOutput<typeof projectsCostLines> }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canSet = grants(granted, ['projects.assign_run']) && !isFrozen(rec.status);
  if (lines.length === 0) return <Empty help={label(pk('bilan.noLines'))} />;
  const set = async (l: (typeof lines)[number], kind: Kind | null) => {
    if (l.source === 'cost_basis_switch') return;
    setBusy(l.id);
    setError(null);
    try {
      await client.callOp(projectsSetCostKind, { source: l.source, id: l.id, kind });
      await queryClient.invalidateQueries({ queryKey: [projectsCostLines.name] });
      await queryClient.invalidateQueries({ queryKey: [projectsSheet.name] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="o-pj-table-wrap" tabIndex={0}>
        <table className="o-pj-lines o-pj-costs">
          <thead>
            <tr>
              <th>{label(pk('columns.date'))}</th>
              <th>{label(pk('columns.costLabel'))}</th>
              <th>{label(pk('columns.kind'))}</th>
              <th className="o-pj-num">{label(pk('columns.amount'))}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const isSwitch = l.source === 'cost_basis_switch';
              return (
                <tr key={`${l.source}:${l.id}:${l.kind}`}>
                  <td dir="ltr">{l.docDate ? formatDateValue(l.docDate) : ''}</td>
                  <td>
                    <Opens to={costLinePath(l)}>{isSwitch ? label(pk('sources.cost_basis_switch')) : (l.label ?? label(pk(`sources.${l.source}`)))}</Opens>
                  </td>
                  <td>
                    {canSet && !isSwitch ? (
                      <select className="o-field__input" aria-label={label(pk('columns.kind'))} value={l.kindSet ? l.kind : ''} disabled={busy === l.id} onChange={(e) => void set(l, (e.target.value || null) as Kind | null)}>
                        <option value="">{i18n.t('kinds.defaultWith', { ns: 'projet', kind: label(pk(`kinds.${l.kind}`)) })}</option>
                        {CHOICES.map((k) => (
                          <option key={k} value={k}>
                            {label(pk(`kinds.${k}`))}
                          </option>
                        ))}
                      </select>
                    ) : (
                      label(pk(`kinds.${l.kind}`))
                    )}
                  </td>
                  <td className="o-pj-num">
                    <Money centimes={l.amountCentimes} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Refusal error={error} />
    </>
  );
}

// ---- Journal -----------------------------------------------------------------------------------------

function JournalPage({ projectId, before, last, onMore }: { projectId: string; before: { at: string; itemId: string } | null; last: boolean; onMore: (next: { at: string; itemId: string }) => void }) {
  const label = useLabel();
  const q = useOp(projectsJournal, { projectId, before, limit: PAGE });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState hideForbiddenRetry error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data;
  const next = nextBefore(items);
  return (
    <>
      {items.map((it) => (
        <JournalRow key={it.itemId} it={it} projectId={projectId} />
      ))}
      {last && items.length === PAGE && next && (
        <li className="o-pj-journal__more">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => onMore(next)}>
            {label('views:kanban.loadMore')}
          </button>
        </li>
      )}
    </>
  );
}

function JournalRow({ it, projectId }: { it: JournalItem; projectId: string }) {
  const { i18n: activeI18n } = useTranslation();
  const label = useLabel();
  const when = moroccoFormat(activeI18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { dateStyle: 'short', timeStyle: 'short' })(new Date(it.at));
  return (
    <li className="o-pj-journal__item" data-kind={it.kind}>
      <span className="o-pj-journal__when" dir="ltr">
        {when}
      </span>
      <span className="o-pj-journal__what">
        <Opens to={journalPath(it, projectId)}>
          <strong>{label(pk(`journal.${it.kind}`))}</strong>
          {it.label && <span> {it.label}</span>}
        </Opens>
        {it.body && <span className="o-pj-journal__body">{it.body}</span>}
      </span>
      {it.amountCentimes !== null && (
        <span className="o-pj-journal__amount">
          <Money centimes={it.amountCentimes} />
        </span>
      )}
      {it.authorName && <span className="o-pj-journal__who">{it.authorName}</span>}
    </li>
  );
}

export function JournalPanel({ rec }: { rec: Project }) {
  const label = useLabel();
  // one cursor per page loaded: the first page has none, each next one starts before the last item of the previous
  const [cursors, setCursors] = useState<({ at: string; itemId: string } | null)[]>([null]);
  return (
    <div className="o-pj-tab">
      <ol className="o-pj-journal" aria-label={label(pk('tabs.journal'))}>
        {cursors.map((c, i) => (
          <JournalPage key={c ? `${c.at}|${c.itemId}` : 'first'} projectId={rec.id} before={c} last={i === cursors.length - 1} onMore={(n) => setCursors([...cursors, n])} />
        ))}
      </ol>
    </div>
  );
}
