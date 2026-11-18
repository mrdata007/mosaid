// Marchés › Configuration (M-MP-90; Verdict MP1 W10b): the company's qualification certificates (C-11:
// company_qualifications.*, each checked by the Checker against the certificate) and the paper templates per nature
// (tender_templates.list / save; a template shipped by Mosaid carries "à vérifier" until the company edits it).
// Writes need tenders.manage (the action's right); refusals are said in plain words.
import { companyQualificationsDelete, companyQualificationsList, companyQualificationsRequestCheck, companyQualificationsSave, tenderTemplatesList, tenderTemplatesSave, VAULT_DOC_TYPES, type OpInput, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, parseDateText } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import { mk, mt, Refusal, Row, useWrite } from './ui';

type Qualification = OpOutput<typeof companyQualificationsList>[number];
type Template = OpOutput<typeof tenderTemplatesList>[number];
const NATURES = ['travaux', 'fournitures', 'services'] as const;
const ENVELOPES = ['administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere'] as const;
const ASKED = ['tous', 'attributaire'] as const;

// ---- qualifications ------------------------------------------------------------------------------------

type QDraft = { sectorCode: string; sectorLabel: string; qualificationCode: string; qualificationLabel: string; class: string; certificateNo: string; issuedOn: string; expiresOn: string };

/** The changed fields of a qualification (null when a date is not one). */
export function qualificationFields(d: QDraft, q: Qualification | null): OpInput<typeof companyQualificationsSave>['fields'] | null {
  const f: Record<string, unknown> = {};
  for (const k of ['sectorCode', 'sectorLabel', 'qualificationCode', 'qualificationLabel', 'class', 'certificateNo'] as const) {
    const v = d[k].trim();
    if (v !== (q?.[k] ?? '')) f[k] = v === '' && k !== 'sectorCode' ? null : v;
  }
  for (const k of ['issuedOn', 'expiresOn'] as const) {
    const v = parseDateText(d[k]);
    if (v === 'invalid') return null;
    if (v !== (q?.[k] ?? null)) f[k] = v;
  }
  return f as OpInput<typeof companyQualificationsSave>['fields'];
}

function QualificationDialog({ q, onClose }: { q: Qualification | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [d, setD] = useState<QDraft>({
    sectorCode: q?.sectorCode ?? '',
    sectorLabel: q?.sectorLabel ?? '',
    qualificationCode: q?.qualificationCode ?? '',
    qualificationLabel: q?.qualificationLabel ?? '',
    class: q?.class ?? '',
    certificateNo: q?.certificateNo ?? '',
    issuedOn: dateText(q?.issuedOn ?? null),
    expiresOn: dateText(q?.expiresOn ?? null),
  });
  const [bad, setBad] = useState(false);
  const set = (k: keyof QDraft) => (e: { target: { value: string } }) => (setD((x) => ({ ...x, [k]: e.target.value })), setBad(false));
  const submit = () => {
    const fields = qualificationFields(d, q);
    if (!d.sectorCode.trim() || fields === null) {
      setBad(true);
      return;
    }
    if (Object.keys(fields).length === 0) return onClose();
    void w.run(() => client.callOp(companyQualificationsSave, { ...(q ? { qualificationId: q.id } : {}), fields }), onClose);
  };
  const input = (k: keyof QDraft, labelKey: string, dir?: 'ltr') => <Row labelKey={mk(labelKey)}>{(id) => <input id={id} className="o-field__input" dir={dir} value={d[k]} onChange={set(k)} />}</Row>;
  return (
    <Dialog
      title={label(mk(q ? 'qualifications.edit' : 'qualifications.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('qualifications.save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {input('sectorCode', 'qualifications.sectorCode')}
      {input('sectorLabel', 'qualifications.sectorLabel')}
      {input('qualificationCode', 'qualifications.qualificationCode')}
      {input('qualificationLabel', 'qualifications.qualificationLabel')}
      {input('class', 'qualifications.class')}
      {input('certificateNo', 'qualifications.certificateNo', 'ltr')}
      {input('issuedOn', 'qualifications.issuedOn', 'ltr')}
      {input('expiresOn', 'qualifications.expiresOn', 'ltr')}
      {bad && (
        <p className="o-field__error" role="alert">
          {label(mk('qualifications.invalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

function Qualifications({ canWrite }: { canWrite: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const q = useOp(companyQualificationsList, {});
  const [editing, setEditing] = useState<Qualification | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Qualification | null>(null);
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('qualifications.empty'))} help={label(mk('qualifications.emptyHelp'))} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list" aria-label={label(mk('qualifications.title'))}>
          <thead>
            <tr>
              <th className="o-list__head">{label(mk('qualifications.sector'))}</th>
              <th className="o-list__head">{label(mk('qualifications.qualification'))}</th>
              <th className="o-list__head">{label(mk('qualifications.class'))}</th>
              <th className="o-list__head">{label(mk('qualifications.certificateNo'))}</th>
              <th className="o-list__head">{label(mk('qualifications.expiresOn'))}</th>
              <th className="o-list__head">{label(mk('qualifications.check'))}</th>
              {canWrite && <th className="o-list__head" aria-label={label(mk('qualifications.actions'))} />}
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="o-list__row">
                <td className="o-list__cell">{[r.sectorCode, r.sectorLabel].filter(Boolean).join(' — ')}</td>
                <td className="o-list__cell">{[r.qualificationCode, r.qualificationLabel].filter(Boolean).join(' — ')}</td>
                <td className="o-list__cell">{r.class}</td>
                <td className="o-list__cell" dir="ltr">
                  {r.certificateNo}
                </td>
                <td className="o-list__cell">
                  <span dir="ltr">{dateText(r.expiresOn)}</span>
                  {r.expired && (
                    <span className="o-mp-chip" data-tone="red">
                      {mt('qualifications.expired')}
                    </span>
                  )}
                </td>
                <td className="o-list__cell">
                  <span className="o-mp-check" data-state={r.checkState}>
                    {mt(`checkState.${r.checkState}`)}
                  </span>
                </td>
                {canWrite && (
                  <td className="o-list__cell o-mp-rowbtns">
                    {(r.checkState === 'none' || r.checkState === 'rejected') && (
                      <button type="button" className="o-btn o-btn--link" disabled={w.busy} onClick={() => void w.run(() => client.callOp(companyQualificationsRequestCheck, { qualificationId: r.id }), () => undefined, mk('check.asked'))}>
                        {label(mk('actions.requestCheck'))}
                      </button>
                    )}
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('qualifications.editOne', { name: r.sectorCode })} onClick={() => setEditing(r)}>
                      {label(mk('edit'))}
                    </button>
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('qualifications.deleteOne', { name: r.sectorCode })} onClick={() => setDeleting(r)}>
                      {label(mk('delete'))}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <section className="o-mp-config__block" aria-label={label(mk('qualifications.title'))}>
      <header className="o-mp-config__head">
        <h2 className="o-mp-config__title">{label(mk('qualifications.title'))}</h2>
        {canWrite && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing('new')}>
            {label(mk('qualifications.add'))}
          </button>
        )}
      </header>
      <p className="o-mp-muted">{label(mk('qualifications.help'))}</p>
      <Refusal error={w.error} />
      {body}
      {editing && <QualificationDialog q={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog
          title={label(mk('qualifications.deleteTitle'))}
          onClose={() => setDeleting(null)}
          buttons={[
            { label: label(mk('delete')), primary: true, disabled: w.busy, onClick: () => void w.run(() => client.callOp(companyQualificationsDelete, { qualificationId: deleting.id }), () => setDeleting(null), mk('deleted')) },
            { label: label('views:dialog.cancel'), onClick: () => setDeleting(null) },
          ]}
        >
          <p className="o-mp-dialog__text">{mt('qualifications.deleteBody', { name: [deleting.sectorCode, deleting.class].filter(Boolean).join(' · ') })}</p>
          <Refusal error={w.error} />
        </Dialog>
      )}
    </section>
  );
}

// ---- paper templates -----------------------------------------------------------------------------------

type TDraft = { nature: string; envelope: string; label: string; askedFrom: string; docType: string; active: boolean };

function TemplateDialog({ t, nature, onClose }: { t: Template | null; nature: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [d, setD] = useState<TDraft>({ nature: t?.nature ?? (nature === 'all' ? 'travaux' : nature), envelope: t?.envelope ?? 'administratif', label: t?.label ?? '', askedFrom: t?.askedFrom ?? 'tous', docType: t?.docType ?? '', active: t?.active ?? true });
  const [bad, setBad] = useState(false);
  const set = (k: keyof TDraft) => (e: { target: { value: string } }) => (setD((x) => ({ ...x, [k]: e.target.value })), setBad(false));
  const submit = () => {
    if (!d.label.trim()) {
      setBad(true);
      return;
    }
    const fields = {
      nature: d.nature as Template['nature'],
      envelope: d.envelope as Template['envelope'],
      label: d.label.trim(),
      askedFrom: d.askedFrom as Template['askedFrom'],
      docType: (d.docType || null) as OpInput<typeof tenderTemplatesSave>['fields']['docType'],
      active: d.active,
    };
    void w.run(() => client.callOp(tenderTemplatesSave, { ...(t ? { templateId: t.id } : {}), fields }), onClose);
  };
  const select = (k: 'nature' | 'envelope' | 'askedFrom' | 'docType', labelKey: string, values: readonly string[], prefix: string, empty = false) => (
    <Row labelKey={mk(labelKey)}>
      {(id) => (
        <select id={id} className="o-field__input" value={d[k]} onChange={set(k)}>
          {empty && <option value="">{mt('templates.noDocType')}</option>}
          {values.map((v) => (
            <option key={v} value={v}>
              {mt(`${prefix}.${v}`, { defaultValue: v })}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
  return (
    <Dialog
      title={label(mk(t ? 'templates.edit' : 'templates.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('qualifications.save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {select('nature', 'fields.nature', NATURES, 'nature')}
      {select('envelope', 'papers.envelope', ENVELOPES, 'envelope')}
      <Row labelKey={mk('papers.label')}>{(id) => <input id={id} className="o-field__input" maxLength={300} value={d.label} onChange={set('label')} />}</Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      {select('askedFrom', 'papers.askedFrom', ASKED, 'askedFrom')}
      {select('docType', 'templates.docType', VAULT_DOC_TYPES, 'docType', true)}
      <Row labelKey={mk('templates.active')}>{(id) => <input id={id} type="checkbox" checked={d.active} onChange={(e) => setD((x) => ({ ...x, active: e.target.checked }))} />}</Row>
      <Refusal error={w.error} />
    </Dialog>
  );
}

function Templates({ canWrite }: { canWrite: boolean }) {
  const label = useLabel();
  const [nature, setNature] = useState<string>('all');
  const q = useOp(tenderTemplatesList, { nature: nature === 'all' ? null : (nature as Template['nature']) });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('templates.empty'))} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list" aria-label={label(mk('templates.title'))}>
          <thead>
            <tr>
              <th className="o-list__head">{label(mk('fields.nature'))}</th>
              <th className="o-list__head">{label(mk('papers.envelope'))}</th>
              <th className="o-list__head">{label(mk('papers.label'))}</th>
              <th className="o-list__head">{label(mk('papers.askedFrom'))}</th>
              <th className="o-list__head">{label(mk('templates.docType'))}</th>
              <th className="o-list__head">{label(mk('templates.mark'))}</th>
              {canWrite && <th className="o-list__head" aria-label={label(mk('qualifications.actions'))} />}
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="o-list__row" data-inactive={!r.active || undefined}>
                <td className="o-list__cell">{mt(`nature.${r.nature}`)}</td>
                <td className="o-list__cell">{mt(`envelope.${r.envelope}`)}</td>
                <td className="o-list__cell">
                  {r.label}
                  {!r.active && <span className="o-mp-muted">{mt('templates.inactive')}</span>}
                </td>
                <td className="o-list__cell">{mt(`askedFrom.${r.askedFrom}`)}</td>
                <td className="o-list__cell">{r.docType ? mt(`docType.${r.docType}`, { defaultValue: r.docType }) : ''}</td>
                <td className="o-list__cell">
                  {r.toCheck && (
                    <span className="o-mp-chip" data-tone="orange" title={mt('templates.toCheckHelp')}>
                      {mt('templates.toCheck')}
                    </span>
                  )}
                </td>
                {canWrite && (
                  <td className="o-list__cell o-mp-rowbtns">
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('templates.editOne', { name: r.label })} onClick={() => setEditing(r)}>
                      {label(mk('edit'))}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <section className="o-mp-config__block" aria-label={label(mk('templates.title'))}>
      <header className="o-mp-config__head">
        <h2 className="o-mp-config__title">{label(mk('templates.title'))}</h2>
        <select className="o-field__input o-mp-config__nature" aria-label={label(mk('fields.nature'))} value={nature} onChange={(e) => setNature(e.target.value)}>
          <option value="all">{mt('templates.allNatures')}</option>
          {NATURES.map((n) => (
            <option key={n} value={n}>
              {mt(`nature.${n}`)}
            </option>
          ))}
        </select>
        {canWrite && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing('new')}>
            {label(mk('templates.add'))}
          </button>
        )}
      </header>
      <p className="o-mp-muted">{label(mk('templates.help'))}</p>
      {body}
      {editing && <TemplateDialog t={editing === 'new' ? null : editing} nature={nature} onClose={() => setEditing(null)} />}
    </section>
  );
}

/** M-MP-90 Configuration: qualifications, then paper templates. */
export function ConfigurationPage() {
  const a = useAction();
  const label = useLabel();
  const canWrite = grants(usePermissions(), ['tenders.manage']);
  return (
    <div className="o-list-view o-mp-page">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content o-mp-config">
        <Qualifications canWrite={canWrite} />
        <Templates canWrite={canWrite} />
      </div>
    </div>
  );
}
