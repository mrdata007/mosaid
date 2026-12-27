// Paramètres › Utilisateurs & Sociétés › Utilisateurs (catalogue P-11 list / kanban, P-12 form) on people.list
// (owner or users.manage: the whole small set, cut in the page). Per row the server says whether the caller may act
// on that person (manageable: never on an owner, never on someone holding a code the caller lacks). The form changes
// the role (people.set_role, roles from roles.assignable), archives / reactivates (people.set_active), adds a device
// (enrolment link + QR, never sent by us), resets a forgotten PIN and unlocks (people.reset_pin / people.unlock, on
// one of the person's phones), corrects the name and changes the face (0106 people.rename / people.set_face, gear),
// 0193: generates an access sheet (identifier + one-time password, AccessSheetDialog) and shows its badge.
// Every change asks the PIN again. No e-mail invitation (P-01 "Inviter": not built).
import { showStubs } from '../../views/replica';
import { peopleList, peopleSetActive, peopleSetRole, peopleUnlockNow, peopleUnlockPassword, rolesAssignable } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineLocalList, type BadgeTone } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';
import { photoUrl } from '../ventes/produits.values';
import { AccessSheetDialog, sheetUntil } from '../../auth/AccessSheetDialog';
import { inviteState, accessState, canIssueCredentials, maskedPhone, roleLabel, peoplePage, personState, type Person } from './logic';
import { EnrolDialog, PersonDevices, ResetPinDialog, UnlockDialog } from './people-dialogs';
import { FaceDialog, RenameDialog } from './person-edit';
import { PendingInvites } from './pending-invites';
import { PersonRights } from './rights';

const k = (s: string) => `parametres:users.${s}` as LabelKey;
const MANAGE = ['users.manage'] as const;

export const PERSON_STATE: Record<ReturnType<typeof personState>, { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  active: { tone: 'success', s: 'ok', labelKey: k('state.active') },
  no_pin: { tone: 'info', s: 'info', labelKey: k('state.no_pin') },
  locked: { tone: 'danger', s: 'danger', labelKey: k('state.locked') },
  archived: { tone: 'neutral', s: 'danger', labelKey: k('state.archived') },
};

/** 0193 badge: "Invité · expire le …" (an access sheet not used yet) / "Actif" (his own password). */
export function accessBadge(p: Person): { tone: BadgeTone; s: Status; labelKey: LabelKey; text?: string } | null {
  const a = accessState(p);
  if (a === 'invited' && inviteState(p, new Date()) === 'expired') return { tone: 'warning', s: 'warn', labelKey: 'parametres:pending.expired', text: i18n.t('pending.expired', { ns: 'parametres', date: sheetUntil(p.invitedUntil ?? '') }) };
  if (a === 'invited') return { tone: 'info', s: 'info', labelKey: k('access.invited'), text: i18n.t('users.access.invited', { ns: 'parametres', date: sheetUntil(p.invitedUntil ?? '') }) };
  if (a === 'active') return { tone: 'success', s: 'ok', labelKey: k('access.active') };
  return null;
}

const kindText = (p: Person) => i18n.t(p.isShopAccount ? 'users.kind.shop' : 'users.kind.person', { ns: 'parametres' });

export const USERS_LIST = defineLocalList({
  op: peopleList,
  key: 'parametres.users.list',
  rowId: (p: Person) => p.userId,
  // P-11: Nom · Se connecter · Langue · Dernière authentification · Statut -> Mosaid: name, role, kind, phone, state
  columns: [
    // the role has a width of its own: the one column left to share what the others did not take was 67 px, its words cut
    // (the replica keeps the reference's widths)
    { id: 'name', labelKey: k('columns.name'), widget: 'text', value: (p: Person) => p.displayName, sort: 'name', ...(showStubs() ? { width: 260 } : { grow: true }) },
    { id: 'role', labelKey: k('columns.role'), widget: 'text', value: (p: Person) => roleLabel(p.roleName), sort: 'role', ...(showStubs() ? { grow: true } : { width: 180 }) },
    { id: 'kind', labelKey: k('columns.kind'), widget: 'text', value: kindText, optional: 'show', width: showStubs() ? 180 : 130 },
    { id: 'phone', labelKey: k('columns.phone'), widget: 'text', value: (p: Person) => maskedPhone(p.phoneTail), optional: 'show', width: 150 },
    { id: 'state', labelKey: k('columns.state'), widget: 'badge', value: (p: Person) => personState(p), badge: (p: Person) => PERSON_STATE[personState(p)], width: showStubs() ? 130 : 170 },
    { id: 'access', labelKey: k('columns.access'), widget: 'badge', value: (p: Person) => accessState(p), badge: accessBadge, optional: 'show', width: showStubs() ? 230 : 200 },
  ],
  page: (all, query) => peoplePage(all, query),
  search: {
    // P-11: Utilisateurs internes · Utilisateurs du portail | Utilisateurs inactifs -> Mosaid's kinds and states
    filters: [
      { id: 'internal', labelKey: k('filters.internal'), group: 1 },
      { id: 'shop', labelKey: k('filters.shop'), group: 1 },
      { id: 'locked', labelKey: k('filters.locked'), group: 2 },
      { id: 'no_pin', labelKey: k('filters.noPin'), group: 2 },
      { id: 'archived', labelKey: k('filters.archived'), group: 3 },
    ],
    groupBys: [],
    searchFields: [
      { id: 'name', labelKey: k('search.name') },
      { id: 'role', labelKey: k('search.role') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'role'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: MANAGE,
  newPath: '/a/parametres/nouvel-utilisateur',
  banner: PendingInvites,
});

export const USERS_KANBAN = defineKanban({
  className: 'mo-settings-people',
  list: USERS_LIST,
  title: (p: Person) => p.displayName,
  subtitle: (p: Person) => roleLabel(p.roleName),
  picture: () => 'person',
});

// ---- the form -------------------------------------------------------------------------------------------

export interface PersonDraft {
  roleId: string;
}

function usePerson(id: string | null) {
  const q = useOp(peopleList, {}, { enabled: id !== null });
  const data = id === null || q.data === undefined ? undefined : (q.data.find((p) => p.userId === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

/**
 * The roles the caller may give (roles.assignable). A shop phone role is marked: the database gives it to shop
 * phone accounts only (draft_only_role), and a shop account takes no other role.
 */
function useRoleOptions(): Option[] {
  const q = useOp(rolesAssignable, {});
  return (q.data ?? [])
    .filter((r) => !r.isOwner)
    .map((r) => ({
      value: r.id,
      label: r.draftOnly ? i18n.t('users.shopRole', { ns: 'parametres', name: roleLabel(r.name) }) : roleLabel(r.name),
    }));
}

/** The role is changed only on a person the caller may manage (never an owner, never archived). */
const roleLocked = (p: Person | null) => p !== null && (!p.manageable || p.isOwner || !p.active);

type F = FieldDef<PersonDraft, Person>;
const readOnly = (id: string, get: (p: Person) => string | null): F => ({ id, labelKey: k(`fields.${id}`), widget: 'char', get: (_d, p) => (p ? get(p) : null), readOnly: () => true });

/** The header buttons of a person, by what the caller may do and the person's state. */
export function personActions(p: Person | null): FormAction<Person>[] {
  if (!p || !p.manageable || !p.active) return [];
  const out: FormAction<Person>[] = [{ id: 'enrol', labelKey: k(p.isShopAccount ? 'actions.enrolShop' : 'actions.enrol'), needs: MANAGE, dialog: EnrolDialog, primary: !p.isShopAccount && !p.hasPin && (!canIssueCredentials(p) || accessState(p) === null) }];
  // the phone is the easy way in (a QR code, then only a PIN) and comes first: the sheet asks for an e-mail address.
  // 0193: an access sheet (identifier + one-time password), never for an owner or a shop account
  if (canIssueCredentials(p)) out.push({ id: 'credentials', labelKey: k('actions.credentials'), needs: MANAGE, dialog: AccessSheetDialog });
  if (!p.isShopAccount) {
    // 0156: a worker's timed lock ends by itself; "Débloquer maintenant" ends it early, the PIN is kept.
    if (p.locked && p.lockMinutesLeft !== null)
      out.push({
        id: 'unlockNow',
        labelKey: k('actions.unlockNow'),
        needs: MANAGE,
        primary: true,
        confirm: { titleKey: k('actions.unlockNowTitle'), bodyKey: k('actions.unlockNowBody'), values: (x) => ({ name: x.displayName }) },
        run: (c, x) => c.callOp(peopleUnlockNow, { userId: x.userId }),
        // 1580: a person of two companies is Mosaid support's; at most 3 early unlocks per person in 24 hours.
        errorKeys: {
          owner_transfer_pending: k('errors.ownerTransferPending'),
          other_company: k('errors.otherCompany'),
          quota_exceeded: k('errors.unlockNowLimit'),
        },
      });
    else if (p.locked) out.push({ id: 'unlock', labelKey: k('actions.unlock'), needs: MANAGE, dialog: UnlockDialog, primary: true });
    else if (p.hasPin) out.push({ id: 'reset', labelKey: k('actions.reset'), needs: MANAGE, dialog: ResetPinDialog });
    // 0210: wrong passwords on a new browser (a stranger's too): "Débloquer le mot de passe" ends it early.
    if (p.pwLockMinutesLeft !== null)
      out.push({
        id: 'unlockPassword',
        labelKey: k('actions.unlockPassword'),
        needs: MANAGE,
        primary: !p.locked,
        confirm: { titleKey: k('actions.unlockPasswordTitle'), bodyKey: k('actions.unlockPasswordBody'), values: (x) => ({ name: x.displayName }) },
        run: (c, x) => c.callOp(peopleUnlockPassword, { userId: x.userId }),
        errorKeys: { owner_transfer_pending: k('errors.ownerTransferPending') },
      });
  }
  return out;
}

export const USER_FORM: FormDef<Person, PersonDraft> = {
  key: 'parametres.users.form',
  editNeeds: MANAGE,
  newPath: '/a/parametres/nouvel-utilisateur',
  useRecord: usePerson,
  recordId: (p) => p.userId,
  title: (p) => p?.displayName ?? null,
  toDraft: (p) => ({ roleId: p?.roleId ?? '' }),
  validate: (d): Record<string, 'required'> => (d.roleId ? {} : { role: 'required' }),
  async save(client, d, rec) {
    if (!rec) throw new Error('a new person is made on its own page');
    if (d.roleId !== rec.roleId) await client.callOp(peopleSetRole, { userId: rec.userId, roleId: d.roleId });
    return rec.userId;
  },
  saveErrorKeys: { forbidden_role: k('errors.forbidden'), owner_role_not_assignable: k('errors.owner_role_not_assignable'), draft_only_role: k('errors.draftOnly'), last_owner: k('errors.lastOwner'), role_inactive: k('errors.roleInactive'), owner_transfer_pending: k('errors.ownerTransferPending') },
  canEdit: (p) => p === null || (p.manageable && p.active && !p.isOwner),
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: (p) => personActions(p),
  banner(p) {
    if (p.locked && p.lockMinutesLeft !== null)
      return { tone: 'warning', labelKey: k('banner.locked'), text: i18n.t('users.banner.lockedFor', { ns: 'parametres', count: p.lockMinutesLeft }) };
    if (p.locked) return { tone: 'danger', labelKey: k('banner.locked') };
    if (p.pwLockMinutesLeft !== null)
      return { tone: 'warning', labelKey: k('banner.pwLocked'), text: i18n.t('users.banner.pwLockedFor', { ns: 'parametres', count: p.pwLockMinutesLeft }) };
    if (!p.manageable) return { tone: 'info', labelKey: k(p.isOwner ? 'banner.owner' : 'banner.notManageable') };
    if (!p.isShopAccount && !p.hasPin && p.active) return { tone: 'info', labelKey: k('banner.noPin') };
    return null;
  },
  // the face the person logs in with (the file route's rules); a shop phone has none
  photo: (p) => (p && !p.isShopAccount ? photoUrl(p.facePhotoPath) : null),
  gear(p) {
    if (!p || !p.manageable) return [];
    // 0106: correct the name, change the face (never on an archived person; a shop phone has no face)
    const edits: FormAction<Person>[] = p.active
      ? [{ id: 'rename', labelKey: k('actions.rename'), needs: MANAGE, dialog: RenameDialog }, ...(p.isShopAccount ? [] : [{ id: 'face', labelKey: k('actions.face'), needs: MANAGE, dialog: FaceDialog }])]
      : [];
    return [
      ...edits,
      p.active
        ? { id: 'archive', readOnlyAllowed: true, labelKey: k('actions.archive'), needs: MANAGE, destructive: true, confirm: { titleKey: k('actions.archiveTitle'), bodyKey: k('actions.archiveBody'), values: (x) => ({ name: x.displayName }) }, run: (c, x) => c.callOp(peopleSetActive, { userId: x.userId, active: false }), errorKeys: { last_owner: k('errors.lastOwner'), owner_transfer_pending: k('errors.ownerTransferPending') } }
        : { id: 'unarchive', labelKey: k('actions.unarchive'), needs: MANAGE, run: (c, x) => c.callOp(peopleSetActive, { userId: x.userId, active: true }) },
    ];
  },
  titleField: { id: 'displayName', labelKey: k('fields.name'), widget: 'char', get: (_d, p) => p?.displayName ?? '', readOnly: () => true },
  left: [
    { id: 'role', labelKey: k('fields.role'), widget: 'selection', required: true, useOptions: useRoleOptions, get: (d) => d.roleId, set: (d, v) => ({ ...d, roleId: typeof v === 'string' ? v : '' }), hidden: roleLocked },
    // the role as the server names it, when the caller may not change it (it may be a role he cannot give)
    { ...readOnly('roleName', (p) => roleLabel(p.roleName)), labelKey: k('fields.role'), hidden: (p) => !roleLocked(p) },
    readOnly('kind', kindText),
    readOnly('phone', (p) => maskedPhone(p.phoneTail) || null),
  ],
  right: [
    readOnly('state', (p) => i18n.t(`users.state.${personState(p)}`, { ns: 'parametres' })),
    readOnly('pin', (p) => (p.isShopAccount ? null : i18n.t(p.hasPin ? 'users.pin.set' : 'users.pin.unset', { ns: 'parametres' }))),
    readOnly('access', (p) => accessBadge(p)?.text ?? (accessState(p) === 'active' ? i18n.t('users.access.active', { ns: 'parametres' }) : null)),
  ],
  tabs: [
    { id: 'appareils', labelKey: k('tabs.appareils'), panel: PersonDevices, left: [], right: [] },
    { id: 'droits', labelKey: k('tabs.droits'), panel: PersonRights, left: [], right: [] },
  ],
};
