// An invented account admin for tests and Playwright (made-up people, drawn faces only): people, roles, devices
// and enrolment codes over one in-memory state, with the server rules the screens show: the PIN asked again
// (pin_required until the step-up route accepted the PIN; then fresh), roles.list for the owner only, a person
// "manageable" or not, a shop phone account on a draft-only role only, the last owner kept, a revoked device,
// a one-time code per request (never twice the same).
import {
  aiConnectorsSettings,
  companyLegalGet,
  fiscalCompanySet,
  companySetAiConnectors,
  companyIndustryGet,
  companyLetterheadGet,
  companyLetterheadRemove,
  companyOnboardingGet,
  companySetIndustry,
  companySetOnboarding,
  companySetLegalDetails,
  devicesList,
  devicesRevoke,
  enrolmentsCancel,
  enrolmentsList,
  ownerTransferCancel,
  ownerTransferConfirm,
  ownerTransferGet,
  ownerTransferRequest,
  peopleCreate,
  peopleCreateShop,
  peopleList,
  peopleRename,
  peopleResetPin,
  peopleSetActive,
  peopleSetFace,
  peopleSetRole,
  peopleUnlock,
  peopleUnlockNow,
  peopleUnlockPassword,
  planSummary,
  rolesAssignable,
  rolesCreate,
  rolesList,
  rolesRename,
  rolesSetActive,
  rolesSetPermissions,
  type OpDef,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry, RouteFixtures } from '../../api/transport';
import { withRequired } from './catalogue';

type Person = OpOutput<typeof peopleList>[number];
type Role = OpOutput<typeof rolesList>[number];
type Device = OpOutput<typeof devicesList>[number];
type Enrolment = OpOutput<typeof enrolmentsList>[number];
type Legal = OpOutput<typeof companyLegalGet>;

export const uid = (n: number) => `00000000-0000-4000-8000-${String(8000 + n).padStart(12, '0')}`;
export const ROLE = { owner: uid(1), admin: uid(2), chef: uid(3), magasin: uid(4), atelier: uid(5), ancien: uid(6) } as const;
export const PERSON = { owner: uid(11), karim: uid(12), nadia: uid(13), locked: uid(14), noPin: uid(15), shop: uid(16), archived: uid(17), otherOwner: uid(18) } as const;
export const DEVICE = { ownerPc: uid(21), karimPhone: uid(22), nadiaPhone: uid(23), lockedPhone: uid(24), shopPhone: uid(25), oldPhone: uid(26) } as const;
export const ENROLMENT = { hind: uid(31), shop: uid(32), leila: uid(33) } as const;
export const GOOD_PIN = '482913';
export const ADMIN_NOW = '2026-11-18T10:00:00Z';

const ALL = ['sales.view', 'sales.manage', 'partners.view', 'partners.edit', 'employees.view', 'employees.edit', 'wages.view', 'users.manage', 'company.edit', 'stock.view_movements'];

export function demoRoles(): Role[] {
  const r = (id: string, name: string, permissions: string[], extra: Partial<Role> = {}): Role => ({ id, name, templateKey: null, isOwner: false, draftOnly: false, permissions, active: true, members: 1, ...extra });
  return [
    r(ROLE.owner, 'Propriétaire', [...ALL, 'sale_prices.view', 'stock.post'], { isOwner: true, templateKey: 'owner', members: 2 }),
    r(ROLE.admin, 'Administration', ['sales.view', 'sale_prices.view', 'partners.view', 'users.manage', 'employees.view'], { templateKey: 'admin' }),
    r(ROLE.chef, 'Chef de chantier', ['sites.view', 'attendance.draft', 'employees.view', 'site_requests.draft'], { templateKey: 'chef_chantier', members: 2 }),
    r(ROLE.magasin, 'Magasin', ['stock.view_movements', 'stock.post'], { members: 0 }),
    r(ROLE.atelier, "Téléphone d'atelier", ['production.draft', 'stock.view_movements'], { draftOnly: true, templateKey: 'shop' }),
    r(ROLE.ancien, 'Ancien rôle', ['partners.view'], { active: false, members: 0 }),
  ];
}

export function demoPeople(): Person[] {
  const p = (userId: string, displayName: string, roleId: string, extra: Partial<Person> = {}): Person => {
    const role = demoRoles().find((x) => x.id === roleId)!;
    return { userId, displayName, facePhotoPath: `file:${userId.replace('-8000-', '-9000-')}`, isShopAccount: false, roleId, roleName: role.name, isOwner: role.isOwner, active: true, hasPin: true, locked: false, phoneTail: userId.slice(-2), manageable: true, lockMinutesLeft: null, hasPassword: false, invitedUntil: null, pwLockMinutesLeft: null, ...extra };
  };
  return [
    p(PERSON.owner, 'Samir Démo', ROLE.owner, { manageable: false }),
    p(PERSON.otherOwner, 'Leila Démo', ROLE.owner, { manageable: false }),
    p(PERSON.karim, 'Karim Exemple', ROLE.chef, { hasPassword: true }),
    p(PERSON.nadia, 'Nadia Fictive', ROLE.admin),
    p(PERSON.locked, 'Youssef Bloqué', ROLE.chef, { locked: true }),
    p(PERSON.noPin, 'Hind Nouvelle', ROLE.magasin, { hasPin: false, invitedUntil: '2026-11-25T10:00:00Z' }),
    p(PERSON.shop, 'Atelier principal', ROLE.atelier, { isShopAccount: true, facePhotoPath: null, hasPin: false, phoneTail: null }),
    p(PERSON.archived, 'Omar Parti', ROLE.magasin, { active: false }),
  ];
}

export function demoDevices(): Device[] {
  const d = (id: string, label: string, userId: string, name: string, extra: Partial<Device> = {}): Device => ({ id, label, userId, displayName: name, isShop: false, kind: 'phone', enrolledAt: '2026-10-01T08:00:00Z', revokedAt: null, lastSessionAt: '2026-11-17T09:30:00Z', appSeenAt: null, ...extra });
  return [
    d(DEVICE.ownerPc, 'PC bureau', PERSON.owner, 'Samir Démo', { kind: 'web' }),
    d(DEVICE.karimPhone, 'Téléphone de Karim', PERSON.karim, 'Karim Exemple'),
    d(DEVICE.nadiaPhone, 'Téléphone de Nadia', PERSON.nadia, 'Nadia Fictive'),
    d(DEVICE.lockedPhone, 'Téléphone de Youssef', PERSON.locked, 'Youssef Bloqué'),
    d(DEVICE.shopPhone, "Téléphone d'atelier", PERSON.shop, 'Atelier principal', { isShop: true, kind: 'shop' }),
    d(DEVICE.oldPhone, 'Ancien téléphone', PERSON.karim, 'Karim Exemple', { revokedAt: '2026-11-01T10:00:00Z', lastSessionAt: '2026-10-30T18:00:00Z' }),
  ];
}

/** Unused sign-up links (0106 enrolments.list): one for a person, one for the shop phone, one the caller may not cancel. */
export function demoEnrolments(): Enrolment[] {
  const e = (id: string, forUserId: string, forName: string, label: string, extra: Partial<Enrolment> = {}): Enrolment => ({ id, forUserId, forName, isShop: false, label, createdBy: PERSON.owner, createdByName: 'Samir Démo', createdAt: '2026-11-18T09:55:00Z', expiresAt: '2026-11-18T10:05:00Z', manageable: true, ...extra });
  return [
    e(ENROLMENT.hind, PERSON.noPin, 'Hind Nouvelle', 'Téléphone de Hind'),
    e(ENROLMENT.shop, PERSON.shop, 'Atelier principal', "Téléphone d'atelier 2", { isShop: true, createdAt: '2026-11-18T09:58:00Z', expiresAt: '2026-11-18T10:08:00Z' }),
    e(ENROLMENT.leila, PERSON.otherOwner, 'Leila Démo', 'Tablette de Leila', { createdBy: PERSON.otherOwner, createdByName: 'Leila Démo', manageable: false, createdAt: '2026-11-18T09:50:00Z', expiresAt: '2026-11-18T10:00:00Z' }),
  ];
}

/** Invented legal details (0106 company.legal_get): made-up numbers in the server's shapes, approved by the Checker. */
export function demoLegal(): Legal {
  return {
    legalName: 'Atelier Démo SARL',
    legalForm: 'SARL',
    capitalText: '100 000 DH',
    capitalCentimes: 10_000_000,
    ice: '001234567000089',
    taxId: '12345678',
    tradeRegister: '54321',
    tradeRegisterCity: 'Casablanca',
    professionalTax: '34567890',
    cnssNumber: '7654321',
    address: "12 rue de l'Exemple",
    city: 'Casablanca',
    phone: '+212522000000',
    email: 'contact@exemple.ma',
    bankName: 'Banque Démo',
    bankAccount: '011780000012345678901234',
    legalRev: 3,
    checkStatus: 'approved',
    updatedAt: '2026-11-10T09:00:00Z',
  };
}

/** The server's digit rules (0106): [min, max] once the spaces are removed. */
const LEGAL_DIGITS: Record<string, [number, number]> = { ice: [15, 15], taxId: [6, 10], tradeRegister: [1, 10], professionalTax: [5, 12], cnssNumber: [7, 10], bankAccount: [24, 24] };

/** "100 000 DH" from centimes (the server's capital_text). */
const capitalText = (centimes: number) => `${String(Math.floor(centimes / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} DH`;

export interface AdminOptions {
  /** The caller is the owner (roles.list allowed, every role assignable). Default true. */
  owner?: boolean;
  /** The PIN was typed recently: no step-up asked. Default false (the first change asks it). */
  fresh?: boolean;
  /** 0156: the locked person's lock is a worker's timed lock (12 minutes left) instead of until unlocked. */
  timedLock?: boolean;
  /** 0210: Karim's password locked for 9 minutes. */
  pwLock?: boolean;
  /** #372: the company's installable-app switch is off on the server: a typed code is asked for but never made. Default false. */
  installOff?: boolean;
  /** The company's AI connector switch as the server stores it (ai_connectors.settings). Default: off, never consented. */
  ai?: Partial<OpOutput<typeof aiConnectorsSettings>>;
}

/** The AI connector switch of a company that never turned it on. */
export const AI_OFF: OpOutput<typeof aiConnectorsSettings> = { connectorsAllowed: false, draftsAllowed: false, vendors: [], consentVersion: null, consentByName: null, consentAt: null };

/** POST /v1/files for a face photo (kind face since 0106, contract files.ts FileUploadAnswer): the id the page made. */
export function faceUploadRoute(body: unknown): Answer {
  const b = body as { query?: string; bytes?: number };
  const q = new URLSearchParams(b.query ?? '');
  if (q.get('kind') !== 'face' || !q.get('id')) return { status: 400, body: { code: 'invalid_input' } };
  return { status: 200, body: { id: q.get('id'), mime: 'image/png', bytes: b.bytes ?? 0 } };
}

const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });

/** The whole admin server: op fixtures and the two routes (enrolments, step-up). */
export function adminServer(opts: AdminOptions = {}) {
  const owner = opts.owner ?? true;
  const state = {
    roles: demoRoles(),
    people: demoPeople(),
    devices: demoDevices(),
    enrolments: demoEnrolments(),
    legal: demoLegal(),
    transfer: null as OpOutput<typeof ownerTransferGet>,
    ai: { ...AI_OFF, ...opts.ai } as OpOutput<typeof aiConnectorsSettings>,
    fresh: opts.fresh ?? false,
    codes: [] as string[],
    sheets: [] as string[],
    made: 0,
  };
  if (opts.pwLock) Object.assign(state.people.find((p) => p.userId === PERSON.karim)!, { pwLockMinutesLeft: 9 });
  if (opts.timedLock) Object.assign(state.people.find((p) => p.userId === PERSON.locked)!, { lockMinutesLeft: 12 });
  const role = (id: string) => state.roles.find((r) => r.id === id);
  const person = (id: string) => state.people.find((p) => p.userId === id);
  const counted = () => state.roles.map((r) => ({ ...r, members: state.people.filter((p) => p.roleId === r.id && p.active).length }));
  /** A PIN-guarded op: refused until the step-up route accepted the PIN. */
  const guarded = (op: OpDef, run: (input: Record<string, unknown>) => Answer): FixtureEntry => ({
    op,
    answer: (raw) => (state.fresh ? run(raw as Record<string, unknown>) : fail(401, 'pin_required')),
  });
  /** No PIN since the 2026-12-04 PIN reduction (people.rename, enrolments.cancel, company.owner_transfer_cancel). */
  const free = (op: OpDef, run: (input: Record<string, unknown>) => Answer): FixtureEntry => ({ op, answer: (raw) => run(raw as Record<string, unknown>) });
  const ownerOnly = (run: (i: Record<string, unknown>) => Answer) => (i: Record<string, unknown>) => (owner ? run(i) : fail(403, 'forbidden_role'));
  const manageable = (id: unknown) => {
    const p = person(String(id));
    return p && p.manageable ? p : null;
  };

  let letterhead: string | null = null;
  let fiscal: NonNullable<Legal['fiscal']> = { kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null, arfIssuedOn: null, arfWasRecorded: false };
  let metadata: OpOutput<typeof companyOnboardingGet> = { logoFileId: null, vatLabel: null };
  let industry: OpOutput<typeof companyIndustryGet> = { industries: [], primary: null, detail: null, suggested: null };
  const entries: FixtureEntry[] = [
    { op: peopleList, answer: () => ok(state.people) },
    { op: rolesList, answer: () => (owner ? ok(counted()) : fail(403, 'forbidden_role')) },
    {
      op: rolesAssignable,
      answer: () =>
        ok(
          state.roles
            .filter((r) => r.active && (owner || !r.isOwner))
            .map(({ active: _a, members: _m, ...r }) => r),
        ),
    },
    { op: devicesList, answer: () => ok(state.devices) },
    guarded(peopleSetRole, (i) => {
      const p = manageable(i.userId);
      const r = role(String(i.roleId));
      if (!p || !r) return fail(403, 'forbidden_role');
      if (r.isOwner) return fail(409, 'owner_role_not_assignable');
      if (!r.active) return fail(409, 'role_inactive');
      if (p.isShopAccount !== r.draftOnly) return fail(409, 'draft_only_role');
      Object.assign(p, { roleId: r.id, roleName: r.name, isOwner: r.isOwner });
      return ok({ ok: true });
    }),
    guarded(peopleSetActive, (i) => {
      const p = manageable(i.userId);
      if (!p) return fail(403, 'forbidden_role');
      p.active = i.active === true;
      return ok({ ok: true });
    }),
    guarded(peopleResetPin, (i) => {
      const p = manageable(i.userId);
      const d = state.devices.find((x) => x.id === i.deviceId && x.userId === i.userId && !x.revokedAt);
      if (!p || !d) return fail(404, 'not_found');
      p.hasPin = false;
      return ok({ ok: true });
    }),
    guarded(peopleUnlock, (i) => {
      const p = manageable(i.userId);
      const d = state.devices.find((x) => x.id === i.deviceId && x.userId === i.userId && !x.revokedAt);
      if (!p || !d) return fail(404, 'not_found');
      const wasLocked = p.locked;
      Object.assign(p, { locked: false, hasPin: false, lockMinutesLeft: null });
      return ok({ wasLocked });
    }),
    guarded(peopleUnlockNow, (i) => {
      const p = manageable(i.userId);
      if (!p) return fail(404, 'not_found');
      const wasLocked = p.locked && p.lockMinutesLeft !== null;
      if (wasLocked) Object.assign(p, { locked: false, lockMinutesLeft: null });
      return ok({ wasLocked });
    }),
    guarded(peopleUnlockPassword, (i) => {
      const p = manageable(i.userId);
      if (!p) return fail(404, 'not_found');
      const wasLocked = p.pwLockMinutesLeft !== null;
      if (wasLocked) p.pwLockMinutesLeft = null;
      return ok({ wasLocked });
    }),
    guarded(peopleCreate, (i) => {
      const r = role(String(i.roleId));
      if (!r) return fail(404, 'not_found');
      if (r.isOwner) return fail(409, 'owner_role_not_assignable');
      if (r.draftOnly) return fail(409, 'draft_only_role');
      // invented rule: a number ending in 99 is someone else's
      if (String(i.phone).endsWith('99')) return fail(409, 'phone_taken');
      state.made += 1;
      const userId = uid(100 + state.made);
      state.people.push({ userId, displayName: String(i.displayName), facePhotoPath: String(i.facePhotoPath), isShopAccount: false, roleId: r.id, roleName: r.name, isOwner: r.isOwner, active: true, hasPin: false, locked: false, phoneTail: String(i.phone).slice(-2), manageable: true, lockMinutesLeft: null, hasPassword: false, invitedUntil: null, pwLockMinutesLeft: null });
      return ok({ id: userId });
    }),
    guarded(peopleCreateShop, (i) => {
      const r = role(String(i.roleId));
      if (!r || !r.draftOnly) return fail(409, 'draft_only_role');
      state.made += 1;
      const userId = uid(100 + state.made);
      state.people.push({ userId, displayName: String(i.label), facePhotoPath: null, isShopAccount: true, roleId: r.id, roleName: r.name, isOwner: false, active: true, hasPin: false, locked: false, phoneTail: null, manageable: true, lockMinutesLeft: null, hasPassword: false, invitedUntil: null, pwLockMinutesLeft: null });
      return ok({ id: userId });
    }),
    guarded(
      rolesCreate,
      ownerOnly((i) => {
        if (state.roles.some((r) => r.name === i.name)) return fail(409, 'role_name_taken');
        state.made += 1;
        const from = i.copyFrom ? role(String(i.copyFrom)) : undefined;
        const id = uid(200 + state.made);
        state.roles.push({ id, name: String(i.name), templateKey: null, isOwner: false, draftOnly: i.draftOnly === true, permissions: from ? [...from.permissions] : [], active: true, members: 0 });
        return ok({ id });
      }),
    ),
    guarded(
      rolesRename,
      ownerOnly((i) => {
        const r = role(String(i.roleId));
        if (!r) return fail(404, 'not_found');
        if (r.isOwner) return fail(409, 'owner_role_locked');
        r.name = String(i.name);
        for (const p of state.people) if (p.roleId === r.id) p.roleName = r.name;
        return ok({ ok: true });
      }),
    ),
    guarded(
      rolesSetPermissions,
      ownerOnly((i) => {
        const r = role(String(i.roleId));
        if (!r) return fail(404, 'not_found');
        if (r.isOwner) return fail(409, 'owner_role_locked');
        const codes = new Set((i.codes as string[]).flatMap((c) => withRequired(c)));
        if (codes.has('connectors.link')) return fail(400, 'unknown_permission');
        r.permissions = [...codes].sort();
        return ok({ codes: r.permissions });
      }),
    ),
    guarded(
      rolesSetActive,
      ownerOnly((i) => {
        const r = role(String(i.roleId));
        if (!r) return fail(404, 'not_found');
        if (i.active === false && state.people.some((p) => p.roleId === r.id && p.active)) return fail(409, 'role_in_use');
        r.active = i.active === true;
        return ok({ ok: true });
      }),
    ),
    free(peopleRename, (i) => {
      const p = manageable(i.userId);
      if (!p) return fail(403, 'forbidden_role');
      p.displayName = String(i.displayName);
      return ok({ ok: true });
    }),
    guarded(peopleSetFace, (i) => {
      const p = manageable(i.userId);
      if (!p) return fail(403, 'forbidden_role');
      if (p.isShopAccount) return fail(400, 'invalid_event');
      p.facePhotoPath = String(i.facePhotoPath);
      return ok({ ok: true });
    }),
    { op: enrolmentsList, answer: () => ok(state.enrolments) },
    free(enrolmentsCancel, (i) => {
      const e = state.enrolments.find((x) => x.id === i.enrolmentId);
      // already cancelled or expired: ok, nothing done
      if (!e) return ok({ ok: true });
      if (!e.manageable) return fail(403, 'forbidden_role');
      state.enrolments = state.enrolments.filter((x) => x !== e);
      return ok({ ok: true });
    }),
    { op: companyLegalGet, answer: (raw) => ok({ ...state.legal, ...((raw as OpInput<typeof companyLegalGet>).withFiscal ? { fiscal } : {}) }) },
    guarded(fiscalCompanySet, (i) => {
      const { id: _id, arfChange, ...terms } = i as OpInput<typeof fiscalCompanySet>;
      if (fiscal.arfWasRecorded && terms.arfIssuedOn !== fiscal.arfIssuedOn && !arfChange) return fail(400, 'arf_change_reason_required');
      fiscal = { ...terms, arfWasRecorded: fiscal.arfWasRecorded || terms.arfIssuedOn !== null };
      return ok({ ok: true });
    }),
    { op: companyOnboardingGet, answer: () => ok(metadata) },
    { op: companyLetterheadGet, answer: () => ok({ fileId: letterhead }) },
    { op: companyLetterheadRemove, answer: () => { letterhead = null; return ok({ ok: true as const }); } },
    { op: companyIndustryGet, answer: () => ok(industry) },
    { op: companySetIndustry, answer: (raw) => {
      const input = raw as OpInput<typeof companySetIndustry>;
      industry = { industries: input.industries, primary: input.industries.length ? (input.primary ?? input.industries[0]!) : null, detail: input.detail ?? null, suggested: null };
      return ok({ ok: true });
    } },
    { op: companySetOnboarding, answer: (input) => {
      metadata = { ...metadata, ...input as OpInput<typeof companySetOnboarding> };
      return ok({ ok: true });
    } },
    { op: planSummary, answer: () => ok({ planTier: 'pro', maxLogins: 12, activeLogins: 5, monthlyAiDocs: 300, extraAiDocs: 0, usedAiDocs: 42 }) },
    guarded(companySetLegalDetails, (i) => {
      // the server's checks: digits once the spaces are removed, an RC with its court city
      for (const [key, [min, max]] of Object.entries(LEGAL_DIGITS)) {
        const v = i[key];
        if (typeof v === 'string' && !new RegExp(`^[0-9]{${min},${max}}$`).test(v.replace(/\s/g, ''))) return fail(400, key === 'ice' ? 'invalid_ice' : 'invalid_event');
      }
      const next = { ...state.legal, ...i } as Legal;
      if (next.tradeRegister && !next.tradeRegisterCity) return fail(400, 'invalid_event');
      if ('capitalCentimes' in i) next.capitalText = typeof i.capitalCentimes === 'number' ? capitalText(i.capitalCentimes) : null;
      // the same values again change nothing (replay-safe by value); a real change opens the Checker's check
      const before = state.legal as unknown as Record<string, unknown>;
      if (Object.keys(i).some((key) => before[key] !== i[key])) state.legal = { ...next, legalRev: state.legal.legalRev + 1, checkStatus: 'waiting', updatedAt: ADMIN_NOW };
      return ok({ legalRev: state.legal.legalRev });
    }),
    guarded(devicesRevoke, (i) => {
      const d = state.devices.find((x) => x.id === i.deviceId);
      if (!d) return fail(404, 'not_found');
      d.revokedAt = ADMIN_NOW;
      return ok({ ok: true });
    }),
    { op: ownerTransferGet, answer: () => ok(state.transfer) },
    // 0098 / 0402: the AI connector switch, read and set by the owner only (setting it asks the PIN)
    { op: aiConnectorsSettings, answer: () => (owner ? ok(state.ai) : fail(403, 'forbidden_role')) },
    guarded(
      companySetAiConnectors,
      ownerOnly((i) => {
        if (i.allowed === false) {
          state.ai = { ...state.ai, connectorsAllowed: false };
          return ok({ ok: true });
        }
        const vendors = (i.vendors as ('claude' | 'chatgpt')[] | undefined) ?? [];
        if (vendors.length === 0 || typeof i.consentVersion !== 'string' || i.consentVersion.trim() === '') return fail(409, 'invalid_event');
        state.ai = { ...state.ai, connectorsAllowed: true, vendors: [...new Set(vendors)].sort(), consentVersion: i.consentVersion.trim(), consentByName: 'Samir Démo', consentAt: ADMIN_NOW };
        return ok({ ok: true });
      }),
    ),
    guarded(
      ownerTransferRequest,
      ownerOnly((i) => {
        if (state.transfer) return fail(409, 'owner_transfer_pending');
        const to = person(String(i.toUserId));
        const r = role(String(i.demoteRoleId));
        if (!to || !to.active || to.isShopAccount || to.isOwner || !r || !r.active || r.isOwner || r.draftOnly) return fail(409, 'invalid_event');
        const from = state.people.find((p) => p.isOwner);
        if (!from) return fail(409, 'last_owner');
        state.made += 1;
        const created = {
          id: uid(400 + state.made),
          fromUserId: from.userId,
          fromName: from.displayName,
          toUserId: to.userId,
          toName: to.displayName,
          demoteRoleId: r.id,
          demoteRoleName: r.name,
          createdAt: ADMIN_NOW,
          expiresAt: '2026-12-02T10:00:00Z',
          canConfirm: false,
          canCancel: true,
        };
        state.transfer = created;
        return ok({ id: created.id });
      }),
    ),
    free(
      ownerTransferCancel,
      ownerOnly((i) => {
        if (!state.transfer || state.transfer.id !== String(i.transferId)) return fail(409, 'owner_transfer_expired');
        state.transfer = null;
        return ok({ ok: true });
      }),
    ),
    guarded(ownerTransferConfirm, (i) => {
      if (!state.transfer || state.transfer.id !== String(i.transferId)) return fail(409, 'owner_transfer_expired');
      if (!state.transfer.canConfirm) return fail(403, 'forbidden_role');
      const from = person(state.transfer.fromUserId);
      const to = person(state.transfer.toUserId);
      const ownerRole = state.roles.find((r) => r.isOwner);
      const demoteRole = role(state.transfer.demoteRoleId);
      if (!from || !to || !ownerRole || !demoteRole) return fail(409, 'invalid_event');
      Object.assign(from, { roleId: demoteRole.id, roleName: demoteRole.name, isOwner: false, manageable: true });
      Object.assign(to, { roleId: ownerRole.id, roleName: ownerRole.name, isOwner: true, manageable: false });
      state.transfer = null;
      return ok({ ok: true });
    }),
  ];

  const routes: RouteFixtures = {
    'POST /v1/files': (body) => {
      const b = body as { query?: string; bytes?: number };
      const query = new URLSearchParams(b.query);
      if (query.get('kind') === 'catalog' && query.has('id')) {
        return { status: 200, body: { id: query.get('id'), mime: 'image/png', bytes: b.bytes ?? 0 } };
      }
      return faceUploadRoute(body);
    },
    'POST /v1/auth/step-up': (body) => {
      if ((body as { pin?: string } | undefined)?.pin !== GOOD_PIN) return fail(401, 'invalid_login');
      state.fresh = true;
      return { status: 200, body: { ok: true } };
    },
    'POST /v1/auth/enrolments': (body) => {
      if (!state.fresh) return fail(401, 'pin_required');
      const b = body as { forUserId: string; isShop: boolean; label: string; withShortCode?: boolean };
      const p = manageable(b.forUserId);
      if (!p || p.isShopAccount !== b.isShop) return fail(403, 'forbidden_role');
      state.made += 1;
      // 43 base64url characters, a new one each time (never reused)
      const code = `Enrol${String(state.made).padStart(6, '0')}`.padEnd(43, 'x');
      state.codes.push(code);
      // #372: a 12-digit typed code only when asked (withShortCode) and the company switch is on (the server's rule)
      const shortCode = b.withShortCode === true && !opts.installOff ? String(100000000000 + state.made * 7919).slice(0, 12) : undefined;
      return { status: 200, body: { enrolmentId: uid(300 + state.made), code, expiresInSeconds: 600, ...(shortCode ? { shortCode } : {}) } };
    },
    // 0193 an access sheet: a new one-time password each time (invented, Crockford letters), 7 days
    'POST /v1/auth/credentials': (body) => {
      if (!state.fresh) return fail(401, 'pin_required');
      const p = manageable((body as { userId?: string } | undefined)?.userId);
      if (!p || p.isOwner) return fail(403, 'forbidden_role');
      if (p.isShopAccount) return fail(400, 'invalid_event');
      state.made += 1;
      const n = String(state.made).padStart(4, '0');
      const expiresAt = '2026-11-25T10:00:00Z';
      p.invitedUntil = expiresAt;
      state.sheets.push(`K7QM-4HX2-${n}`);
      return { status: 200, body: { login: `+21261234${String(p.phoneTail ?? '00').padStart(4, '0')}`, temporaryPassword: `K7QM-4HX2-${n}`, expiresAt } };
    },
  };
  return { entries, routes, state };
}
