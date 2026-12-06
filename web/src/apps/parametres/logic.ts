// Paramètres › Utilisateurs & Sociétés: the pure rules of the screens (no React). Who may act on whom is the
// database's (people.list says it per row: manageable; roles.list answers the owner only); the web only hides
// what the person cannot do and says why. Every change to people, roles and devices asks for the PIN again
// (the ops are stepUp: the client opens the PIN dialog on pin_required and retries once).
import { Phone, type devicesList, type OpOutput, type peopleList, type rolesAssignable, type rolesList } from '@erp/contract';
import { i18n } from '../../i18n';
import type { ListQueryLike } from '../../views/search/model';
import { localPage, type LocalPage } from '../../views/list/types';
import { normalizeDigits } from '../../views/form/parse';

export type Person = OpOutput<typeof peopleList>[number];
export type Device = OpOutput<typeof devicesList>[number];
export type RoleRow = OpOutput<typeof rolesList>[number];
export type AssignableRole = OpOutput<typeof rolesAssignable>[number];

export function roleLabel(name: string): string {
  const exact = 'roleNames.' + name;
  if (i18n.exists(exact, { ns: 'parametres' })) return String(i18n.t(exact as 'roleNames.admin', { ns: 'parametres' }));
  const lower = 'roleNames.' + name.toLowerCase();
  return i18n.exists(lower, { ns: 'parametres' }) ? String(i18n.t(lower as 'roleNames.admin', { ns: 'parametres' })) : name;
}

// ---- people -------------------------------------------------------------------------------------------

/** The Utilisateurs list's filters: kind (OR), state (OR), the two groups AND-ed; archived only with "Archivés". */
export function filterPeople(all: readonly Person[], filters: readonly string[]): Person[] {
  const kinds = filters.filter((f) => f === 'internal' || f === 'shop');
  const locked = filters.includes('locked');
  const noPin = filters.includes('no_pin');
  const archived = filters.includes('archived');
  return all.filter(
    (p) =>
      (archived ? !p.active : p.active) &&
      (kinds.length === 0 || kinds.includes(p.isShopAccount ? 'shop' : 'internal')) &&
      (!locked || p.locked) &&
      (!noPin || (!p.hasPin && !p.isShopAccount)),
  );
}

export function peoplePage(all: readonly Person[], query: ListQueryLike): LocalPage<Person> {
  return localPage(filterPeople(all, query.filters), query, {
    search: { name: (p) => p.displayName, role: (p) => `${roleLabel(p.roleName)} ${p.roleName}` },
    sort: { name: (p) => p.displayName, role: (p) => roleLabel(p.roleName) },
  });
}

/** The state pill of a person: Bloqué (too many wrong PINs) > Archivé > PIN à choisir > Actif. */
export function personState(p: Pick<Person, 'active' | 'locked' | 'hasPin' | 'isShopAccount'>): 'locked' | 'archived' | 'no_pin' | 'active' {
  if (p.locked) return 'locked';
  if (!p.active) return 'archived';
  if (!p.hasPin && !p.isShopAccount) return 'no_pin';
  return 'active';
}

/**
 * 0193 the password access: an access sheet not used yet (Invité, until its end), a password of his own (Actif),
 * or none (signs in with a device link only). A shop account never has one.
 */
export function accessState(p: Pick<Person, 'isShopAccount' | 'hasPassword' | 'invitedUntil'>): 'invited' | 'active' | null {
  if (p.isShopAccount) return null;
  if (p.invitedUntil !== null) return 'invited';
  return p.hasPassword ? 'active' : null;
}

/**
 * "Générer des identifiants" is offered on an active person the caller may manage, never on an owner (his sheet
 * comes from Mosaid after a call-back) nor a shop account (no password). The server refuses the rest anyway.
 */
export function canIssueCredentials(p: Pick<Person, 'manageable' | 'active' | 'isOwner' | 'isShopAccount'>): boolean {
  return p.manageable && p.active && !p.isOwner && !p.isShopAccount;
}

/** "•• •• •• 78" from the last digits the server lets us see (never the whole number). */
export function maskedPhone(tail: string | null): string {
  return tail ? `•• •• •• ${tail}` : '';
}

/**
 * What a person types for a phone -> E.164 for people.create, or null when it is not a phone number.
 * Moroccan habits: "06 12 34 56 78" / "0612345678" -> +212612345678, "00212…" -> "+212…", "+212 6…" kept.
 */
export function normalizePhone(text: string): string | null {
  let s = normalizeDigits(text).replace(/[\s.()-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  else if (/^0[5-7]\d{8}$/.test(s)) s = `+212${s.slice(1)}`;
  return Phone.safeParse(s).success ? s : null;
}

// ---- devices ------------------------------------------------------------------------------------------

export const DEVICE_KINDS = ['phone', 'web', 'shop', 'connector'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/**
 * A device's kind. devices.list carries `kind` from 0098 on (phone | web | shop | connector, the AI assistant's
 * connection); before that only isShop is there (browsers enrolled before 0098 show as phones, as the server does).
 */
export function deviceKind(d: Pick<Device, 'isShop'> & { kind?: string }): DeviceKind {
  if (d.kind && (DEVICE_KINDS as readonly string[]).includes(d.kind)) return d.kind as DeviceKind;
  return d.isShop ? 'shop' : 'phone';
}

/** Devices filters: kind (OR); "Révoqués" shows the revoked ones, else the active ones. */
export function filterDevices(all: readonly Device[], filters: readonly string[]): Device[] {
  const kinds = filters.filter((f) => (DEVICE_KINDS as readonly string[]).includes(f));
  const revoked = filters.includes('revoked');
  return all.filter((d) => (revoked ? d.revokedAt !== null : d.revokedAt === null) && (kinds.length === 0 || kinds.includes(deviceKind(d))));
}

export function devicesPage(all: readonly Device[], query: ListQueryLike): LocalPage<Device> {
  return localPage(filterDevices(all, query.filters), query, {
    search: { label: (d) => d.label, person: (d) => d.displayName ?? '' },
    sort: { label: (d) => d.label, person: (d) => d.displayName ?? '', enrolledAt: (d) => d.enrolledAt, lastSessionAt: (d) => d.lastSessionAt ?? '' },
  });
}

/**
 * The phones / browsers of this person that may choose a new PIN after a reset or an unlock (people.reset_pin /
 * people.unlock take one: "an active phone of that person", 0041). Never a shop phone, never an AI connector.
 */
export function pinDevicesOf(devices: readonly Device[], userId: string): Device[] {
  return devices.filter((d) => d.userId === userId && d.revokedAt === null && (deviceKind(d) === 'phone' || deviceKind(d) === 'web'));
}

// ---- enrolment links ----------------------------------------------------------------------------------

/** Minutes an enrolment code lives (the server's ENROL_SECONDS = 10 min, single use). */
export const ENROL_MINUTES = 10;

/**
 * The link a new device opens (same address as the CLI's enrolLink): the code rides in the #fragment, so it
 * never reaches a server log or a Referer. Shown and turned into a QR in the page only: Mosaid never sends it.
 */
export function enrolLink(code: string, origin: string): string {
  return `${origin.replace(/\/+$/, '')}/enrol#c=${code}`;
}

/** The default name of the new device in the list ("Téléphone de Samir", "Téléphone d'atelier"). */
export function defaultDeviceLabel(p: Pick<Person, 'displayName' | 'isShopAccount'>, words: { phoneOf: (name: string) => string; shop: string }): string {
  return (p.isShopAccount ? words.shop : words.phoneOf(p.displayName)).slice(0, 60);
}

// ---- roles --------------------------------------------------------------------------------------------

/** One record type for the role screens: roles.list rows (owner) or roles.assignable rows (others, read only). */
export interface RoleRec {
  id: string;
  name: string;
  templateKey: string | null;
  isOwner: boolean;
  draftOnly: boolean;
  permissions: string[];
  active: boolean;
  /** null when the caller is not the owner (roles.assignable has no counts). */
  members: number | null;
  /** The caller may change this role: the owner, on any role but the owner role itself. */
  editable: boolean;
}

export function roleRecs(owner: boolean, rows: readonly (RoleRow | AssignableRole)[]): RoleRec[] {
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    templateKey: r.templateKey,
    isOwner: r.isOwner,
    draftOnly: r.draftOnly,
    permissions: [...r.permissions],
    active: 'active' in r ? r.active : true,
    members: 'members' in r ? r.members : null,
    editable: owner && !r.isOwner,
  }));
}

export function rolesPage(all: readonly RoleRec[], query: ListQueryLike): LocalPage<RoleRec> {
  const archived = query.filters.includes('archived');
  const shop = query.filters.includes('shop');
  return localPage(
    all.filter((r) => (archived ? !r.active : r.active) && (!shop || r.draftOnly)),
    query,
    { search: { name: (r) => `${roleLabel(r.name)} ${r.name}` }, sort: { name: (r) => roleLabel(r.name), members: (r) => r.members ?? 0 } },
  );
}

/**
 * Roles a person may be given: the assignable ones (the server's list for the caller); a shop phone account takes
 * the draft-only roles, a person the others (the database's shop-phone guard, 0016).
 */
/** The template role of the construction pack (0079): hidden while the pack is off (0175), never deleted. */
export const PACK_ROLE_TEMPLATES: readonly string[] = ['chef_chantier'];

/** Rows without the construction pack's template roles while the pack is off; all of them otherwise. */
export function withoutPackRoles<T extends { templateKey: string | null }>(rows: readonly T[], packOn: boolean): T[] {
  return packOn ? [...rows] : rows.filter((r) => r.templateKey === null || !PACK_ROLE_TEMPLATES.includes(r.templateKey));
}

/**
 * The roles offered on Nouvelle personne: draft-only ones for a shop phone, the others for a person. Never the
 * Propriétaire role (live test 2026-11-30): the owner seat is not given from this form, even by the owner.
 */
export function roleChoices(roles: readonly AssignableRole[], shopAccount: boolean): AssignableRole[] {
  return roles.filter((r) => !r.isOwner && r.draftOnly === shopAccount);
}

// ---- Types d'activités (activity_types.save, audit S5) ---------------------------------------------------------

/**
 * The key of a new activity type (the op wants ^[a-z_]{1,40}$): the name without accents, lower case, every
 * other sign an underscore; a key already taken gets _b, _c … (letters only). Never shown to anyone.
 */
export function activityTypeKey(name: string, taken: readonly string[]): string {
  const base =
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36) || 'type';
  if (!taken.includes(base)) return base;
  for (let i = 1; i < 26 * 26; i++) {
    const tail = i < 26 ? String.fromCharCode(97 + i) : String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
    const k = `${base}_${tail}`;
    if (!taken.includes(k)) return k;
  }
  return base;
}

/** A new type goes after the others (sort steps of 10, as the seeded six; the op caps sort at 1000). */
export function nextSort(types: readonly { sort: number }[]): number {
  return Math.min(1000, types.reduce((m, x) => Math.max(m, x.sort), 0) + 10);
}

/**
 * People added but not signed in yet (the "pending invites"): active, not an owner, not a shop phone, and either an
 * access sheet not used yet (even if its 7 days are over) or nothing given at all (no sheet, no password, no PIN).
 * Only what the list already carries: never a password.
 */
export function pendingInvites(people: readonly Person[]): Person[] {
  return people
    .filter((p) => p.active && !p.isOwner && !p.isShopAccount && p.manageable && (p.invitedUntil !== null || (!p.hasPassword && !p.hasPin)))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** The sheet of a pending person: still valid, over, or never made. */
export function inviteState(p: Pick<Person, 'invitedUntil'>, now: Date): 'valid' | 'expired' | 'none' {
  if (p.invitedUntil === null) return 'none';
  return new Date(p.invitedUntil).getTime() < now.getTime() ? 'expired' : 'valid';
}
