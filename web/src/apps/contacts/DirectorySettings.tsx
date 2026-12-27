import { contactDirectoryList, contactDirectorySave, searchFold } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useOp, useOpMutation } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { normalizeDigits } from '../../views/form/parse';
import { ListView } from '../../views/list/ListView';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { MultiEntry, SaveError, SelectEntry } from './DirectoryFields';
import {
  configKey, description, directoryLabel, initialDetails, kinds, nameKey, pathFor, routes,
  type Details, type Entry, type Kind,
} from './directory-model';
import '../../views/bureau/bureau.css';
import './directory-settings.css';
import '../tag-colors.css';

const colorKey = (index: number) => `crm:colors.${index}` as LabelKey;

function EntryDialog({ original, kind, entries, close }: {
  original: Entry | null;
  kind: Kind;
  entries: Entry[];
  close: () => void;
}) {
  const label = useLabel();
  const qc = useQueryClient();
  const save = useOpMutation(contactDirectorySave);
  const [clientEventId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(original?.name ?? '');
  const [details, set] = useState<Details>(() => original?.details ?? initialDetails(kind));
  const [active, setActive] = useState(original?.active ?? true);
  const [invalid, setInvalid] = useState(false);
  function submit() {
    if (save.isPending) return;
    const parsed = contactDirectorySave.input.safeParse({
      clientEventId,
      target: original ? { id: original.id, revision: original.revision } : { id: null, revision: null },
      entry: { name, details, active },
    });
    setInvalid(!parsed.success);
    if (!parsed.success) return;
    save.mutate(parsed.data, {
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: [contactDirectoryList.name] });
        close();
      },
    });
  }
  function field(key: LabelKey, value: string, change: (s: string) => void, maxLength: number, hint?: string) {
    return (
      <label>
        {label(key)}
        <input className="o-field__input" dir={hint ? 'ltr' : 'auto'} value={value} maxLength={maxLength}
          onChange={(e) => change(normalizeDigits(e.target.value))} required={hint !== 'bicHint'} />
        {hint && <small>{label(configKey(hint))}</small>}
      </label>
    );
  }
  return (
    <Dialog title={label(directoryLabel(kind))} onClose={close} busy={save.isPending} centered compact buttons={[
      { label: label('views:form.save'), primary: true, onClick: submit, disabled: save.isPending || !name.trim() },
      { label: label('views:dialog.cancel'), onClick: close },
    ]}>
      <div className="o-directory-fields">
        {field(nameKey(kind), name, setName, 120)}
        {details.kind === 'tag' && (
          <label>
            {label(configKey('etiquettes.color'))}
            <select className="o-field__input" value={details.color} onChange={(e) => set({ ...details, color: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{label(colorKey(i))}</option>)}
            </select>
          </label>
        )}
        {details.kind === 'title' && field(configKey('civilites.short'), details.abbreviation, (abbreviation) => set({ ...details, abbreviation }), 30)}
        {details.kind === 'industry' && field(configKey('secteurs.fullName'), details.fullName, (fullName) => set({ ...details, fullName }), 240)}
        {details.kind === 'country' && field(configKey('pays.code'), details.code, (code) => set({ ...details, code }), 2, 'codeHint')}
        {details.kind === 'region' && field(configKey('etats.code'), details.code, (code) => set({ ...details, code }), 12, 'regionHint')}
        {details.kind === 'bank' && field(configKey('banques.bic'), details.bic ?? '', (bic) => set({ ...details, bic: bic.trim() ? bic : null }), 11, 'bicHint')}
        {(details.kind === 'bank' || details.kind === 'region') && (
          <SelectEntry kind="country" entries={entries} value={details.countryId} required
            onChange={(id) => set({ ...details, countryId: id ?? '' })} />
        )}
        {details.kind === 'country_group' && (
          <MultiEntry kind="country" entries={entries} ids={details.countryIds} onChange={(countryIds) => set({ ...details, countryIds })} />
        )}
        {original && (
          <label className="o-directory-check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {label(configKey('active'))}
          </label>
        )}
        {invalid ? <p role="alert">{label(configKey('fields'))}</p> : <SaveError error={save.error} />}
      </div>
    </Dialog>
  );
}

function DirectoryList({ kind }: { kind: Kind }) {
  const label = useLabel();
  const { t } = useTranslation('views');
  const navigate = useNavigate();
  const { crumbs } = useAction();
  const q = useOp(contactDirectoryList, {}, { retry: false });
  const [editing, edit] = useState<Entry | 'new' | null>(null);
  const [archived, showArchived] = useState(false);
  const [term, search] = useState('');
  const entries = q.data ?? [];
  const names = new Map(entries.map((e) => [e.id, e.name]));
  const needsCountry = (kind === 'bank' || kind === 'region' || kind === 'country_group')
    && !entries.some((e) => e.active && e.details.kind === 'country');
  const rows = entries.filter((e) => e.details.kind === kind && (e.active || archived))
    .map((e) => ({ e, info: description(e.details, names, (index) => label(colorKey(index))) }))
    .filter(({ e, info }) => searchFold(e.name + ' ' + info).includes(searchFold(term.trim())));
  return (
    <div className="o-view o-directory-settings" data-bureau="contact-directory">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} create={
        !needsCountry && !q.isPending && !q.error && (
          <button type="button" className="o-btn o-btn--primary" onClick={() => edit('new')}><NewLabel>{label('views:new')}</NewLabel></button>
        )
      } />
      <div className="o-content">
        <nav aria-label={label(configKey('hub'))}>
          {kinds.map((k) => (
            <Link key={k} to={pathFor(k)} aria-current={kind === k ? 'page' : undefined}>{label(directoryLabel(k))}</Link>
          ))}
        </nav>
        {q.isPending ? <Loading rows={3} /> : q.error ? (
          <ErrorState error={q.error} hideForbiddenRetry onRetry={() => void q.refetch()} />
        ) : (
          <>
            <div className="o-directory-filters">
              <input type="search" className="o-field__input" value={term} dir="auto" onChange={(e) => search(e.target.value)}
                aria-label={label(configKey('search'))} placeholder={label(configKey('search'))} />
              <label className="o-directory-check">
                <input type="checkbox" checked={archived} onChange={(e) => showArchived(e.target.checked)} />
                {label(configKey('showArchived'))}
              </label>
            </div>
            {needsCountry ? <Empty title={label(configKey(`countryFirst.${kind}`))}
              action={{ label: label(configKey('addCountry')), onClick: () => void navigate(pathFor('country')) }} />
              : !rows.length && (term.trim()
                ? <Empty title={label('views:list.noResult')} action={{ label: label('views:list.clearSearch'), onClick: () => search('') }} />
                : <Empty title={t('list.emptyNamed', { name: label(directoryLabel(kind)) })} action={{ label: label('views:new'), onClick: () => edit('new') }} />)}
            <ul aria-label={label(directoryLabel(kind))}>
              {rows.map(({ e, info }) => (
                <li key={e.id}>
                  <button type="button" onClick={() => edit(e)}>
                    <strong>
                      {e.details.kind === 'tag' && <span className="o-directory-dot" data-color={e.details.color} aria-hidden="true" />}
                      <bdi>{normalizeDigits(e.name)}</bdi>
                    </strong>
                    <bdi>{normalizeDigits(info)}</bdi>
                    {!e.active && <span>{label(configKey('archived'))}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {editing && <EntryDialog kind={kind} original={editing === 'new' ? null : editing} entries={entries} close={() => edit(null)} />}
          </>
        )}
      </div>
    </div>
  );
}

export function DirectorySettings() {
  const a = useAction();
  const granted = usePermissions();
  const kind = kinds.find((k) => routes[k] === a.actionId);
  if (kind && (showStubs() || !granted.has('partners.edit'))) {
    return <ListView app={a.app} actionId={a.actionId} action={a.action} />;
  }
  return <DirectoryList key={a.actionId} kind={kind ?? 'tag'} />;
}
