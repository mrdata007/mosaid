import { contactClassificationGet, contactClassificationSave, contactDirectoryList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { useLabel } from '../../shell/context';
import { ErrorState, Loading } from '../../views/states/states';
import { MultiEntry, SaveError, SelectEntry } from './DirectoryFields';
import { configKey } from './directory-model';
import './directory-settings.css';
import '../tag-colors.css';

type RecordKey = { id: string; kind: 'customer' | 'supplier' };
type Current = OpOutput<typeof contactClassificationGet>;
type Change = Partial<Current['classification']>;

function ClassificationPanel({ partner }: { partner: RecordKey }) {
  const label = useLabel();
  const qc = useQueryClient();
  const directory = useOp(contactDirectoryList, {}, { retry: false });
  const record = useOp(contactClassificationGet, partner, { retry: false });
  const save = useOpMutation(contactClassificationSave);
  const [draft, setDraft] = useState<(Current & { clientEventId: string }) | null>(null);
  const [done, setDone] = useState(false);
  if (directory.error) return <ErrorState error={directory.error} onRetry={() => void directory.refetch()} hideForbiddenRetry />;
  if (record.error) return <ErrorState error={record.error} onRetry={() => void record.refetch()} hideForbiddenRetry />;
  if (directory.isPending || record.isPending) return <Loading rows={3} />;

  const entries = directory.data;
  const { classification: data, revision } = draft ?? record.data;
  const countryId = data.countryId;
  const regions = entries.filter(({ details }) => details.kind === 'region' && details.countryId === countryId);
  const groups = entries.filter(({ active, details }) =>
    active && details.kind === 'country_group' && countryId && details.countryIds.includes(countryId));

  // Keep the revision the user edited across a background refresh. A retry reuses
  // its event, including after a response was lost.
  function change(partial: Change) {
    setDone(false);
    save.reset();
    setDraft({ classification: { ...data, ...partial }, revision, clientEventId: crypto.randomUUID() });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || !draft) return;
    save.mutate({ partner, ...draft }, {
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: opKey(contactClassificationGet, partner) });
        setDraft(null);
        setDone(true);
      },
    });
  }
  return (
    <form onSubmit={submit} className="o-directory-panel">
      <Link className="o-link" to="/a/contacts/classement">{label(configKey('hub'))}</Link>
      <fieldset className="o-directory-fields" disabled={save.isPending}>
        <SelectEntry kind="title" entries={entries} value={data.titleId} onChange={(titleId) => change({ titleId })} />
        <SelectEntry kind="industry" entries={entries} value={data.industryId} onChange={(industryId) => change({ industryId })} />
        <SelectEntry kind="country" entries={entries} value={countryId} onChange={(id) => change({ countryId: id, regionId: null })} />
        {countryId && (
          <SelectEntry kind="region" entries={regions} value={data.regionId} onChange={(regionId) => change({ regionId })} />
        )}
        {!!groups.length && (
          <dl>
            <dt>{label(configKey('derived'))}</dt>
            {groups.map((g) => <dd key={g.id}><bdi>{g.name}</bdi></dd>)}
          </dl>
        )}
        <SelectEntry kind="bank" entries={entries} value={data.bankId} onChange={(bankId) => change({ bankId })} />
        <MultiEntry kind="tag" entries={entries} ids={data.tagIds} onChange={(tagIds) => change({ tagIds })} />
        <button type="submit" className="o-btn o-btn--primary" disabled={!draft || save.isPending}>{label('views:form.save')}</button>
      </fieldset>
      <SaveError error={save.error} />
      {done && <p role="status">{label(configKey('saveDone'))}</p>}
    </form>
  );
}

type Props = { rec: { id: string } };
export function CustomerClassification({ rec }: Props) {
  return <ClassificationPanel key={rec.id} partner={{ kind: 'customer', id: rec.id }} />;
}

export function SupplierClassification({ rec }: Props) {
  return <ClassificationPanel key={rec.id} partner={{ kind: 'supplier', id: rec.id }} />;
}
