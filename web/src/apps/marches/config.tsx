// Marchés › Configuration (M-MP-90; Verdict MP1 W10b): the company's qualification certificates (C-11:
// company_qualifications.*, each checked by the Checker against the certificate) and the paper templates per nature
// (tender_templates.list / save; a template shipped by Mosaid carries "à vérifier" until the company edits it).
// Writes need tenders.manage (the action's right); refusals are said in plain words.
// First section: Profil de recherche (M-MP-91, plan 2026-11-19 marches-recommendations §3.2): natures, usual size,
// caution ceiling, days, deadlines per week, Domaines / Mots à éviter / Zones as word chips (a region drops its
// préfectures and provinces in), importance per criterion. The whole profile is saved at once with the rev read;
// 409 stale = "Le profil a changé — rechargez" (the draft is kept until Recharger).
import {
  companyQualificationsDelete,
  companyQualificationsList,
  companyQualificationsRequestCheck,
  companyQualificationsSave,
  marchesRecoProfileGet,
  marchesRecoProfileSave,
  RECO_REGIONS,
  TRADE_CODES,
  tenderTemplatesList,
  tenderTemplatesSave,
  VAULT_DOC_TYPES,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { useState } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, normalizeDigits, parseDateText } from '../../views/form/parse';
import { CheckIcon, CloseIcon, PencilIcon, PlusIcon, SaveIcon, TrashIcon } from '../../views/icons';
import { InfoLabel } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import { BidPriceHelpSwitch } from './bid-price';
import { PublicBuyers } from './buyers';
import { addWords, CRITERIA, draftOf, profileInput, regionTerm, WEIGHTS, type ProfileDraft, type ProfileError, type TermDraft } from './reco-logic';
import { mk, mt, Refusal, Row, useWrite } from './ui';
import { TEMPLATE } from './refusals';

import './config.css';
import { tenderPaperLabel } from '../../i18n/seed-label';

const QUALIFICATIONS_ID = 'mp-qualifications';

const sections = [
  ['mp-profile', 'profile'], [QUALIFICATIONS_ID, 'qualifications'], ['mp-buyers', 'buyers'], ['mp-templates', 'templates'],
] as const;

const profileSections = [
  ['mp-domaines', 'domains'], ['mp-trades', 'trades'], ['mp-zones', 'areas'], ['mp-importance', 'criteria'],
] as const;

function jumpTo(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView?.({ block: 'start' });
}

function SectionLinks({ buyers, loaded }: { buyers: boolean; loaded: boolean }) {
  const items = sections.filter(([, key]) => buyers || key !== 'buyers');
  const choices = loaded ? [sections[0], ...profileSections, ...items.slice(1)] : items;
  return (
    <nav className="o-mp-sections" aria-label={mt('configNav.label')}>
      {items.map(([id, key]) => (
        <button type="button" key={id} onClick={() => jumpTo(id)}>{mt(`configNav.${key}`)}</button>
      ))}
      <select className="o-field__input" value="" aria-label={mt('configNav.label')} onChange={(e) => jumpTo(e.target.value)}>
        <option value="" disabled>{mt('configNav.jump')}</option>
        {choices.map(([id, key]) => <option key={id} value={id}>{mt(`configNav.${key}`)}</option>)}
      </select>
    </nav>
  );
}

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
  const invalidField = bad && (!d.sectorCode.trim() ? 'sectorCode' : parseDateText(d.issuedOn) === 'invalid' ? 'issuedOn' : 'expiresOn');
  const input = (k: keyof QDraft, dir: 'auto' | 'ltr' = 'auto') => (
    <Row labelKey={mk(`qualifications.${k}`)}>
      {(id) => (
        <>
          <input
            id={id} className="o-field__input" dir={dir} required={k === 'sectorCode'}
            value={d[k]} onChange={set(k)}
            placeholder={k === 'issuedOn' || k === 'expiresOn' ? label(mk('dates.placeholder')) : undefined}
            ref={invalidField === k ? (el) => el?.focus() : undefined}
            aria-invalid={invalidField === k || undefined}
            aria-describedby={invalidField === k ? `${id}-error` : undefined}
          />
          {invalidField === k && (
            <span id={`${id}-error`} className="o-field__error" role="alert">
              {k === 'sectorCode' ? label('views:form.required') : label(mk('qualifications.invalid'))}
            </span>
          )}
        </>
      )}
    </Row>
  );
  return (
    <Dialog compact
      title={label(mk(q ? 'qualifications.edit' : 'qualifications.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('qualifications.save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-mp-config__pair">{input('sectorCode')}{input('sectorLabel')}</div>
      <div className="o-mp-config__pair">{input('qualificationCode')}{input('qualificationLabel')}</div>
      <div className="o-mp-config__pair">{input('class')}{input('certificateNo', 'ltr')}</div>
      <div className="o-mp-config__pair">{input('issuedOn', 'ltr')}{input('expiresOn', 'ltr')}</div>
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
  const add = canWrite ? { label: label(mk('qualifications.add')), onClick: () => setEditing('new') } : undefined;
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('qualifications.empty'))} help={canWrite ? label(mk('qualifications.emptyHelp')) : undefined} action={add} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list o-mp-qualifications" aria-label={label(mk('qualifications.title'))}>
          <thead>
            <tr>
              <th scope="col">{label(mk('qualifications.qualification'))}</th>
              <th scope="col">{label(mk('qualifications.class'))}</th>
              <th scope="col">{label(mk('qualifications.certificateNo'))}</th>
              <th scope="col">{label(mk('qualifications.expiresOn'))}</th>
              <th scope="col">{label(mk('qualifications.check'))}</th>
              {canWrite && <th scope="col"><span className="o-sr-only">{label(mk('qualifications.actions'))}</span></th>}
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="o-list__row">
                <td className="o-list__cell">
                  <strong><bdi>{normalizeDigits([r.qualificationCode, r.qualificationLabel].filter(Boolean).join(' · ') || r.sectorCode)}</bdi></strong>
                  <span className="o-mp-detail">{label(mk('qualifications.sector'))} <bdi>{normalizeDigits([r.sectorCode, r.sectorLabel].filter(Boolean).join(' · '))}</bdi></span>
                </td>
                <td className="o-list__cell">
                  <span className="o-mp-mobile-title">{label(mk('qualifications.class'))}</span>
                  <bdi>{normalizeDigits(r.class ?? '—')}</bdi>
                </td>
                <td className="o-list__cell">
                  <span className="o-mp-mobile-title">{label(mk('qualifications.certificateNo'))}</span>
                  <bdi dir="ltr">{normalizeDigits(r.certificateNo ?? '—')}</bdi>
                  {r.issuedOn && <span className="o-mp-detail">{label(mk('qualifications.issuedOn'))} <bdi dir="ltr">{dateText(r.issuedOn)}</bdi></span>}
                </td>
                <td className="o-list__cell">
                  <span className="o-mp-mobile-title">{label(mk('qualifications.expiresOn'))}</span>
                  <bdi dir="ltr">{dateText(r.expiresOn) || '—'}</bdi>
                  {r.expired && <span className="o-mp-chip" data-tone="red">{mt('qualifications.expired')}</span>}
                </td>
                <td className="o-list__cell">
                  <span className="o-mp-check" data-state={r.checkState}>{mt(`checkState.${r.checkState}`)}</span>
                  {canWrite && (r.checkState === 'none' || r.checkState === 'rejected') && (
                    <button type="button" className="o-btn o-btn--link" disabled={w.busy} onClick={() => void w.run(() => client.callOp(companyQualificationsRequestCheck, { qualificationId: r.id }), () => undefined, mk('check.asked'))}>
                      {label(mk('actions.requestCheck'))}
                    </button>
                  )}
                </td>
                {canWrite && (
                  <td className="o-list__cell o-mp-rowbtns">
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('qualifications.editOne', { name: normalizeDigits(r.sectorCode) })} title={label(mk('edit'))} onClick={() => setEditing(r)}>
                      <PencilIcon />
                    </button>
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('qualifications.deleteOne', { name: normalizeDigits(r.sectorCode) })} title={label(mk('delete'))} onClick={() => setDeleting(r)}>
                      <TrashIcon />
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
    <section id={QUALIFICATIONS_ID} tabIndex={-1} className="o-mp-config__block" aria-label={label(mk('qualifications.title'))}>
      <header className="o-mp-config__head">
        <h2 className="o-mp-config__title">
          <InfoLabel text={label(mk('qualifications.title'))} info={label(mk('qualifications.info'))} />
        </h2>
        {add && q.data?.length !== 0 && (
          <button type="button" className="o-btn o-btn--secondary" onClick={add.onClick}>
            <PlusIcon /> {add.label}
          </button>
        )}
      </header>
      <p className="o-mp-muted">{label(mk('qualifications.help'))}</p>
      <Refusal error={w.error} />
      {body}
      {editing && <QualificationDialog q={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog compact
          title={label(mk('qualifications.deleteTitle'))}
          onClose={() => setDeleting(null)}
          buttons={[
            { label: label(mk('delete')), destructive: true, disabled: w.busy, onClick: () => void w.run(() => client.callOp(companyQualificationsDelete, { qualificationId: deleting.id }), () => setDeleting(null), mk('deleted')) },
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
    <Dialog compact
      title={label(mk(t ? 'templates.edit' : 'templates.add'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('qualifications.save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {select('nature', 'fields.nature', NATURES, 'nature')}
      {select('envelope', 'papers.envelope', ENVELOPES, 'envelope')}
      <Row labelKey={mk('papers.label')}>
        {(id) => (
          <>
            <input
              id={id} className="o-field__input" required dir="auto" maxLength={300} value={d.label} onChange={set('label')}
              ref={bad ? (el) => el?.focus() : undefined}
              aria-invalid={bad || undefined} aria-describedby={bad ? `${id}-error` : undefined}
            />
            {bad && <span className="o-field__error" id={`${id}-error`} role="alert">{label('views:form.required')}</span>}
          </>
        )}
      </Row>
      {select('askedFrom', 'papers.askedFrom', ASKED, 'askedFrom')}
      {select('docType', 'templates.docType', VAULT_DOC_TYPES, 'docType', true)}
      <label className="o-mp-profile__check">
        <input type="checkbox" checked={d.active} onChange={(e) => setD((x) => ({ ...x, active: e.target.checked }))} />
        <CheckIcon />
        {label(mk('templates.active'))}
      </label>
      <Refusal error={w.error} keys={TEMPLATE} />
    </Dialog>
  );
}

function Templates({ canWrite }: { canWrite: boolean }) {
  const label = useLabel();
  const [nature, setNature] = useState<string>('all');
  const q = useOp(tenderTemplatesList, { nature: nature === 'all' ? null : (nature as Template['nature']) });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const add = canWrite ? { label: label(mk('templates.add')), onClick: () => setEditing('new') } : undefined;
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('templates.empty'))} help={canWrite ? label(mk('templates.emptyHelp')) : undefined} action={add} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list o-mp-templates" aria-label={label(mk('templates.title'))}>
          <thead>
            <tr>
              <th scope="col">{label(mk('papers.label'))}</th>
              <th scope="col">{label(mk('fields.nature'))}</th>
              <th scope="col">{label(mk('papers.askedFrom'))}</th>
              <th scope="col">{label(mk('templates.docType'))}</th>
              {canWrite && <th scope="col"><span className="o-sr-only">{label(mk('qualifications.actions'))}</span></th>}
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="o-list__row" data-inactive={!r.active || undefined}>
                <td className="o-list__cell">
                  <strong><bdi>{normalizeDigits(tenderPaperLabel(r.label))}</bdi>{!r.active && mt('templates.inactive')}</strong>
                  <span className="o-mp-detail">{mt(`envelope.${r.envelope}`)}</span>
                  {r.toCheck && (
                    <span className="o-mp-chip" data-tone="orange" title={mt('templates.toCheckHelp')}>
                      {mt('templates.toCheck')}
                    </span>
                  )}
                </td>
                <td className="o-list__cell">{mt(`nature.${r.nature}`)}</td>
                <td className="o-list__cell">
                  <span className="o-mp-mobile-title">{label(mk('papers.askedFrom'))}</span>
                  {mt(`askedFrom.${r.askedFrom}`)}
                </td>
                <td className="o-list__cell">
                  <span className="o-mp-mobile-title">{label(mk('templates.docType'))}</span>
                  {r.docType ? mt(`docType.${r.docType}`, { defaultValue: r.docType }) : mt('templates.noDocType')}
                </td>
                {canWrite && (
                  <td className="o-list__cell o-mp-rowbtns">
                    <button type="button" className="o-btn o-btn--link" aria-label={mt('templates.editOne', { name: normalizeDigits(tenderPaperLabel(r.label)) })} onClick={() => setEditing(r)}>
                      <PencilIcon /> {label(mk('edit'))}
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
    <section id="mp-templates" tabIndex={-1} className="o-mp-config__block" aria-label={label(mk('templates.title'))}>
      <header className="o-mp-config__head">
        <h2 className="o-mp-config__title">
          <InfoLabel text={label(mk('templates.title'))} info={label(mk('templates.info'))} />
        </h2>
        {add && q.data?.length !== 0 && (
          <button type="button" className="o-btn o-btn--secondary" onClick={add.onClick}>
            <PlusIcon /> {add.label}
          </button>
        )}
      </header>
      <p className="o-mp-muted">{label(mk('templates.help'))}</p>
      <div className="o-mp-config__nature" role="group" aria-label={label(mk('fields.nature'))}>
        {['all', ...NATURES].map((n) => (
          <button type="button" key={n} aria-pressed={nature === n} onClick={() => setNature(n)}>
            {n === 'all' ? mt('templates.allNatures') : mt(`nature.${n}`)}
          </button>
        ))}
      </div>
      {body}
      {editing && <TemplateDialog t={editing === 'new' ? null : editing} nature={nature} onClose={() => setEditing(null)} />}
    </section>
  );
}

// ---- M-MP-91 Profil de recherche (marches_reco.profile_get / profile_save) --------------------------------

const pk = (s: string) => mk(`reco.profile.${s}`);

/** A list of words as chips: × removes one, the box adds several (comma between them), 3–60 characters each. */
function WordList({ name, words, onChange, disabled }: { name: string; words: readonly string[]; onChange: (w: string[]) => void; disabled: boolean }) {
  const label = useLabel();
  const [text, setText] = useState('');
  const [refused, setRefused] = useState<string[]>([]);
  const add = () => {
    const r = addWords(words, text);
    setRefused(r.refused);
    setText('');
    if (r.words.length !== words.length) onChange(r.words);
  };
  return (
    <div className="o-mp-profile__wordlist">
      {words.length > 0 && (
        <ul className="o-mp-profile__words" aria-label={name}>
          {words.map((w) => (
            <li key={w} className="o-mp-profile__word">
              <bdi>{normalizeDigits(w)}</bdi>
              {!disabled && (
                <button type="button" aria-label={mt('reco.profile.removeWord', { word: normalizeDigits(w) })} onClick={() => onChange(words.filter((x) => x !== w))}>
                  <CloseIcon />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div className="o-mp-profile__add">
          <input
            className="o-field__input"
            aria-label={mt('reco.profile.addWord', { name })}
            placeholder={mt('configNav.wordHint')}
            dir="auto"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
          />
          <button type="button" className="o-btn o-btn--secondary" disabled={!text.trim()} onClick={add}>
            {label(pk('add'))}
          </button>
        </div>
      )}
      {refused.length > 0 && (
        <p className="o-field__error" role="alert">
          {mt('reco.profile.wordRefused', { words: refused.join(', ') })}
        </p>
      )}
    </div>
  );
}

function TermBlock({ t, kind, onChange, onRemove, disabled }: { t: TermDraft; kind: 'domaine' | 'zone'; onChange: (t: TermDraft) => void; onRemove: () => void; disabled: boolean }) {
  const label = useLabel();
  const name = t.label || label(pk(kind === 'domaine' ? 'newDomaine' : 'ownZone'));
  return (
    <div className="o-mp-profile__term" data-kind={kind}>
      <div className="o-mp-profile__term-head">
        <label>
          <span className="o-field__label">{label(pk(kind === 'domaine' ? 'domaineLabel' : 'zoneLabel'))}</span>
          <input className="o-field__input" dir="auto" required maxLength={80} value={t.label} disabled={disabled} onChange={(e) => onChange({ ...t, label: e.target.value })} />
        </label>
        {!disabled && (
          <button type="button" className="o-btn o-btn--link" aria-label={mt(kind === 'domaine' ? 'reco.profile.removeDomaine' : 'reco.profile.removeZone', { name })} onClick={onRemove}>
            {label(mk('delete'))}
          </button>
        )}
      </div>
      <WordList name={name} words={t.words} disabled={disabled} onChange={(words) => onChange({ ...t, words })} />
    </div>
  );
}

function ProfileForm({ pg, onReload }: { pg: OpOutput<typeof marchesRecoProfileGet>; onReload: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [d, setD] = useState<ProfileDraft>(() => draftOf(pg));
  const [baseRev, setBaseRev] = useState(pg.profile?.rev ?? 0);
  const [errors, setErrors] = useState<ProfileError[]>([]);
  const [region, setRegion] = useState('');
  const disabled = !pg.canManage;
  const set = <K extends keyof ProfileDraft>(k: K, v: ProfileDraft[K]) => (setD((x) => ({ ...x, [k]: v })), setErrors([]));
  const stale = w.error instanceof ApiFailure && w.error.code === 'stale';
  const save = () => {
    const r = profileInput(d, baseRev);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    void w.run(
      async () => setBaseRev((await client.callOp(marchesRecoProfileSave, r.input)).rev),
      () => undefined,
      pk('saved'),
    );
  };
  const text = (k: 'estMin' | 'estMax' | 'ceiling' | 'minDays' | 'maxSameWeek', numeric: 'decimal' | 'numeric') => {
    const range = (k === 'estMin' || k === 'estMax') && errors.includes('range');
    const error = errors.includes(k) ? k : range ? 'range' : undefined;
    return (
      <Row labelKey={pk(k)}>
        {(id) => (
          <>
            <input
              id={id} className="o-field__input" dir="ltr" inputMode={numeric} disabled={disabled}
              aria-invalid={error ? true : undefined} aria-describedby={error && `${id}-error`}
              value={d[k]} onChange={(e) => set(k, e.target.value)}
            />
            {error && <span className="o-field__error" id={`${id}-error`}>{mt(`reco.profile.error.${error}`)}</span>}
          </>
        )}
      </Row>
    );
  };
  const addRegion = () => {
    const t = regionTerm(region);
    if (t && !d.zones.some((z) => z.regionCode === t.regionCode)) set('zones', [...d.zones, t]);
    setRegion('');
  };
  return (
    <div className="o-mp-profile">
      {pg.profile === null && <p className="o-mp-muted">{label(pk('suggested'))}</p>}
      {pg.profile !== null && !pg.complete && (
        <p className="o-mp-chip o-mp-profile__incomplete" data-tone="orange">
          {label(pk('incomplete'))}
        </p>
      )}
      {disabled && <p className="o-mp-muted">{label(pk('readOnly'))}</p>}
      <div className="o-mp-profile__grid">
        <div className="o-field">
          <span className="o-field__label">{label(pk('natures'))}</span>
          <div className="o-field__value o-mp-profile__natures" role="group" aria-label={label(pk('natures'))} aria-invalid={errors.includes('natures') || undefined}>
            {NATURES.map((n) => (
              <label key={n} className="o-mp-profile__check">
                <input type="checkbox" aria-label={mt(`nature.${n}`)} disabled={disabled} checked={d.natures.includes(n)} onChange={(e) => set('natures', e.target.checked ? [...d.natures, n] : d.natures.filter((x) => x !== n))} />
                <CheckIcon />
                {mt(`nature.${n}`)}
              </label>
            ))}
          </div>
        </div>
        <fieldset className="o-mp-range o-mp-range--amount">
          <legend>{mt('configNav.amounts')}</legend>
          {text('estMin', 'decimal')}
          {text('estMax', 'decimal')}
          {text('ceiling', 'decimal')}
        </fieldset>
        <fieldset className="o-mp-range">
          <legend>{mt('timeGroup')}</legend>
          {text('minDays', 'numeric')}
          {text('maxSameWeek', 'numeric')}
        </fieldset>
      </div>

      <section className="o-mp-profile__group o-mp-profile__domains" id="mp-domaines" tabIndex={-1} aria-label={label(pk('domaines'))}>
        <div className="o-mp-profile__group-head">
          <h3 className="o-mp-profile__group-title">
            <InfoLabel text={label(pk('domaines'))} info={label(pk('domainesHelp'))} />
          </h3>
          {!disabled && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => set('domaines', [...d.domaines, { label: '', words: [], regionCode: null }])}>
              <PlusIcon /> {label(pk('addDomaine'))}
            </button>
          )}
        </div>
        {d.domaines.map((t, i) => (
          <TermBlock key={i} t={t} kind="domaine" disabled={disabled} onChange={(x) => set('domaines', d.domaines.map((y, j) => (j === i ? x : y)))} onRemove={() => set('domaines', d.domaines.filter((_, j) => j !== i))} />
        ))}
      </section>

      {/* tender agent V1: "Vos métiers" (big tiles, the closed list of knowledge/commun/notice-tags.yaml) */}
      <section className="o-mp-profile__group" id="mp-trades" tabIndex={-1} aria-label={label(pk('trades'))}>
        <h3 className="o-mp-profile__group-title">
          <InfoLabel text={label(pk('trades'))} info={label(pk('tradesHelp'))} />
        </h3>
        <div className="o-mp-profile__trades" role="group" aria-label={label(pk('trades'))}>
          {TRADE_CODES.map((c) => (
            <button
              key={c}
              type="button"
              className="o-mp-profile__trade"
              data-trade={c}
              aria-pressed={d.trades.includes(c)}
              disabled={disabled}
              onClick={() => set('trades', d.trades.includes(c) ? d.trades.filter((x) => x !== c) : [...d.trades, c])}
            >
              {mt(`noticeAi.trade.${c}`)}
            </button>
          ))}
        </div>
      </section>

      <section className="o-mp-profile__group" aria-label={label(pk('exclusion'))}>
        <h3 className="o-mp-profile__group-title">{label(pk('exclusion'))}</h3>
        <p className="o-mp-muted">{label(pk('exclusionHelp'))}</p>
        <WordList name={label(pk('exclusion'))} words={d.exclusion} disabled={disabled} onChange={(x) => set('exclusion', x)} />
      </section>

      <section className="o-mp-profile__group" id="mp-zones" tabIndex={-1} aria-label={label(pk('zones'))}>
        <h3 className="o-mp-profile__group-title">
          <InfoLabel text={label(pk('zones'))} info={label(pk('zonesHelp'))} />
        </h3>
        {!disabled && (
          <div className="o-mp-profile__add">
            <select className="o-field__input" aria-label={label(pk('region'))} value={region} onChange={(e) => setRegion(e.target.value)}>
              <option value="">{label(pk('pickRegion'))}</option>
              {RECO_REGIONS.map((r) => (
                <option key={r.code} value={r.code} disabled={d.zones.some((z) => z.regionCode === r.code)}>
                  {mt(`configRegion.${r.code}`, { defaultValue: r.name })}
                </option>
              ))}
            </select>
            <button type="button" className="o-btn o-btn--secondary" disabled={!region} onClick={addRegion}>
              <PlusIcon /> {label(pk('addRegion'))}
            </button>
            <button type="button" className="o-btn o-btn--secondary" onClick={() => set('zones', [...d.zones, { label: mt('reco.profile.ownZone'), words: [], regionCode: null }])}>
              {label(pk('addOwnZone'))}
            </button>
          </div>
        )}
        {d.zones.map((t, i) => (
          <TermBlock key={i} t={t} kind="zone" disabled={disabled} onChange={(x) => set('zones', d.zones.map((y, j) => (j === i ? x : y)))} onRemove={() => set('zones', d.zones.filter((_, j) => j !== i))} />
        ))}
      </section>

      <section className="o-mp-profile__group" id="mp-importance" tabIndex={-1} aria-label={label(pk('importance'))}>
        <h3 className="o-mp-profile__group-title">{label(pk('importance'))}</h3>
        <table className="o-mp-profile__weights" aria-label={label(pk('importance'))}>
          <tbody>
            {CRITERIA.map((c) => (
              <tr key={c}>
                <th scope="row">{mt(`reco.criterion.${c}`)}</th>
                {WEIGHTS.map((v) => (
                  <td key={v}>
                    <label className="o-mp-profile__check">
                      <input
                        type="radio"
                        name={`weight-${c}`}
                        aria-label={mt('reco.profile.weightOf', { criterion: mt(`reco.criterion.${c}`), weight: mt(`reco.profile.weight.${v}`) })}
                        disabled={disabled}
                        checked={d.weights[c] === v}
                        onChange={() => set('weights', { ...d.weights, [c]: v })}
                      />
                      {mt(`reco.profile.weight.${v}`)}
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="o-mp-profile__group" aria-label={label(pk('qualifications'))}>
        <h3 className="o-mp-profile__group-title">
          <InfoLabel text={label(pk('qualifications'))} info={label(pk('qualificationsHelp'))} />
        </h3>
        <div>
          <button type="button" className="o-btn o-btn--link" onClick={() => jumpTo(QUALIFICATIONS_ID)}>
            {label(pk('goQualifications'))}
          </button>
        </div>
      </section>

      {!disabled && (
        <div className="o-mp-profile__dock">
          {errors.length > 0 && (
            <ul className="o-field__error o-mp-profile__errors" role="alert">
              {errors.map((e) => (
                <li key={e}>{mt(`reco.profile.error.${e}`)}</li>
              ))}
            </ul>
          )}
          {stale ? (
            <p className="o-mp-refusal" role="alert">{label(pk('stale'))}</p>
          ) : (
            <Refusal error={w.error} />
          )}
          <nav className="o-mp-sections" aria-label={label(pk('title'))}>
            {profileSections.map(([id, key]) => (
              <button type="button" key={id} onClick={() => jumpTo(id)}>{mt(`configNav.${key}`)}</button>
            ))}
          </nav>
          <div className="o-mp-profile__actions">
            <button type="button" className={stale ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'} disabled={w.busy} onClick={save}>
              <SaveIcon /> {label(pk('save'))}
            </button>
            {stale && (
              <button type="button" className="o-btn o-btn--primary" onClick={onReload}>
                {label(pk('reload'))}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** One mounted profile keeps edits intact while moving between settings. */
export function ConfigurationPage() {
  const a = useAction();
  const permissions = usePermissions();
  const canWrite = grants(permissions, ['tenders.manage']);
  const buyers = grants(permissions, ['partners.view']);
  const label = useLabel();
  const q = useOp(marchesRecoProfileGet, {});
  const [version, setVersion] = useState(0);
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else body = <ProfileForm key={version} pg={q.data} onReload={() => void q.refetch().then(() => setVersion((v) => v + 1))} />;
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'} data-mp-settings="">
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />}
        end={<SectionLinks buyers={buyers} loaded={q.isSuccess} />}
      />
      <div className="o-content o-mp-config">
        <BidPriceHelpSwitch />
        <section id="mp-profile" tabIndex={-1} className="o-mp-config__block" aria-label={label(pk('title'))}>
          <header className="o-mp-config__head">
            <h2 className="o-mp-config__title">{label(pk('title'))}</h2>
          </header>
          <p className="o-mp-muted">{label(pk('help'))}</p>
          {body}
        </section>
        <Qualifications canWrite={canWrite} />
        {buyers && <div id="mp-buyers" tabIndex={-1}><PublicBuyers /></div>}
        <Templates canWrite={canWrite} />
      </div>
    </div>
  );
}
