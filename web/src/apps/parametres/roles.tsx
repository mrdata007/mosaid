// Paramètres › Utilisateurs & Sociétés › Rôles (Mosaid's roles in the place of Odoo's Groupes, catalogue P-13 /
// P-14). Only the owner edits roles (the database: roles.* refuse anyone else): he sees roles.list (every role, its
// members, archived ones) and may create (from scratch or a copy), rename, archive and tick the permission codes,
// grouped by app with French labels. A users.manage holder sees the roles he may give (roles.assignable), read
// only. A shop phone role ("brouillons seulement", draft_only) takes the shop-safe codes only; the owner role holds
// every code and is never edited. Every change asks the PIN again (stepUp ops).
import { CONSTRUCTION_PACK_CODES, meCompany, rolesAssignable, rolesCreate, rolesList, rolesRename, rolesSetActive, rolesSetPermissions } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';
import { ListView } from '../../views/list/ListView';
import { defineLocalList, type BadgeTone, type ListViewDef } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';
import { CODE_GROUPS, LATER_CODES, shopViolations, sitePriceMix, tickable, toggleCode } from './catalogue';
import { settingsList } from './list-banner';
import { roleLabel, roleRecs, rolesPage, withoutPackRoles, type RoleRec } from './logic';

const k = (s: string) => `parametres:roles.${s}` as LabelKey;
const MANAGE = ['users.manage'] as const;

/** Is the caller the owner (me.company)? undefined while loading. `pack`: the construction pack is on (0175). */
export function useIsOwner(): { owner: boolean | undefined; pack: boolean; error: unknown; refetch: () => void } {
  const q = useOp(meCompany, {});
  return { owner: q.data?.isOwner, pack: q.data?.constructionPack ?? true, error: q.error, refetch: () => void q.refetch() };
}

/** The roles the caller may read: every role for the owner (roles.list), the ones he may give for the others. */
export function useRoles() {
  const me = useIsOwner();
  const all = useOp(rolesList, {}, { enabled: me.owner === true });
  const mine = useOp(rolesAssignable, {}, { enabled: me.owner === false });
  const q = me.owner ? all : mine;
  const data = useMemo(
    () => (me.owner === undefined || q.data === undefined ? undefined : withoutPackRoles(roleRecs(me.owner, q.data), me.pack)),
    [me.owner, me.pack, q.data],
  );
  return { data, owner: me.owner, isPending: me.owner === undefined ? !me.error : q.isPending, error: me.error ?? q.error, refetch: () => (me.error ? me.refetch() : void q.refetch()) };
}

const STATE: Record<'active' | 'archived', { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  active: { tone: 'success', s: 'ok', labelKey: k('state.active') },
  archived: { tone: 'neutral', s: 'danger', labelKey: k('state.archived') },
};

const SEARCH: SearchDef = {
  filters: [
    { id: 'shop', labelKey: k('filters.shop'), group: 1 },
    { id: 'archived', labelKey: k('filters.archived'), group: 2 },
  ],
  groupBys: [],
  searchFields: [{ id: 'name', labelKey: k('search.name') }],
  defaultFilters: [],
  maxGroupBys: 1,
};

const columns = [
  { id: 'name', labelKey: k('columns.name'), widget: 'text' as const, value: (r: RoleRec) => roleLabel(r.name), sort: 'name', grow: true },
  { id: 'kind', labelKey: k('columns.kind'), widget: 'text' as const, value: (r: RoleRec) => i18n.t(r.isOwner ? 'roles.kind.owner' : r.draftOnly ? 'roles.kind.shop' : 'roles.kind.office', { ns: 'parametres' }), width: 220 },
  { id: 'codes', labelKey: k('columns.codes'), widget: 'text' as const, value: (r: RoleRec) => i18n.t('roles.codeCount', { ns: 'parametres', count: r.permissions.length }), width: 140 },
];

/** Owner: every role (roles.list), with members and the archived ones; without the pack's roles while it is off. */
const ownerRolesList = (pack: boolean) =>
  defineLocalList({
  op: rolesList,
  key: pack ? 'parametres.roles.list' : 'parametres.roles.list.nopack',
  rowId: (r: RoleRec) => r.id,
  columns: [
    ...columns,
    { id: 'members', labelKey: k('columns.members'), widget: 'text', value: (r: RoleRec) => (r.members === null ? null : String(r.members)), sort: 'members', width: 110 },
    { id: 'state', labelKey: k('columns.state'), widget: 'badge', value: (r: RoleRec) => (r.active ? 'active' : 'archived'), badge: (r: RoleRec) => STATE[r.active ? 'active' : 'archived'], width: 110 },
  ],
  page: (all, query) => rolesPage(withoutPackRoles(roleRecs(true, all), pack), query),
  search: SEARCH,
  sortFields: ['name', 'members'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: MANAGE,
  });
export const ROLES_LIST = settingsList(ownerRolesList(true));
export const ROLES_LIST_NO_PACK = settingsList(ownerRolesList(false));

/** Anyone else with users.manage: the roles he may give (roles.assignable), read only, no "Nouveau". */
const assignableRolesList = (pack: boolean) =>
  defineLocalList({
  op: rolesAssignable,
  key: pack ? 'parametres.roles.assignable' : 'parametres.roles.assignable.nopack',
  rowId: (r: RoleRec) => r.id,
  columns,
  page: (all, query) => rolesPage(withoutPackRoles(roleRecs(false, all), pack), query),
  search: { ...SEARCH, filters: SEARCH.filters.filter((f) => f.id !== 'archived') },
  sortFields: ['name'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  });
export const ROLES_ASSIGNABLE_LIST = settingsList(assignableRolesList(true));
export const ROLES_ASSIGNABLE_LIST_NO_PACK = settingsList(assignableRolesList(false));

/** The Rôles screen: the owner's list, or the read-only list with a plain note for everybody else. */
export function RolesPage() {
  const { t } = useTranslation('parametres');
  const a = useAction();
  const me = useIsOwner();
  if (me.error) return <ErrorState error={me.error} onRetry={me.refetch} />;
  if (me.owner === undefined) return <Loading rows={4} />;
  const list: ListViewDef = me.owner ? (me.pack ? ROLES_LIST : ROLES_LIST_NO_PACK) : me.pack ? ROLES_ASSIGNABLE_LIST : ROLES_ASSIGNABLE_LIST_NO_PACK;
  return (
    <>
      {!me.owner && (
        <p className="o-form-banner mo-admin__note" role="status" data-tone="info">
          {t('roles.ownerOnly')}
        </p>
      )}
      <ListView app={a.app} actionId={a.actionId} action={{ ...a.action, list }} />
    </>
  );
}

// ---- the role form (P-14 Groupe form, Mosaid's fields) ----------------------------------------------------

export interface RoleDraft {
  name: string;
  draftOnly: boolean;
  copyFrom: string | null;
}

function useRole(id: string | null) {
  const r = useRoles();
  const data = id === null || r.data === undefined ? undefined : (r.data.find((x) => x.id === id) ?? null);
  return { data, isPending: r.isPending, error: r.error, refetch: r.refetch };
}

function useCopyOptions(): Option[] {
  const r = useRoles();
  return (r.data ?? []).filter((x) => x.active && !x.isOwner).map((x) => ({ value: x.id, label: roleLabel(x.name) }));
}

type F = FieldDef<RoleDraft, RoleRec>;
const newOnly = (rec: RoleRec | null) => rec !== null;

export const ROLE_FORM: FormDef<RoleRec, RoleDraft> = {
  key: 'parametres.roles.form',
  editNeeds: MANAGE,
  useRecord: useRole,
  recordId: (r) => r.id,
  title: (r) => (r ? roleLabel(r.name) : null),
  // A default role reads in the interface language in its field too; saved as read, the stored name is kept.
  toDraft: (r) => ({ name: r ? roleLabel(r.name) : '', draftOnly: r?.draftOnly ?? false, copyFrom: null }),
  validate: (d): Record<string, 'required'> => (d.name.trim() ? {} : { name: 'required' }),
  async save(client, d, rec) {
    const name = d.name.trim();
    if (!rec) return (await client.callOp(rolesCreate, { name, copyFrom: d.copyFrom, draftOnly: d.draftOnly })).id;
    if (name !== rec.name && name !== roleLabel(rec.name)) await client.callOp(rolesRename, { roleId: rec.id, name });
    return rec.id;
  },
  saveErrorKeys: { forbidden_role: k('errors.ownerOnly'), role_name_taken: k('errors.nameTaken'), owner_role_locked: k('errors.ownerRole') },
  canEdit: (r) => r === null || (r.editable && r.active),
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  banner(r) {
    if (r.isOwner) return { tone: 'info', labelKey: k('banner.owner') };
    if (!r.editable) return { tone: 'info', labelKey: k('ownerOnly') };
    if (r.draftOnly) return { tone: 'warning', labelKey: k('banner.shop') };
    return null;
  },
  gear(r) {
    if (!r || !r.editable) return [];
    const archive: FormAction<RoleRec> = r.active
      ? { id: 'archive', labelKey: k('actions.archive'), needs: MANAGE, destructive: true, confirm: { titleKey: k('actions.archiveTitle'), bodyKey: k('actions.archiveBody'), values: (x) => ({ name: roleLabel(x.name) }) }, run: (c, x) => c.callOp(rolesSetActive, { roleId: x.id, active: false }), errorKeys: { role_in_use: k('errors.inUse') } }
      : { id: 'unarchive', labelKey: k('actions.unarchive'), needs: MANAGE, run: (c, x) => c.callOp(rolesSetActive, { roleId: x.id, active: true }) };
    return [archive];
  },
  titleField: { id: 'name', labelKey: k('fields.name'), widget: 'char', required: true, placeholderKey: k('fields.namePlaceholder'), get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v ?? '') }) },
  left: [
    { id: 'draftOnly', labelKey: k('fields.draftOnly'), widget: 'boolean', get: (d) => d.draftOnly, set: (d, v) => ({ ...d, draftOnly: v === true }), readOnly: newOnly } satisfies F,
    { id: 'copyFrom', labelKey: k('fields.copyFrom'), widget: 'selection', useOptions: useCopyOptions, get: (d) => d.copyFrom, set: (d, v) => ({ ...d, copyFrom: typeof v === 'string' && v ? v : null }), hidden: newOnly } satisfies F,
  ],
  right: [
    { id: 'template', labelKey: k('fields.template'), widget: 'char', get: (_d, r) => (r?.templateKey ? i18n.t('roles.template', { ns: 'parametres', key: roleLabel(r.templateKey) }) : null), readOnly: () => true, hidden: (r) => !r?.templateKey },
    { id: 'members', labelKey: k('fields.members'), widget: 'char', get: (_d, r) => (r?.members === null || r?.members === undefined ? null : String(r.members)), readOnly: () => true, hidden: (r) => r === null || r.members === null },
  ],
  tabs: [{ id: 'droits', labelKey: k('tabs.droits'), panel: PermissionGrid, left: [], right: [] }],
};

const GRID_REFUSALS = ['forbidden_role', 'owner_role_locked', 'draft_only_role', 'unknown_permission'] as const;

/** A known refusal of roles.set_permissions in a plain sentence (unknown_permission: a code this database lacks yet). */
export function gridRefusal(e: unknown): LabelKey | undefined {
  if (!(e instanceof ApiFailure)) return undefined;
  return (GRID_REFUSALS as readonly string[]).includes(e.code) ? k(`grid.refused.${e.code}`) : undefined;
}

/** The permission ticks of one role, grouped by app; the owner saves them (roles.set_permissions, PIN). */
export function PermissionGrid({ rec }: { rec: RoleRec }) {
  const { t } = useTranslation('parametres');
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [codes, setCodes] = useState<Set<string>>(() => new Set(rec.permissions));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const editable = rec.editable && rec.active;
  const dirty = codes.size !== rec.permissions.length || rec.permissions.some((x) => !codes.has(x));
  const bad = shopViolations(codes, rec.draftOnly);
  const priceMix = sitePriceMix(codes);
  const refusal = gridRefusal(failure);
  // 0175: the construction pack's codes are not drawn while it is off (a role keeps them: saving sends them back)
  const pack = useIsOwner().pack;
  const groups = useMemo(
    () => (pack ? CODE_GROUPS : CODE_GROUPS.map((g) => ({ ...g, codes: g.codes.filter((x) => !CONSTRUCTION_PACK_CODES.includes(x.code)) })).filter((g) => g.codes.length > 0)),
    [pack],
  );

  async function save() {
    if (!dirty || busy || bad.length > 0) return;
    setBusy(true);
    setFailure(null);
    try {
      const out = await client.callOp(rolesSetPermissions, { roleId: rec.id, codes: [...codes].sort() });
      setCodes(new Set(out.codes));
      await queryClient.invalidateQueries();
      toast.success(t('roles.grid.saved'));
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mo-admin__grid">
      {editable && (
        <div className="mo-admin__grid-bar">
          <button type="button" className="o-btn o-btn--primary" disabled={!dirty || busy || bad.length > 0} onClick={() => void save()}>
            {t('roles.grid.save')}
          </button>
          <button type="button" className="o-btn o-btn--secondary" disabled={!dirty || busy} onClick={() => setCodes(new Set(rec.permissions))}>
            {t('roles.grid.discard')}
          </button>
          {rec.draftOnly && <span className="o-settings__desc">{t('roles.grid.shopHint')}</span>}
        </div>
      )}
      {failure !== null && <ErrorState error={failure} message={refusal ? label(refusal) : undefined} />}
      {bad.length > 0 && (
        <p className="o-field__error" role="alert">
          {t('roles.grid.shopBad', { codes: bad.map((x) => label(`parametres:codes.${x.replace('.', '_')}` as LabelKey)).join(', ') })}
        </p>
      )}
      {priceMix.length > 0 && (
        <p className="o-form-banner mo-admin__site-prices" role="status" data-tone="warning">
          {t('roles.grid.sitePrices', { codes: priceMix.map((x) => label(`parametres:codes.${x.replace('.', '_')}` as LabelKey)).join(', ') })}
        </p>
      )}
      <div className="mo-admin__groups">
        {groups.map((g) => (
          <fieldset key={g.id} className="mo-admin__group">
            <legend className="o-form-separator mo-admin__legend">{label(`parametres:groups.${g.id}` as LabelKey)}</legend>
            {g.codes.map((x) => {
              const can = tickable(x.code, rec.draftOnly);
              const id = `code-${rec.id}-${x.code}`;
              return (
                <div key={x.code} className="mo-admin__code" data-disabled={!can || undefined}>
                  <input
                    id={id}
                    type="checkbox"
                    className="o-check"
                    checked={codes.has(x.code)}
                    disabled={!editable || !can || busy}
                    onChange={(e) => setCodes((s) => toggleCode(s, x.code, e.target.checked))}
                  />
                  <label htmlFor={id} className="mo-admin__code-label">
                    {label(`parametres:codes.${x.code.replace('.', '_')}` as LabelKey)}
                    {LATER_CODES.has(x.code) && <span className="mo-admin__later">{t('roles.grid.later')}</span>}
                    {x.code === 'calc.price' && <span className="mo-admin__later">{t('roles.grid.calcPriceNote')}</span>}
                  </label>
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>
    </div>
  );
}
