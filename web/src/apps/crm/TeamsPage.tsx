import { crmTeamsList, crmTeamsSave, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useOp, useOpMutation } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { normalizeDigits } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { ck } from './logic';

type Directory = OpOutput<typeof crmTeamsList>;
type Team = Directory['teams'][number];
const tk = (id: string) => ck('teams.' + id);
const MEMBER_SEP = ' · ';

function TeamDialog({ team, members, close }: {
  team: Team | null;
  members: Directory['members'];
  close: () => void;
}) {
  const label = useLabel();
  const qc = useQueryClient();
  const save = useOpMutation(crmTeamsSave);
  const [clientEventId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(team?.name ?? '');
  const [active, setActive] = useState(team?.active ?? true);
  const [leaderId, setLeader] = useState(team?.leaderId ?? '');
  const [memberIds, setMembers] = useState(team?.memberIds ?? []);
  const [invalid, setInvalid] = useState(false);
  const candidates = members.filter((m) => m.eligible && memberIds.includes(m.userId));
  const toggle = (id: string) => {
    setMembers((ids) => ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id]);
    if (leaderId === id) setLeader('');
  };
  function submit() {
    if (save.isPending) return;
    const input = crmTeamsSave.input.safeParse({
      clientEventId,
      target: team ? { id: team.id, revision: team.revision } : { id: null, revision: null },
      team: { name, active, leaderId, memberIds },
    });
    if (!input.success || (active && !candidates.some((m) => m.userId === leaderId))) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    save.mutate(input.data, {
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: [crmTeamsList.name] });
        close();
      },
    });
  }
  const code = save.error?.code;
  const failure = code === 'code_taken' ? 'duplicate' : code === 'invalid_input' ? 'missing'
    : code === 'invalid_event' || code === 'stale' || code === 'not_found' ? 'stale' : null;
  return (
    <Dialog title={label(tk(team ? 'edit' : 'new'))} centered compact busy={save.isPending} onClose={close} buttons={[
      { label: label('views:form.save'), primary: true, onClick: submit, disabled: save.isPending || !name.trim() },
      { label: label('views:dialog.cancel'), onClick: close },
    ]}>
      <fieldset className="o-crm-team-fields" disabled={save.isPending}>
        <label>
          {label(tk('name'))}
          <input className="o-field__input" dir="auto" value={name} maxLength={120} required
            onChange={(e) => setName(normalizeDigits(e.target.value))} />
        </label>
        <fieldset>
          <legend>{label(tk('members'))}</legend>
          {members.filter((m) => m.eligible || memberIds.includes(m.userId)).map((m) => (
            <label key={m.userId}>
              <input type="checkbox" checked={memberIds.includes(m.userId)} onChange={() => toggle(m.userId)} />
              <bdi>{normalizeDigits(m.displayName)}</bdi>
              {!m.eligible && <small>{label(tk('inactive'))}</small>}
            </label>
          ))}
        </fieldset>
        <label>
          {label(tk('leader'))}
          <select className="o-field__input" value={leaderId} required onChange={(e) => setLeader(e.target.value)}>
            <option value="">{label(tk('select'))}</option>
            {candidates.map((m) => <option key={m.userId} value={m.userId} dir="auto">{normalizeDigits(m.displayName)}</option>)}
          </select>
        </label>
        {team && (
          <label className="o-crm-team-active">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {label(tk('active'))}
          </label>
        )}
      </fieldset>
      {invalid && <p role="alert">{label(tk('missing'))}</p>}
      {!invalid && save.error && <ErrorState error={save.error} message={failure ? label(tk(failure)) : undefined} />}
    </Dialog>
  );
}

export function TeamsPage() {
  const { crumbs } = useAction();
  const label = useLabel();
  const q = useOp(crmTeamsList, {}, { retry: false });
  const [editing, edit] = useState<Team | 'new' | null>(null);
  const members = q.data?.members ?? [];
  const names = new Map(members.map((m) => [m.userId, normalizeDigits(m.displayName)]));
  const add = { label: label(tk('new')), onClick: () => edit('new') };
  return (
    <div className="o-view o-crm-page" data-bureau="crm-settings" data-config="teams">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} create={
        q.data && q.data.teams.length > 0 && (
          <button type="button" className="o-btn o-btn--primary" onClick={add.onClick}><NewLabel>{add.label}</NewLabel></button>
        )
      } />
      <div className="o-content">
        <p className="o-crm-config-help">{label(tk('help'))}</p>
        {q.isPending ? <Loading rows={3} /> : q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} hideForbiddenRetry />
        ) : q.data.teams.length === 0 ? (
          <Empty title={label(tk('none'))} help={label(tk('empty'))} action={add} />
        ) : q.data.teams.map((team) => (
          <section key={team.id} className="o-crm-settings-row" aria-labelledby={team.id}>
            <div>
              <h2 id={team.id}>
                <button type="button" className="o-link" onClick={() => edit(team)}><bdi>{normalizeDigits(team.name)}</bdi></button>
              </h2>
              <dl className="o-crm-team-summary">
                <dt>{label(tk('leader'))}</dt>
                <dd><bdi>{names.get(team.leaderId) ?? label(tk('inactive'))}</bdi></dd>
                <dt>{label(tk('members'))}</dt>
                <dd>{team.memberIds.map((id, i) => <Fragment key={id}>{i > 0 ? <span aria-hidden="true">{MEMBER_SEP}</span> : null}<bdi>{names.get(id) ?? label(tk('inactive'))}</bdi></Fragment>)}</dd>
                {team.active && (
                  <>
                    <dt>{label(tk('open'))}</dt>
                    <dd dir="ltr">{team.openCount}</dd>
                  </>
                )}
              </dl>
              {!team.active && <p>{label(tk('archived'))}</p>}
            </div>
          </section>
        ))}
      </div>
      {editing && <TeamDialog team={editing === 'new' ? null : editing} members={members} close={() => edit(null)} />}
    </div>
  );
}
