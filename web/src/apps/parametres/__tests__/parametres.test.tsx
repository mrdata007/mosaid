// W12 Paramètres (J06 users / access rights; never an e-mail invitation): the permission catalogue equals the
// database's, ticks pull in what they require and a shop phone role takes the shop-safe codes only; people (role,
// archive, reset PIN / unlock on one of the person's phones, a new device by link + QR, the PIN asked again),
// roles (owner-only editing; the others read what they may give), devices (kind incl. connector, revoke with the
// PIN), the company and the general page; a new person (phone, face, role) and the shop phone account.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { companySetLegalDetails, enrolmentsList, LEGAL_FORMS, mePermissions, peopleRename, planStatus, recoveryGet, recoverySetEmail } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { currentLanguage, i18n, setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { companyServer, demoPlan } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { PARAMETRES } from '../app';
import { ALL_CODES, CODE_GROUPS, dependents, LATER_CODES, shopViolations, sitePriceMix, tickable, toggleCode, withRequired } from '../catalogue';
import { adminServer, DEVICE, GOOD_PIN, PERSON, ROLE, uid, type AdminOptions } from '../fixtures';
import { deviceKind, enrolLink, filterDevices, filterPeople, maskedPhone, normalizePhone, personState, pinDevicesOf, roleChoices, roleLabel, type Device } from '../logic';
import { chooseVersion, dataCodewords, qrMatrix } from '../qr';
import { demoDevices, demoLegal, demoPeople, demoRoles, ENROLMENT } from '../fixtures';
import { legalFormOptions, problemText } from '../company';
import { legalInput, legalProblem, legalProblems, toLegalDraft } from '../legal';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const OWNER_CODES = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage'];

function renderAt(path: string, opts: { permissions?: string[]; admin?: AdminOptions; first?: FixtureEntry[]; recoveryEmail?: string; recoveryChannels?: { sms: boolean; email: boolean }; pwa?: 'on' | 'off' } = {}) {
  const admin = adminServer(opts.admin);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? OWNER_CODES), ...companyServer({ isOwner: opts.admin?.owner ?? true, recoveryEmail: opts.recoveryEmail ?? null }), ...admin.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo', ...(opts.pwa ? { pwa: opts.pwa } : {}) } },
    ...(opts.recoveryChannels ? { 'POST /v1/web/recovery/channels': { status: 200, body: opts.recoveryChannels } } : {}),
    'POST /v1/files': (b) => ({ status: 200, body: { id: new URLSearchParams((b as { query: string }).query).get('id'), mime: 'image/png', bytes: 10 } }),
    ...admin.routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, admin, transport, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** The client's step-up dialog: type the PIN and confirm. */
async function typePin(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await user.type(within(dialog).getByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
  await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
}

describe('permission catalogue', () => {
  it('holds every code of the database with the same requires and shop rule; only connectors.link is extra', () => {
    const src = readFileSync(join(process.cwd(), '../db/src/permissions.ts'), 'utf8');
    const db = [...src.matchAll(/\{ code: '([a-z_]+\.[a-z_]+)', requires: \[([^\]]*)\], shopSafe: (true|false)/g)].map((m) => ({
      code: m[1]!,
      requires: [...m[2]!.matchAll(/'([a-z_.]+)'/g)].map((x) => x[1]!),
      shopSafe: m[3] === 'true',
    }));
    expect(db.length).toBeGreaterThan(50);
    const mine = new Map(ALL_CODES.map((x) => [x.code, x]));
    for (const d of db) expect(mine.get(d.code), d.code).toEqual({ code: d.code, requires: d.requires, shopSafe: d.shopSafe });
    const extra = ALL_CODES.map((x) => x.code).filter((c) => !db.some((d) => d.code === c));
    expect(extra).toEqual([...LATER_CODES]);
    // each code once, each with a French label and its group's label
    expect(new Set(ALL_CODES.map((x) => x.code)).size).toBe(ALL_CODES.length);
    for (const x of ALL_CODES) expect(i18n.exists(`parametres:codes.${x.code.replace('.', '_')}`), x.code).toBe(true);
    for (const g of CODE_GROUPS) expect(i18n.exists(`parametres:groups.${g.id}`), g.id).toBe(true);
  });

  it('a tick pulls in what it requires; untick removes what needs it', () => {
    expect(withRequired('vat.view').sort()).toEqual(['expenses.view', 'partners.view', 'purchase_prices.view', 'purchases.view', 'sale_prices.view', 'sales.view', 'vat.view'].sort());
    expect([...toggleCode(new Set(), 'wages.edit', true)].sort()).toEqual(['employees.view', 'wages.edit', 'wages.view']);
    expect(dependents('employees.view')).toEqual(expect.arrayContaining(['employees.edit', 'wages.view', 'wages.edit', 'attendance.approve', 'costs.view', 'audit.view']));
    expect([...toggleCode(new Set(['employees.view', 'employees.edit', 'wages.view', 'sales.view']), 'employees.view', false)]).toEqual(['sales.view']);
  });

  it('a shop phone role (draft only) takes the shop-safe codes only', () => {
    expect(tickable('production.draft', true)).toBe(true);
    expect(tickable('stock.post', true)).toBe(false);
    expect(tickable('stock.post', false)).toBe(true);
    expect(shopViolations(['production.draft', 'sales.view'], true)).toEqual(['sales.view']);
    expect(shopViolations(['sales.view'], false)).toEqual([]);
    // 0170: site rights + price rights -> a warning (never a block); sites.view_all or no site code -> none
    expect(sitePriceMix(['sites.view', 'purchase_prices.view', 'purchases.view'])).toEqual(['purchase_prices.view']);
    expect(sitePriceMix(['attendance.draft', 'sale_prices.view', 'purchase_prices.view'])).toEqual(['purchase_prices.view', 'sale_prices.view']);
    expect(sitePriceMix(['sites.view', 'sites.view_all', 'purchase_prices.view'])).toEqual([]);
    expect(sitePriceMix(['purchase_prices.view', 'sale_prices.view'])).toEqual([]);
    expect(sitePriceMix(['sites.view', 'stock.view_movements'])).toEqual([]);
  });
});

describe('admin rules', () => {
  it('phone numbers: Moroccan habits to E.164, anything else refused', () => {
    expect(normalizePhone('06 12 34 56 78')).toBe('+212612345678');
    expect(normalizePhone('0712345678')).toBe('+212712345678');
    expect(normalizePhone('00212 6 12 34 56 78')).toBe('+212612345678');
    expect(normalizePhone('+33 6 12 34 56 78')).toBe('+33612345678');
    expect(normalizePhone('612')).toBeNull();
    expect(normalizePhone('abc')).toBeNull();
    expect(maskedPhone('78')).toBe('•• •• •• 78');
    expect(maskedPhone(null)).toBe('');
  });

  it('person state and the list filters', () => {
    const people = demoPeople();
    expect(personState({ active: true, locked: true, hasPin: true, isShopAccount: false })).toBe('locked');
    expect(personState({ active: false, locked: false, hasPin: true, isShopAccount: false })).toBe('archived');
    expect(personState({ active: true, locked: false, hasPin: false, isShopAccount: false })).toBe('no_pin');
    expect(personState({ active: true, locked: false, hasPin: false, isShopAccount: true })).toBe('active');
    expect(filterPeople(people, [])).toHaveLength(7);
    expect(filterPeople(people, ['shop']).map((p) => p.userId)).toEqual([PERSON.shop]);
    expect(filterPeople(people, ['locked']).map((p) => p.userId)).toEqual([PERSON.locked]);
    expect(filterPeople(people, ['archived']).map((p) => p.userId)).toEqual([PERSON.archived]);
  });

  it('device kinds (connector from 0098, the old rows by isShop), the phones that may choose a new PIN', () => {
    // A row as an API before 0098 sent it (no kind): the kind falls back on isShop.
    const { kind: _kind, ...base } = demoDevices()[0]!;
    expect(deviceKind({ ...base, kind: 'connector' } as Device & { kind: string })).toBe('connector');
    expect(deviceKind({ ...base, kind: 'web' } as Device & { kind: string })).toBe('web');
    expect(deviceKind({ ...base, isShop: true })).toBe('shop');
    expect(deviceKind(base)).toBe('phone');
    expect(pinDevicesOf(demoDevices(), PERSON.karim).map((d) => d.id)).toEqual([DEVICE.karimPhone]);
    expect(pinDevicesOf(demoDevices(), PERSON.shop)).toEqual([]);
    expect(filterDevices(demoDevices(), ['revoked']).map((d) => d.id)).toEqual([DEVICE.oldPhone]);
    expect(filterDevices(demoDevices(), ['shop']).map((d) => d.id)).toEqual([DEVICE.shopPhone]);
  });

  it('the enrolment link carries the code in the fragment only; roles a person may take', () => {
    expect(enrolLink('abc', 'https://app.mosaid.ma/')).toBe('https://app.mosaid.ma/enrol#c=abc');
    const assignable = demoRoles().map(({ active: _a, members: _m, ...r }) => r);
    expect(roleChoices(assignable, true).map((r) => r.id)).toEqual([ROLE.atelier]);
    expect(roleChoices(assignable, false).map((r) => r.id)).not.toContain(ROLE.atelier);
    // never the owner seat (live test 2026-11-30), whoever asks
    expect(assignable.some((r) => r.isOwner)).toBe(true);
    expect(roleChoices(assignable, false).map((r) => r.id)).not.toContain(ROLE.owner);
    expect(roleChoices(assignable, true).map((r) => r.id)).not.toContain(ROLE.owner);
  });
});

describe('QR code', () => {
  it('"hello" at level M is the matrix OpenCV decoded (checked once by hand, kept as the reference)', () => {
    const rows = qrMatrix('hello', 'M').map((r) => r.map((b) => (b ? '#' : '.')).join(''));
    expect(rows).toEqual([
      '#######..##...#######',
      '#.....#..##...#.....#',
      '#.###.#..#..#.#.###.#',
      '#.###.#...##..#.###.#',
      '#.###.#..##.#.#.###.#',
      '#.....#.#..##.#.....#',
      '#######.#.#.#.#######',
      '...........##........',
      '#..#.##.##...#.#.....',
      '..#.##....#...#....##',
      '...##.####..##...##.#',
      '###.##..#..#.....#.##',
      '.##.#.##..#.#.#.#....',
      '........##.#...##.#.#',
      '#######...#..#.#.###.',
      '#.....#.#.####.##....',
      '#.###.#....#..###...#',
      '#.###.#.##.#...#.####',
      '#.###.#..##.#...#.#.#',
      '#.....#..##..##......',
      '#######.#####..#.#.#.',
    ]);
  });

  it('an enrolment link fits version 5 at M; capacities as the standard; too long is refused', () => {
    const link = enrolLink('A'.repeat(43), 'https://app.mosaid.ma');
    expect(chooseVersion(new TextEncoder().encode(link).length, 'M')).toBe(5);
    expect(qrMatrix(link, 'M')).toHaveLength(37);
    expect(dataCodewords(1, 'L')).toBe(19);
    expect(dataCodewords(1, 'M')).toBe(16);
    expect(dataCodewords(10, 'M')).toBe(216);
    expect(() => qrMatrix('x'.repeat(400), 'M')).toThrow('qr_too_long');
  });
});

describe('tile and menus', () => {
  it('the owner sees Paramètres with every entry; users.manage without company.edit has no Sociétés', () => {
    const owner = new Set(OWNER_CODES);
    expect(visibleApps(APPS, owner).map((a) => a.id)).toContain('parametres');
    const ids = (g: Set<string>) => visibleMenu(PARAMETRES, g).flatMap((n) => [n.id, ...(n.children ?? []).map((c) => c.id)]);
    // audit S4: Assistants IA › Mes connexions IA for every member (OWNER_CODES has no ai_log.view)
    // 1130: Documents acceptés for every member (each sees their own acceptances)
    expect(ids(owner)).toEqual(['general', 'documents-acceptes', 'utilisateurs-societes', 'utilisateurs', 'roles', 'appareils', 'inscriptions', 'societes', 'assistants-ia', 'mes-connexions-ia']);
    expect(ids(new Set(['users.manage']))).not.toContain('societes');
    expect(visibleMenu(PARAMETRES, new Set(['sales.view'])).map((n) => n.id)).toEqual(['documents-acceptes', 'assistants-ia']);
  });
});

describe('Utilisateurs', () => {
  it('list: active people with role and state; the shop filter', async () => {
    renderAt('/a/parametres/utilisateurs');
    const row = (await screen.findByText('Youssef Bloqué')).closest('tr')!;
    expect(within(row).getByText('Bloqué')).toBeInTheDocument();
    expect(within(row).getByText('Chef de chantier')).toBeInTheDocument();
    expect(screen.queryByText('Omar Parti')).toBeNull();
    expect(within(within(screen.getByRole('table')).getByText('Hind Nouvelle').closest('tr')!).getByText('PIN à choisir')).toBeInTheDocument();
  });

  it('change the role: the PIN is asked again, then people.set_role', async () => {
    const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`);
    const role = await screen.findByRole('combobox', { name: 'Rôle' });
    await user.selectOptions(role, ROLE.magasin);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await typePin(user);
    await waitFor(() => expect(calls('people.set_role')).toHaveLength(2));
    expect(calls('people.set_role')[1]!.input).toEqual({ userId: PERSON.karim, roleId: ROLE.magasin });
  });

  it('an owner (not manageable): role read only, no button, a plain note', async () => {
    renderAt(`/a/parametres/utilisateurs/${PERSON.otherOwner}`);
    expect(await screen.findByText('Propriétaire du compte : personne d\'autre ne peut le modifier.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Rôle' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter son téléphone' })).toBeNull();
  });

  it('a locked person: Débloquer on his one active phone (the revoked one is not offered)', async () => {
    const { user, calls, admin } = renderAt(`/a/parametres/utilisateurs/${PERSON.locked}`, { admin: { fresh: true } });
    await user.click(await screen.findByRole('button', { name: 'Débloquer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Débloquer Youssef Bloqué' });
    expect(within(dialog).getByRole('radio', { name: /Téléphone de Youssef/ })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Débloquer' }));
    await waitFor(() => expect(calls('people.unlock')).toHaveLength(1));
    expect(calls('people.unlock')[0]!.input).toEqual({ userId: PERSON.locked, deviceId: DEVICE.lockedPhone });
    await waitFor(() => expect(admin.state.people.find((p) => p.userId === PERSON.locked)!.locked).toBe(false));
  });

  it('0156 a timed lock: minutes left, "Débloquer maintenant" (confirm, PIN kept: no phone to choose)', async () => {
    const { user, calls, admin } = renderAt(`/a/parametres/utilisateurs/${PERSON.locked}`, { admin: { fresh: true, timedLock: true } });
    expect(await screen.findByText(/il pourra réessayer dans 12 minutes/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Débloquer' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Débloquer maintenant' }));
    const dialog = await screen.findByRole('dialog', { name: 'Débloquer Youssef Bloqué maintenant' });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /Confirmer|Débloquer|OK/ }));
    await waitFor(() => expect(calls('people.unlock_now')).toHaveLength(1));
    expect(calls('people.unlock_now')[0]!.input).toEqual({ userId: PERSON.locked });
    expect(calls('people.unlock')).toHaveLength(0);
    await waitFor(() => expect(admin.state.people.find((p) => p.userId === PERSON.locked)!.locked).toBe(false));
  });

  it('0210 a password lock: minutes left, "Débloquer le mot de passe" (confirm), PIN untouched', async () => {
    const { user, calls, admin } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { admin: { fresh: true, pwLock: true } });
    expect(await screen.findByText(/nouveau navigateur possible dans 9 minutes/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Débloquer le mot de passe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Débloquer le mot de passe de Karim Exemple' });
    await user.click(within(dialog).getByRole('button', { name: /Confirmer|Débloquer|OK/ }));
    await waitFor(() => expect(calls('people.unlock_password')).toHaveLength(1));
    expect(calls('people.unlock_password')[0]!.input).toEqual({ userId: PERSON.karim });
    expect(calls('people.unlock_now')).toHaveLength(0);
    await waitFor(() => expect(admin.state.people.find((p) => p.userId === PERSON.karim)!.pwLockMinutesLeft).toBeNull());
    expect(admin.state.people.find((p) => p.userId === PERSON.karim)!.hasPin).toBe(true);
  });

  it('no password lock: no "Débloquer le mot de passe"', async () => {
    renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { admin: { fresh: true } });
    expect(await screen.findByRole('heading', { name: 'Karim Exemple' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Débloquer le mot de passe' })).toBeNull();
  });

  it('no PIN chosen yet: "Ajouter son téléphone", no "Réinitialiser le PIN"', async () => {
    const { calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.noPin}`, { admin: { fresh: true } });
    expect(await screen.findByRole('button', { name: 'Ajouter son téléphone' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réinitialiser le PIN' })).toBeNull();
    expect(calls('people.reset_pin')).toHaveLength(0);
  });

  it('Ajouter son téléphone: the PIN asked in the dialog, then a one-time link and its QR; nothing is sent by e-mail', async () => {
    const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`);
    await user.click(await screen.findByRole('button', { name: 'Ajouter son téléphone' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter son téléphone' });
    expect(within(dialog).getByLabelText("Nom de l'appareil")).toHaveValue('Téléphone de Karim Exemple');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le lien' }));
    await user.type(await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));
    const done = await screen.findByRole('dialog', { name: 'Lien pour Karim Exemple' });
    const link = within(done).getByLabelText("Lien d'inscription") as HTMLInputElement;
    expect(link.value).toMatch(/\/enrol#c=Enrol\d{6}x+$/);
    expect(within(done).getByRole('img', { name: "QR du lien d'inscription" })).toBeInTheDocument();
    expect(within(done).getByText(/n'envoie ce lien à personne/)).toBeInTheDocument();
    const posts = calls('POST /v1/auth/enrolments');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.input).toEqual({ forUserId: PERSON.karim, isShop: false, label: 'Téléphone de Karim Exemple' });
    expect(calls('POST /v1/auth/step-up')).toHaveLength(1);
    // the code is in the page only: never in storage
    expect(JSON.stringify({ ...localStorage })).not.toContain('Enrol');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('Enrol');
  });

  describe('#372 manual enrolment code', () => {
    async function makeCode(opts: Parameters<typeof renderAt>[1], tick: boolean) {
      const r = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, opts);
      await r.user.click(await screen.findByRole('button', { name: 'Ajouter son téléphone' }));
      const dialog = await screen.findByRole('dialog', { name: 'Ajouter son téléphone' });
      if (tick) await r.user.click(within(dialog).getByRole('checkbox', { name: /code à 12 chiffres/ }));
      return { ...r, dialog };
    }

    it('owner, installable app on: the choice is offered, the 12-digit code is shown once next to the QR and the link', async () => {
      const { user, calls, dialog } = await makeCode({ pwa: 'on', admin: { fresh: true } }, true);
      await user.click(within(dialog).getByRole('button', { name: 'Créer le lien' }));
      const done = await screen.findByRole('dialog', { name: 'Lien pour Karim Exemple' });
      const code = within(done).getByLabelText('Code à 12 chiffres') as HTMLInputElement;
      expect(code.value).toMatch(/^\d{4} \d{4} \d{4}$/);
      expect(within(done).getByLabelText("Lien d'inscription")).toBeInTheDocument();
      expect(within(done).getByRole('img', { name: "QR du lien d'inscription" })).toBeInTheDocument();
      expect(calls('POST /v1/auth/enrolments')[0]!.input).toEqual({ forUserId: PERSON.karim, isShop: false, label: 'Téléphone de Karim Exemple', withShortCode: true });
      // shown once: closed, then a new dialog has no code; nothing stored
      const digits = code.value.replaceAll(' ', '');
      await user.click(within(done).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
      expect(screen.queryByDisplayValue(code.value)).toBeNull();
      expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(digits);
    });

    it('the PIN asked first still works, and the choice survives the PIN step', async () => {
      const { user, calls, dialog } = await makeCode({ pwa: 'on' }, true);
      await user.click(within(dialog).getByRole('button', { name: 'Créer le lien' }));
      await user.type(await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));
      const done = await screen.findByRole('dialog', { name: 'Lien pour Karim Exemple' });
      expect(within(done).getByLabelText('Code à 12 chiffres')).toBeInTheDocument();
      expect(calls('POST /v1/auth/enrolments')[1]!.input).toMatchObject({ withShortCode: true });
    });

    it('not ticked: the link and QR only, no code is asked for (default unchanged)', async () => {
      const { user, calls, dialog } = await makeCode({ pwa: 'on', admin: { fresh: true } }, false);
      await user.click(within(dialog).getByRole('button', { name: 'Créer le lien' }));
      const done = await screen.findByRole('dialog', { name: 'Lien pour Karim Exemple' });
      expect(within(done).queryByLabelText('Code à 12 chiffres')).toBeNull();
      expect(calls('POST /v1/auth/enrolments')[0]!.input).not.toHaveProperty('withShortCode');
    });

    it('installable app off for the session: no choice offered', async () => {
      const { dialog } = await makeCode({ pwa: 'off', admin: { fresh: true } }, false);
      expect(within(dialog).queryByRole('checkbox')).toBeNull();
    });

    it('the server made no code (company switch off): the owner is told, the link still works', async () => {
      const { user, dialog } = await makeCode({ pwa: 'on', admin: { fresh: true, installOff: true } }, true);
      await user.click(within(dialog).getByRole('button', { name: 'Créer le lien' }));
      const done = await screen.findByRole('dialog', { name: 'Lien pour Karim Exemple' });
      expect(within(done).queryByLabelText('Code à 12 chiffres')).toBeNull();
      expect(within(done).getByRole('alert')).toHaveTextContent("Le code à saisir n'a pas été créé");
      expect(within(done).getByLabelText("Lien d'inscription")).toBeInTheDocument();
    });

    it('Arabic: the choice and the code are shown in Arabic, the code in Western digits left to right', async () => {
      try {
        await setLanguage('ar', document, '');
        await i18n.loadNamespaces(['parametres']);
        const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { pwa: 'on', admin: { fresh: true } });
        const open = await screen.findByRole('button', { name: i18n.t('parametres:users.actions.enrol') });
        await user.click(open);
        const dialog = await screen.findByRole('dialog', { name: i18n.t('parametres:users.actions.enrol') });
        await user.click(within(dialog).getByRole('checkbox', { name: i18n.t('parametres:enrol.withShortCode') }));
        await user.click(within(dialog).getByRole('button', { name: i18n.t('parametres:enrol.create') }));
        const code = (await screen.findByLabelText(i18n.t('parametres:enrol.shortCode'))) as HTMLInputElement;
        expect(i18n.t('parametres:enrol.shortCode')).toMatch(/[\u0600-\u06FF]/);
        expect(code.value).toMatch(/^\d{4} \d{4} \d{4}$/);
        expect(code.dir).toBe('ltr');
        expect(calls('POST /v1/auth/enrolments')[0]!.input).toMatchObject({ withShortCode: true });
      } finally {
        await setLanguage('fr', document, '');
      }
    });
  });

  it('tab Appareils: revoke one device (the PIN again on the server)', async () => {
    const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { admin: { fresh: true } });
    await user.click(await screen.findByRole('tab', { name: 'Appareils' }));
    const row = (await screen.findByText('Téléphone de Karim')).closest('tr')!;
    expect(within(screen.getByText('Ancien téléphone').closest('tr')!).queryByRole('button', { name: 'Révoquer' })).toBeNull();
    await user.click(within(row).getByRole('button', { name: /Options pour/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Révoquer' }));
    await user.click(within(await screen.findByRole('dialog', { name: "Révoquer l'appareil" })).getByRole('button', { name: 'Révoquer' }));
    await waitFor(() => expect(calls('devices.revoke')).toHaveLength(1));
    expect(calls('devices.revoke')[0]!.input).toEqual({ deviceId: DEVICE.karimPhone });
  });

  it('tab Droits d\'accès: the role\'s ticks, read only', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`);
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    const tick = await screen.findByRole('checkbox', { name: /Faire l'appel \(brouillon\)/ });
    expect(tick).toBeChecked();
    expect(tick).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Enregistrer les droits' })).toBeNull();
  });
});

describe('Nouvelle personne', () => {
  it('checks the phone and the role; face photo is optional and still uploaded when chosen', async () => {
    const { user, calls, router } = renderAt('/a/parametres/nouvel-utilisateur', { admin: { fresh: true } });
    await user.type(await screen.findByLabelText('Nom'), 'Rachid Nouveau');
    await user.type(screen.getByLabelText('Téléphone'), '06 12');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(screen.getByText('Numéro de mobile non reconnu (ex. 06 12 34 56 78).')).toBeInTheDocument();
    expect(screen.queryByText('Choisissez la photo du visage.')).toBeNull();
    expect(calls('people.create')).toHaveLength(0);
    await user.clear(screen.getByLabelText('Téléphone'));
    await user.type(screen.getByLabelText('Téléphone'), '06 12 34 56 78');
    // the shop phone role is not offered to a person
    const role = screen.getByRole('combobox', { name: 'Rôle' });
    expect(within(role).queryByRole('option', { name: "Téléphone d'atelier" })).toBeNull();
    // nor the Propriétaire role: the owner seat is never given from this form (live test 2026-11-30)
    expect(within(role).queryByRole('option', { name: 'Propriétaire' })).toBeNull();
    expect(within(role).getByRole('option', { name: 'Chef de chantier' })).toBeInTheDocument();
    await user.selectOptions(role, ROLE.chef);
    await user.upload(screen.getByLabelText('Photo du visage (facultatif)'), new File([new Uint8Array([1, 2, 3])], 'visage.png', { type: 'image/png' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('people.create')).toHaveLength(1));
    const upload = calls('POST /v1/files')[0]!.input as { query: string };
    const fileId = new URLSearchParams(upload.query).get('id');
    expect(new URLSearchParams(upload.query).get('kind')).toBe('face');
    expect(calls('people.create')[0]!.input).toEqual({ displayName: 'Rachid Nouveau', phone: '+212612345678', roleId: ROLE.chef, facePhotoPath: `file:${fileId}` });
    await user.click(await screen.findByRole('button', { name: 'Plus tard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/parametres/utilisateurs/${uid(101)}`));
  });

  it('Block B7: creating a person without a face photo succeeds with facePhotoPath: null and no upload', async () => {
    const { user, calls, router } = renderAt('/a/parametres/nouvel-utilisateur', { admin: { fresh: true } });
    await user.type(await screen.findByLabelText('Nom'), 'Salma Comptable');
    await user.type(screen.getByLabelText('Téléphone'), '06 22 33 44 55');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rôle' }), ROLE.chef);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('people.create')).toHaveLength(1));
    expect(calls('POST /v1/files')).toHaveLength(0);
    expect(calls('people.create')[0]!.input).toEqual({ displayName: 'Salma Comptable', phone: '+212622334455', roleId: ROLE.chef, facePhotoPath: null });
    // a person just added: the next step is asked (give the access, or later)
    expect(await screen.findByRole('heading', { name: "Enregistré. Comment donner l'accès à Salma Comptable ?" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/a/parametres/nouvel-utilisateur');
    await user.click(screen.getByRole('button', { name: 'Plus tard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/parametres/utilisateurs/${uid(101)}`));
  });

  it('the shop phone account: a label and a draft-only role, no phone, no face', async () => {
    const { user, calls } = renderAt('/a/parametres/nouvel-utilisateur', { admin: { fresh: true } });
    await user.click(await screen.findByRole('radio', { name: "Téléphone d'atelier" }));
    expect(screen.queryByLabelText('Téléphone')).toBeNull();
    await user.type(screen.getByLabelText('Nom du téléphone'), 'Atelier 2');
    const role = screen.getByRole('combobox', { name: 'Rôle' });
    expect(within(role).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choisissez un rôle', "Téléphone d'atelier"]);
    await user.selectOptions(role, ROLE.atelier);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('people.create_shop')).toHaveLength(1));
    expect(calls('people.create_shop')[0]!.input).toEqual({ label: 'Atelier 2', roleId: ROLE.atelier });
    expect(calls('POST /v1/files')).toHaveLength(0);
  });

  it('phone_taken is said plainly', async () => {
    const { user } = renderAt('/a/parametres/nouvel-utilisateur', { admin: { fresh: true } });
    await user.type(await screen.findByLabelText('Nom'), 'Double');
    await user.type(screen.getByLabelText('Téléphone'), '0612345699');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rôle' }), ROLE.chef);
    await user.upload(screen.getByLabelText('Photo du visage (facultatif)'), new File([new Uint8Array([1])], 'v.png', { type: 'image/png' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText("Ce numéro est déjà celui d'une autre personne. Saisissez un autre numéro.")).toBeInTheDocument();
  });
});

describe('Rôles', () => {
  it('the owner: every role with members; the archived one behind its filter', async () => {
    renderAt('/a/parametres/roles');
    const row = (await screen.findByText('Chef de chantier')).closest('tr')!;
    expect(within(row).getByText('2')).toBeInTheDocument();
    expect(screen.queryByText('Ancien rôle')).toBeNull();
    expect(screen.getByRole('link', { name: 'Nouveau' })).toBeInTheDocument();
  });

  it('a users.manage holder (not owner): the roles he may give, read only, and why', async () => {
    const { calls } = renderAt('/a/parametres/roles', { admin: { owner: false } });
    expect(await screen.findByText('Seul le propriétaire modifie les rôles. Vous voyez ceux que vous pouvez donner.')).toBeInTheDocument();
    expect(await screen.findByText('Chef de chantier')).toBeInTheDocument();
    expect(screen.queryByText('Propriétaire')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    expect(calls('roles.list')).toHaveLength(0);
  });

  it('ticks: a code brings what it requires; save sends the set (PIN again) and shows the server\'s answer', async () => {
    const { user, calls } = renderAt(`/a/parametres/roles/${ROLE.magasin}`);
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    await user.click(await screen.findByRole('checkbox', { name: /Modifier les salaires/ }));
    expect(screen.getByRole('checkbox', { name: /Voir les salaires/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Voir les employés/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Enregistrer les droits' }));
    await typePin(user);
    await waitFor(() => expect(calls('roles.set_permissions')).toHaveLength(2));
    expect(calls('roles.set_permissions')[1]!.input).toEqual({ roleId: ROLE.magasin, codes: ['employees.view', 'stock.post', 'stock.view_movements', 'wages.edit', 'wages.view'] });
    expect(await screen.findByText('Droits enregistrés')).toBeInTheDocument();
  });

  it('0170: site rights + a price right -> a warning (save still allowed); no warning on a role without site rights', async () => {
    const { user } = renderAt(`/a/parametres/roles/${ROLE.chef}`);
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    expect(screen.queryByText(/droits de chantier et de prix/)).toBeNull();
    await user.click(await screen.findByRole('checkbox', { name: /Voir les prix d'achat/ }));
    expect(await screen.findByText(/droits de chantier et de prix ensemble.*Voir les prix d'achat/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer les droits' })).toBeEnabled();
  });

  it('a shop phone role: only the shop-safe codes can be ticked', async () => {
    const { user } = renderAt(`/a/parametres/roles/${ROLE.atelier}`);
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    expect(await screen.findByRole('checkbox', { name: /Préparer une fabrication \(brouillon\)/ })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /Voir les ventes/ })).toBeDisabled();
    expect(screen.getAllByText(/brouillons seulement/i).length).toBeGreaterThan(0);
  });

  it('the rights grid shows the labels only: no raw permission code (sales.view...) next to a right', async () => {
    const { user } = renderAt(`/a/parametres/roles/${ROLE.atelier}`);
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    await screen.findByRole('checkbox', { name: /Voir les ventes/ });
    expect(screen.queryByText('sales.view')).toBeNull();
    expect(document.querySelector('.mo-admin__group code')).toBeNull();
    expect(screen.getByRole('checkbox', { name: /Voir les ventes/ })).toHaveAccessibleName(/^Voir les ventes\s*$/);
  });

  it('connectors.link is a tickable code; a server that lacks it says so in French', async () => {
    const { user } = renderAt(`/a/parametres/roles/${ROLE.magasin}`, { admin: { fresh: true } });
    await user.click(await screen.findByRole('tab', { name: "Droits d'accès" }));
    const link = await screen.findByRole('checkbox', { name: /Relier un assistant IA/ });
    // the raw code is NOT shown next to the right (labels only)
    expect(screen.queryByText('connectors.link')).toBeNull();
    await user.click(link);
    await user.click(screen.getByRole('button', { name: 'Enregistrer les droits' }));
    expect(await screen.findByText("Un de ces droits n'est pas pris en charge dans cette version. Rechargez la page.")).toBeInTheDocument();
  });

  it('the owner role is never edited', async () => {
    renderAt(`/a/parametres/roles/${ROLE.owner}`);
    expect(await screen.findByText('Le rôle Propriétaire a tous les droits ; il ne peut pas être modifié.')).toBeInTheDocument();
  });

  it('a new role copied from another (roles.create, PIN again)', async () => {
    const { user, calls } = renderAt('/a/parametres/roles/new', { admin: { fresh: true } });
    await user.type(await screen.findByRole('textbox', { name: 'Nom du rôle' }), 'Chef adjoint');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Copier les droits de' }), ROLE.chef);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('roles.create')).toHaveLength(1));
    expect(calls('roles.create')[0]!.input).toEqual({ name: 'Chef adjoint', copyFrom: ROLE.chef, draftOnly: false });
  });

  it('A7: built-in role keys are translated in French and Arabic while custom names pass through unchanged', async () => {
    const expectedFr: Record<string, string> = {
      owner: 'Propriétaire',
      admin: 'Administrateur',
      achats: 'Achats',
      ventes: 'Ventes',
      finance: 'Finance',
      rh: 'RH',
      magasin: 'Magasin',
      warehouse: 'Magasin',
      production: 'Production',
      checker: 'Vérificateur',
      worker: 'Ouvrier',
      rep: 'Commercial terrain',
      driver: 'Chauffeur',
      office: 'Bureau',
      chef_chantier: 'Chef de chantier',
      comptable_lecture: 'Comptable (lecture seule)',
      shop: "Téléphone d'atelier",
    };
    try {
      await setLanguage('fr', document, '');
      await i18n.loadNamespaces(['parametres']);
      for (const [key, fr] of Object.entries(expectedFr)) {
        expect(roleLabel(key), `fr:${key}`).toBe(fr);
      }
      expect(roleLabel('Chef adjoint')).toBe('Chef adjoint');
      await setLanguage('ar', document, '');
      await i18n.loadNamespaces(['parametres']);
      for (const key of Object.keys(expectedFr)) {
        expect(roleLabel(key), `ar:${key}`).toMatch(/[\u0600-\u06FF]/);
      }
    } finally {
      await setLanguage('fr', document, '');
    }
  });
});

describe('Appareils', () => {
  it('list: active devices with their kind; revoke from the device (PIN asked)', async () => {
    const { user, calls } = renderAt('/a/parametres/appareils');
    expect(await screen.findByText('PC bureau')).toBeInTheDocument();
    expect(within(screen.getByText('Téléphone de Karim').closest('tr')!).getByText('Téléphone')).toBeInTheDocument();
    expect(screen.queryByText('Ancien téléphone')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    await user.click(screen.getByText('Téléphone de Nadia'));
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Révoquer' }));
    await user.click(within(await screen.findByRole('dialog', { name: "Révoquer l'appareil" })).getByRole('button', { name: 'Révoquer' }));
    await typePin(user);
    await waitFor(() => expect(calls('devices.revoke')).toHaveLength(2));
    expect(calls('devices.revoke')[1]!.input).toEqual({ deviceId: DEVICE.nadiaPhone });
  });
});

describe('read-only company (plan expired): only what the server still allows stays open', () => {
  const readOnly = () => [fixture(planStatus, demoPlan({ access: 'read_only' }))];

  it('Révoquer a device and Archiver a person stay enabled', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { first: readOnly() });
    expect(await screen.findByText("Lecture seule : impossible d'ajouter ou de modifier.")).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Archiver' })).toBeEnabled();
    // the other writes of the same menu stay locked
    expect(screen.getByRole('menuitem', { name: 'Corriger le nom' })).toBeDisabled();
  });

  it('Révoquer on the device sheet stays enabled', async () => {
    const { user } = renderAt('/a/parametres/appareils', { first: readOnly() });
    await user.click(await screen.findByText('Téléphone de Nadia'));
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Révoquer' })).toBeEnabled();
  });

  it('unarchiving stays locked', async () => {
    const archived = demoPeople().find((p) => !p.active && p.manageable)!;
    const { user } = renderAt(`/a/parametres/utilisateurs/${archived.userId}`, { first: readOnly() });
    expect(await screen.findByText("Lecture seule : impossible d'ajouter ou de modifier.")).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Réactiver' })).toBeDisabled();
  });
});

describe('Paramètres généraux and Sociétés', () => {
  // 2026-11-30: one section at a time (the sidebar opens each); the same content, visited section by section
  it('the general page: people and devices counts, links, no e-mail invitation, the owner\'s AI connector switch', async () => {
    const { user } = renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: 'Sections des paramètres' });
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Nouvelle personne' })).toHaveAttribute('href', '/a/parametres/nouvel-utilisateur');
    expect(within(nav).getByRole('link', { name: 'Ventes' })).toHaveAttribute('href', '/a/ventes/parametres');
    expect(within(nav).getByRole('link', { name: 'Comptabilité' })).toHaveAttribute('href', '/a/comptabilite/parametres');
    expect(await within(screen.getByRole('main')).findByText('Atelier Démo')).toBeInTheDocument();
    await user.click(within(nav).getByRole('link', { name: 'Utilisateurs' }));
    expect(await screen.findByText('6 utilisateurs actifs')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gérer les utilisateurs' })).toHaveAttribute('href', '/a/parametres/utilisateurs');
    expect(screen.queryByRole('button', { name: 'Inviter' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /mail/i })).toBeNull();
    await user.click(within(nav).getByRole('link', { name: 'Appareils' }));
    expect(await screen.findByText('5 appareils actifs')).toBeInTheDocument();
    // The only e-mail field is the owner's own recovery e-mail (0156), not an invitation.
    await user.click(within(nav).getByRole('link', { name: 'Récupération du compte' }));
    expect(await screen.findAllByRole('textbox', { name: /mail/i })).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'E-mail de récupération' })).toBeInTheDocument();
    await user.click(within(nav).getByRole('link', { name: 'Assistants IA' }));
    const heading = await screen.findByRole('heading', { name: 'Assistants IA' });
    const section = heading.closest('section')!;
    // the owner's switch (connectors.test.tsx covers it): off by default, the two assistants to tick
    expect(await within(section).findByText('Désactivés. Aucun assistant ne peut se connecter à Mosaid.')).toBeInTheDocument();
    expect(within(section).getByRole('checkbox', { name: 'Claude' })).not.toBeChecked();
    expect(within(section).getByRole('checkbox', { name: 'ChatGPT' })).not.toBeChecked();
    expect(within(section).queryByText(/Connexion externe non ouverte/)).toBeNull();
  });

  it('recovery links invalid input to the correction and clears it on edit without saving', async () => {
    const { user, calls } = renderAt('/a/parametres/general?section=recuperation', { recoveryChannels: { sms: false, email: true } });
    const email = await screen.findByRole('textbox', { name: 'E-mail de récupération' });
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    expect(save).toBeDisabled();
    await user.type(email, 'incorrect');
    await user.click(save);
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription(/Vérifiez l’adresse e-mail/);
    expect(await screen.findByRole('alert')).toHaveTextContent(/nom de domaine/);
    await user.clear(email);
    await user.type(email, 'atelier@example.test');
    expect(email).toHaveAttribute('aria-invalid', 'false');
    expect(email).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save).toBeEnabled();
    expect(calls('recovery.set_email')).toHaveLength(0);
  });

  it('the verified badge describes the saved address only, never an unsaved replacement', async () => {
    const { user, calls } = renderAt('/a/parametres/general?section=recuperation', { recoveryEmail: 'atelier@example.test' });
    expect(await screen.findByText('E-mail vérifié')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    const email = screen.getByRole('textbox', { name: 'E-mail de récupération' });
    await user.clear(email);
    await user.type(email, 'autre@example.test');
    expect(screen.queryByText('E-mail vérifié')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
    await user.clear(email);
    await user.type(email, 'atelier@example.test');
    expect(screen.getByText('E-mail vérifié')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    expect(calls('recovery.set_email')).toHaveLength(0);
    expect(calls('recovery.set_channel')).toHaveLength(0);
  });

  it('a rejected replacement never marks the saved, verified address as invalid', async () => {
    const { user, calls } = renderAt('/a/parametres/general?section=recuperation', {
      recoveryEmail: 'owner@example.test',
      first: [failure(recoverySetEmail, 409, 'email_taken')],
    });
    const address = await screen.findByRole('textbox', { name: 'E-mail de récupération' });
    await user.clear(address);
    await user.type(address, 'taken@example.test');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cette adresse est déjà utilisée par une autre personne.');
    expect(address).toHaveAttribute('aria-invalid', 'true');
    expect(address).toHaveAccessibleDescription(/déjà utilisée/);
    await user.clear(address);
    expect(screen.queryByRole('alert')).toBeNull();
    await user.type(address, 'owner@example.test');
    expect(screen.getByText('E-mail vérifié')).toBeVisible();
    expect(address).toHaveAttribute('aria-invalid', 'false');
    expect(address).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    expect(calls('recovery.set_email').map((c) => c.input)).toEqual([{ email: 'taken@example.test' }]);
  });

  it('a double click keeps the confirmed channel selected through a delayed reread and writes only once', async () => {
    const { user, calls, transport } = renderAt('/a/parametres/general?section=recuperation', {
      recoveryEmail: 'owner@example.test', recoveryChannels: { sms: true, email: true },
    });
    const mail = await screen.findByRole('radio', { name: /^E-mail/ });
    const sms = screen.getByRole('radio', { name: /^SMS/ });
    expect(sms).toBeChecked();
    let resume!: () => void;
    const hold = new Promise<void>((resolve) => { resume = resolve; });
    const post = transport.post.bind(transport);
    const delayed = vi.spyOn(transport, 'post').mockImplementation(async (...args) => {
      const answer = await post(...args);
      if (args[0] === '/v1/op/recovery.get') await hold;
      return answer;
    });
    try {
      await user.dblClick(mail);
      await waitFor(() => expect(calls('recovery.get')).toHaveLength(2));
      expect(mail).toBeChecked();
      expect(sms).not.toBeChecked();
      await user.click(mail);
      expect(calls('recovery.set_channel').map((c) => c.input)).toEqual([{ channel: 'email' }]);
    } finally {
      resume();
      delayed.mockRestore();
    }
    await waitFor(() => expect(mail.closest('fieldset')).toHaveAttribute('aria-busy', 'false'));
    expect(mail).toBeChecked();
    await user.click(sms);
    await waitFor(() => expect(calls('recovery.set_channel').map((c) => c.input)).toEqual([{ channel: 'email' }, { channel: 'sms' }]));
    await waitFor(() => expect(sms).toBeChecked());
  });

  it('0157 recovery channel: SMS chosen, with "e-mail is safer"; e-mail locked until verified, then chosen (PIN)', async () => {
    const { calls } = renderAt('/a/parametres/general?section=recuperation');
    const sms = await screen.findByRole('radio', { name: /SMS au téléphone …5678/ });
    expect(sms).toBeChecked();
    expect(screen.getByText("L'e-mail est plus sûr que le SMS.")).toBeInTheDocument();
    const mail = screen.getByRole('radio', { name: /^E-mail/ });
    expect(mail).toBeDisabled();
    expect(calls('recovery.set_channel')).toHaveLength(0);
  });

  it('0157 recovery channel with a verified e-mail: picking e-mail calls recovery.set_channel', async () => {
    const { user, calls } = renderAt('/a/parametres/general?section=recuperation', { recoveryEmail: 'patron@example.test' });
    const mail = await screen.findByRole('radio', { name: /^E-mail/ });
    expect(mail).toBeEnabled();
    await user.click(mail);
    await waitFor(() => expect(calls('recovery.set_channel').map((c) => c.input)).toContainEqual({ channel: 'email' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: /^E-mail/ })).toBeChecked());
  });

  it('e-mail only server, no verified e-mail: SMS choice off, no "safer" line, "add and verify an e-mail"', async () => {
    const { calls } = renderAt('/a/parametres/general?section=recuperation', { recoveryChannels: { sms: false, email: true } });
    const sms = await screen.findByRole('radio', { name: /SMS \(pas disponible pour le moment\)/ });
    expect(sms).toBeDisabled();
    expect(screen.queryByRole('radio', { name: /SMS au téléphone/ })).toBeNull();
    expect(screen.queryByText("L'e-mail est plus sûr que le SMS.")).toBeNull();
    expect(screen.getByText(/Ajoutez et vérifiez un e-mail pour pouvoir récupérer votre compte/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /^E-mail/ })).toBeDisabled();
    expect(calls('POST /v1/web/recovery/channels')).toHaveLength(1);
    expect(calls('recovery.set_channel')).toHaveLength(0);
  });

  it('e-mail only server, verified e-mail but SMS once stored: the e-mail is shown as the route (0221), no set_channel needed', async () => {
    const { calls } = renderAt('/a/parametres/general?section=recuperation', { recoveryEmail: 'patron@example.test', recoveryChannels: { sms: false, email: true } });
    const mail = await screen.findByRole('radio', { name: /^E-mail/ });
    await waitFor(() => expect(mail).toBeChecked());
    expect(screen.getByRole('radio', { name: /SMS \(pas disponible/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /SMS \(pas disponible/ })).not.toBeChecked();
    expect(screen.queryByText(/Ajoutez et vérifiez un e-mail/)).toBeNull();
    expect(calls('recovery.set_channel')).toHaveLength(0);
  });

  it('0221: e-mail chosen but the new address not verified yet -> "no code can be sent" until it is', async () => {
    renderAt('/a/parametres/general?section=recuperation', {
      recoveryChannels: { sms: true, email: true },
      first: [fixture(recoveryGet, { phoneTail: '5678', email: 'neuf@example.test', emailVerified: false, channel: 'email' })],
    });
    expect(await screen.findByText(/aucun code de récupération ne peut être envoyé/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /SMS au téléphone …5678/ })).toBeEnabled();
  });

  it('a server with both providers: the SMS choice stays as before', async () => {
    renderAt('/a/parametres/general?section=recuperation', { recoveryChannels: { sms: true, email: true } });
    expect(await screen.findByRole('radio', { name: /SMS au téléphone …5678/ })).toBeEnabled();
    expect(screen.getByText("L'e-mail est plus sûr que le SMS.")).toBeInTheDocument();
    expect(screen.queryByText(/Ajoutez et vérifiez un e-mail/)).toBeNull();
  });

  it('company.edit only (no users.manage): the company box, no people section', async () => {
    const { calls } = renderAt('/a/parametres/general', { permissions: ['company.edit'] });
    await waitFor(() => expect(within(screen.getByRole('main')).getByText('Atelier Démo')).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'Nouvelle personne' })).toBeNull();
    expect(screen.queryByText('Utilisateurs')).toBeNull();
    expect(calls('people.list')).toHaveLength(0);
  });

  it('Sociétés: the one company; its form reads the legal details and says a change goes to the Checker', async () => {
    const { user } = renderAt('/a/parametres/societes');
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    expect(await screen.findByRole('textbox', { name: 'ICE' })).toHaveValue('001234567000089');
    expect(screen.getByRole('textbox', { name: 'Capital' })).toHaveValue('100000');
    expect(screen.getByRole('combobox', { name: 'Forme juridique' })).toHaveValue('SARL');
    expect(screen.getByText(/Toute modification des informations légales est soumise au Vérificateur/)).toBeInTheDocument();
  });
});

describe('0106 company legal details', () => {
  const base = toLegalDraft(demoLegal());

  it('the server\'s rules: digits once spaces are removed, an RC with its city, the capital an amount', () => {
    expect(legalProblem({ ...base, ice: '0012 3456 7000 089' }, 'ice')).toBeNull();
    expect(legalProblem({ ...base, ice: '12345' }, 'ice')).toEqual({ key: 'digits', min: 15, max: 15 });
    expect(legalProblem({ ...base, taxId: '12345' }, 'taxId')).toEqual({ key: 'digits', min: 6, max: 10 });
    expect(legalProblem({ ...base, professionalTax: '1234' }, 'professionalTax')).toEqual({ key: 'digits', min: 5, max: 12 });
    expect(legalProblem({ ...base, cnssNumber: '12345678901' }, 'cnssNumber')).toEqual({ key: 'digits', min: 7, max: 10 });
    expect(legalProblem({ ...base, bankAccount: '0117 8000 0012 3456 7890 123' }, 'bankAccount')).toEqual({ key: 'digits', min: 24, max: 24 });
    expect(legalProblem({ ...base, tradeRegisterCity: '' }, 'tradeRegisterCity')).toEqual({ key: 'cityRequired' });
    expect(legalProblem({ ...base, tradeRegister: '', tradeRegisterCity: '' }, 'tradeRegisterCity')).toBeNull();
    expect(legalProblem({ ...base, capital: '100 000,50' }, 'capital')).toBeNull();
    expect(legalProblem({ ...base, capital: 'cent mille' }, 'capital')).toEqual({ key: 'capital' });
    expect(legalProblem({ ...base, email: 'pas-un-mail' }, 'email')).toEqual({ key: 'email' });
    expect(legalProblem({ ...base, phone: '05 22 12 34 56' }, 'phone')).toBeNull();
    expect(legalProblem({ ...base, legalName: 'x'.repeat(201) }, 'legalName')).toEqual({ key: 'tooLong', max: 200 });
    expect(legalProblem({ ...base, ice: '' }, 'ice')).toBeNull();
    expect(legalProblems(base)).toEqual({});
    expect(problemText({ key: 'digits', min: 15, max: 15 })).toBe('Il faut exactement 15 chiffres (les espaces ne comptent pas).');
    expect(problemText({ key: 'digits', min: 6, max: 10 })).toBe('Il faut de 6 à 10 chiffres (les espaces ne comptent pas).');
  });

  it('only the changed keys are sent: spaces removed, empty = cleared, the capital in centimes, the RC with its city', () => {
    expect(legalInput(base, base)).toBeNull();
    expect(legalInput({ ...base, ice: '0012 3456 7000 090', cnssNumber: '' }, base)).toEqual({ ice: '001234567000090', cnssNumber: null });
    expect(legalInput({ ...base, capital: '250 000' }, base)).toEqual({ capitalCentimes: 25_000_000 });
    expect(legalInput({ ...base, tradeRegister: '99999' }, base)).toEqual({ tradeRegister: '99999', tradeRegisterCity: 'Casablanca' });
    expect(legalInput({ ...base, legalForm: 'SA' }, base)).toEqual({ legalForm: 'SA' });
    // a capital stored before 0106 in another format is shown as it is and not sent back untouched
    const old = toLegalDraft({ ...demoLegal(), capitalCentimes: null, capitalText: 'cent mille dirhams' });
    expect(old.capital).toBe('cent mille dirhams');
    expect(legalInput(old, old)).toBeNull();
    expect(legalFormOptions('SARL').map((o) => o.value)).toEqual([...LEGAL_FORMS]);
    expect(legalFormOptions('Ancienne forme').at(-1)).toEqual({ value: 'Ancienne forme', label: 'Ancienne forme' });
  });

  it('a wrong ICE is said in French under the field and nothing is sent; a good one asks the PIN, then goes to the Checker', async () => {
    const { user, calls, admin } = renderAt('/a/parametres/societes');
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const ice = await screen.findByRole('textbox', { name: 'ICE' });
    await user.clear(ice);
    await user.type(ice, '12345');
    expect(screen.getByText('Il faut exactement 15 chiffres (les espaces ne comptent pas).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('company.set_legal_details')).toHaveLength(0);
    await user.clear(ice);
    await user.type(ice, '0012 3456 7000 090');
    expect(screen.queryByText('Il faut exactement 15 chiffres (les espaces ne comptent pas).')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await typePin(user);
    expect(await screen.findByText('Enregistré. Les informations légales sont soumises au Vérificateur.')).toBeInTheDocument();
    expect(calls('company.set_legal_details').map((c) => c.input)).toEqual([{ ice: '001234567000090' }, { ice: '001234567000090' }]);
    expect(admin.state.legal.checkStatus).toBe('waiting');
    expect(await screen.findByText(/en attente de validation par le Vérificateur/)).toBeInTheDocument();
  });

  it('1614: the type, the turnover and the certificate date go to fiscal.set_company, only when they changed', async () => {
    const { user, calls } = renderAt('/a/parametres/societes', { admin: { fresh: true } });
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const save = () => screen.getByRole('button', { name: 'Enregistrer' });
    const turnover = () => screen.getByRole('textbox', { name: /Chiffre d’affaires HT du dernier exercice clos/ });
    await waitFor(() => expect(turnover()).toBeEnabled());
    expect(screen.getByText('Laissez vide si votre chiffre d’affaires HT est en dessous de 200 millions DH.')).toBeInTheDocument();
    const city = screen.getByRole('textbox', { name: 'Ville' });
    await user.clear(city);
    await user.type(city, 'Rabat');
    await user.click(save());
    await waitFor(() => expect(calls('company.set_legal_details')).toHaveLength(1));
    expect(calls('fiscal.set_company')).toHaveLength(0);

    await screen.findByText('Enregistré. Les informations légales sont soumises au Vérificateur.');
    await waitFor(() => expect(turnover()).toBeEnabled());
    await user.type(turnover(), 'beaucoup');
    await user.click(save());
    expect(calls('fiscal.set_company')).toHaveLength(0);
    await user.clear(turnover());
    await user.type(turnover(), '500 000 000');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type d’organisme' }), 'Assurance');
    const date = () => screen.getByRole('textbox', { name: /Date de votre attestation de régularité fiscale/ });
    await user.type(date(), '01/09/2026');
    await user.tab();
    await user.click(save());
    await waitFor(() => expect(calls('fiscal.set_company')).toHaveLength(1));
    expect(calls('fiscal.set_company')[0]!.input).toEqual({
      id: expect.any(String), kind: 'INSURER', publicProcurement: true, turnoverCentimes: 50_000_000_000, arfIssuedOn: '2026-09-01',
    });
    expect(calls('company.set_legal_details')).toHaveLength(1);

    // Replacing a stored date asks why, as on the supplier form.
    const reason = () => screen.queryByRole('combobox', { name: 'Motif du changement de date' });
    await waitFor(() => expect(date()).toHaveValue('01/09/2026'));
    expect(reason()).toBeNull();
    await user.clear(date());
    await user.type(date(), '01/11/2026');
    await user.tab();
    await user.click(save());
    expect(calls('fiscal.set_company')).toHaveLength(1);
    await user.selectOptions(reason()!, 'renewal');
    await user.click(save());
    await waitFor(() => expect(calls('fiscal.set_company')).toHaveLength(2));
    expect(calls('fiscal.set_company')[1]!.input).toMatchObject({ arfIssuedOn: '2026-11-01', arfChange: 'renewal', kind: 'INSURER', turnoverCentimes: 50_000_000_000 });

    // A public company outside public procurement, and a business outside VAT, are choices of the same list.
    await waitFor(() => expect(turnover()).toBeEnabled());
    const type = () => screen.getByRole('combobox', { name: 'Type d’organisme' });
    await user.selectOptions(type(), 'Entreprise publique (hors marchés publics)');
    await user.click(save());
    await waitFor(() => expect(calls('fiscal.set_company')).toHaveLength(3));
    expect(calls('fiscal.set_company')[2]!.input).toMatchObject({ kind: 'PUBLIC_ENTITY', publicProcurement: false });
    await waitFor(() => expect(type()).toHaveDisplayValue('Entreprise publique (hors marchés publics)'));
    await user.selectOptions(type(), 'Non concernée (auto-entrepreneur, activité hors TVA)');
    await user.click(save());
    await waitFor(() => expect(calls('fiscal.set_company')).toHaveLength(4));
    expect(calls('fiscal.set_company')[3]!.input).toMatchObject({ kind: 'OTHER' });
  });

  it('the server\'s refusal of a shape is said plainly', async () => {
    const refuse = { op: companySetLegalDetails, answer: () => ({ status: 400, body: { code: 'invalid_ice' } }) };
    const { user } = renderAt('/a/parametres/societes', { first: [refuse], admin: { fresh: true } });
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const city = await screen.findByRole('textbox', { name: 'Ville' });
    await user.clear(city);
    await user.type(city, 'Rabat');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText("L'ICE doit compter exactement 15 chiffres et ne pas être un chiffre répété.")).toBeInTheDocument();
  });

  it('Block B6: refuses repeated single-digit ICE (000000000000000) in the legal form', async () => {
    const { user, calls } = renderAt('/a/parametres/societes', { admin: { fresh: true } });
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const ice = await screen.findByRole('textbox', { name: 'ICE' });
    await user.clear(ice);
    await user.type(ice, '000000000000000');
    expect(screen.getByText("L'ICE ne peut pas être composé d'un seul chiffre répété.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('company.set_legal_details')).toHaveLength(0);
  });
});

describe('0106 people: rename and face', () => {
  it('Corriger le nom (gear): people.rename without a PIN (2026-12-04 PIN reduction)', async () => {
    const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`);
    await screen.findByRole('heading', { name: 'Karim Exemple' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Corriger le nom' }));
    const dialog = await screen.findByRole('dialog', { name: 'Corriger le nom de Karim Exemple' });
    const name = within(dialog).getByLabelText('Nom');
    await user.clear(name);
    await user.type(name, 'Karim Corrigé');
    expect(within(dialog).queryByText(/code PIN/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('heading', { name: 'Karim Corrigé' })).toBeInTheDocument();
    // one call, no PIN dialog
    expect(calls('people.rename')).toHaveLength(1);
    expect(calls('people.rename')[0]!.input).toEqual({ userId: PERSON.karim, displayName: 'Karim Corrigé' });
    expect(screen.queryByLabelText(/^Code PIN/)).toBeNull();
  });

  it('Changer le visage: the photo is uploaded with kind face, then people.set_face', async () => {
    const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.nadia}`, { admin: { fresh: true } });
    await screen.findByRole('heading', { name: 'Nadia Fictive' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Changer le visage' }));
    const dialog = await screen.findByRole('dialog', { name: 'Changer le visage de Nadia Fictive' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByText('Choisissez la photo du visage.')).toBeInTheDocument();
    await user.upload(within(dialog).getByLabelText('Photo du visage'), new File([new Uint8Array([1, 2, 3])], 'visage.png', { type: 'image/png' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('people.set_face')).toHaveLength(1));
    const upload = new URLSearchParams((calls('POST /v1/files')[0]!.input as { query: string }).query);
    expect(upload.get('kind')).toBe('face');
    expect(calls('people.set_face')[0]!.input).toEqual({ userId: PERSON.nadia, facePhotoPath: `file:${upload.get('id')}` });
  });

  it('the shop phone: rename only (no face)', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.shop}`);
    await screen.findByRole('heading', { name: 'Atelier principal' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Corriger le nom' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Changer le visage' })).toBeNull();
  });

  it('other_company is said plainly', async () => {
    const refuse = { op: peopleRename, answer: () => ({ status: 409, body: { code: 'other_company' } }) };
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { first: [refuse] });
    await screen.findByRole('heading', { name: 'Karim Exemple' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Corriger le nom' }));
    const dialog = await screen.findByRole('dialog', { name: 'Corriger le nom de Karim Exemple' });
    await user.type(within(dialog).getByLabelText('Nom'), ' B');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText(/fait aussi partie d'une autre société/)).toBeInTheDocument();
  });
});

describe('0106 codes d\'inscription', () => {
  it('the unused links; Annuler le lien: enrolments.cancel without a PIN (2026-12-04 PIN reduction)', async () => {
    const { user, calls } = renderAt('/a/parametres/inscriptions');
    expect(await screen.findByText('Téléphone de Hind')).toBeInTheDocument();
    expect(screen.getByText("Téléphone d'atelier 2")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    await user.click(screen.getByText('Téléphone de Hind'));
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler le lien' }));
    const confirm = await screen.findByRole('dialog', { name: "Annuler le lien d'inscription" });
    expect(within(confirm).queryByText(/code PIN/)).toBeNull();
    await user.click(within(confirm).getByRole('button', { name: 'Annuler le lien' }));
    expect(await screen.findByText('Lien annulé')).toBeInTheDocument();
    // one call, no PIN dialog
    expect(calls('enrolments.cancel')).toHaveLength(1);
    expect(calls('enrolments.cancel')[0]!.input).toEqual({ enrolmentId: ENROLMENT.hind });
    expect(screen.queryByLabelText(/^Code PIN/)).toBeNull();
  });

  it('a link the caller may not cancel: no button, a plain note', async () => {
    renderAt(`/a/parametres/inscriptions/${ENROLMENT.leila}`);
    expect(await screen.findByText(/Vous ne pouvez pas annuler ce lien/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Annuler le lien' })).toBeNull();
  });

  it('none left: the list says so', async () => {
    renderAt('/a/parametres/inscriptions', { first: [fixture(enrolmentsList, [])] });
    expect(await screen.findByText('Aucun code d’inscription actif')).toBeInTheDocument();
    expect(screen.queryByText('Aucun enregistrement trouvé')).toBeNull();
    expect(screen.queryByText('Téléphone de Hind')).toBeNull();
  });
});

describe('company onboarding metadata', () => {
  it('saves each changed field and removes its binding without saving legal details or requiring PIN', async () => {
    const { user, calls } = renderAt('/a/parametres/societes');
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const vat = await screen.findByRole('textbox', { name: 'Régime de TVA' });
    const save = screen.getByRole('button', { name: 'Enregistrer le logo et le régime de TVA' });
    expect(vat).toHaveValue('');
    expect(save).toBeDisabled();

    await user.type(vat, 'Libellé fictif');
    await user.click(save);
    await screen.findByText('Informations enregistrées.');
    expect(calls('company.set_onboarding').map((call) => call.input)).toEqual([{ vatLabel: 'Libellé fictif' }]);

    await user.upload(screen.getByLabelText('Logo de la société'), new File(['fake PNG'], 'logo.png', { type: 'image/png' }));
    await user.click(save);
    const logo = await screen.findByRole('img', { name: 'Logo de la société' });
    const logoFileId = logo.getAttribute('src')?.split('/').at(-1);
    expect(logoFileId).toBeTruthy();
    expect(calls('company.set_onboarding').at(-1)?.input).toEqual({ logoFileId });
    expect(vat).toHaveValue('Libellé fictif');

    await user.click(screen.getByRole('button', { name: 'Retirer le logo' }));
    await user.click(save);
    await screen.findByText('Informations enregistrées.');
    expect(screen.queryByRole('img', { name: 'Logo de la société' })).not.toBeInTheDocument();
    expect(calls('company.set_onboarding').at(-1)?.input).toEqual({ logoFileId: null });
    expect(calls('company.set_legal_details')).toHaveLength(0);
    expect(screen.queryByRole('dialog', { name: 'Confirmez avec votre code PIN' })).not.toBeInTheDocument();
  });
});

/** A phone: a 390 px wide screen for every width media query (jsdom has none: every query is false, a computer). */
function atPhoneWidth(px = 390) {
  const em = (v: string, unit: string) => (unit === 'em' || unit === 'rem' ? Number(v) * 16 : Number(v));
  const test = (query: string) => {
    const parts = [...query.matchAll(/\(\s*(?:(min|max)-)?width\s*(?::|(<=|>=|<|>))\s*([\d.]+)(em|rem|px)\s*\)/g)];
    if (parts.length === 0) return false;
    return parts.every(([, bound, op, v, unit]) => {
      const limit = em(v!, unit!);
      if (bound === 'min') return px >= limit;
      if (bound === 'max') return px <= limit;
      return op === '<' ? px < limit : op === '<=' ? px <= limit : op === '>' ? px > limit : px >= limit;
    });
  };
  window.matchMedia = ((query: string) => ({
    matches: test(query),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: px });
}
const desktopMatchMedia = window.matchMedia;
const desktopWidth = window.innerWidth;
afterEach(() => {
  window.matchMedia = desktopMatchMedia;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: desktopWidth });
});

describe('company industry in Paramètres (1370)', () => {
  it('edits the industry on the general tab: several tiles, one main, free text on Autre', async () => {
    const { user, calls } = renderAt('/a/parametres/societes');
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const group = await screen.findByRole('group', { name: 'Activités' });
    await user.click(within(group).getByRole('button', { name: 'Menuiserie' }));
    await waitFor(() => expect(calls('company.set_industry').map((call) => call.input)).toEqual([{ industries: ['menuiserie'], primary: 'menuiserie' }]));
    await waitFor(() => expect(within(group).getByRole('button', { name: 'Menuiserie' })).toHaveAttribute('aria-pressed', 'true'));
    await user.click(within(group).getByRole('button', { name: 'Peinture' }));
    await waitFor(() => expect(calls('company.set_industry').at(-1)?.input).toEqual({ industries: ['menuiserie', 'peinture'], primary: 'menuiserie' }));
    await user.click(await screen.findByRole('button', { name: 'Peinture', pressed: false }));
    await waitFor(() => expect(calls('company.set_industry').at(-1)?.input).toEqual({ industries: ['menuiserie', 'peinture'], primary: 'peinture' }));
    await user.click(within(group).getByRole('button', { name: 'Autre' }));
    const detail = await screen.findByRole('textbox', { name: /Précisez votre activité/ });
    await user.type(detail, 'Marbrerie');
    await user.click(screen.getByRole('button', { name: 'Enregistrer la précision' }));
    await waitFor(() => expect(calls('company.set_industry').at(-1)?.input).toEqual({
      industries: ['menuiserie', 'peinture', 'autre'], primary: 'peinture', detail: 'Marbrerie',
    }));
    await user.click(within(group).getByRole('button', { name: 'Menuiserie' }));
    await waitFor(() => expect(calls('company.set_industry').at(-1)?.input).toMatchObject({ industries: ['peinture', 'autre'], primary: 'peinture' }));
  });

  it('on a 390 px phone: two tiles can be selected one after the other, both shown selected and both saved', async () => {
    atPhoneWidth(390);
    expect(window.matchMedia('(width < 48em)').matches).toBe(true);
    const { user, calls } = renderAt('/a/parametres/societes');
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const group = await screen.findByRole('group', { name: 'Activités' });
    const tile = (name: string) => within(group).getByRole('button', { name });
    await user.click(tile('Menuiserie'));
    await waitFor(() => expect(tile('Menuiserie')).toHaveAttribute('aria-pressed', 'true'));
    await user.click(tile('Peinture'));
    await waitFor(() => expect(tile('Peinture')).toHaveAttribute('aria-pressed', 'true'));
    // both are still shown selected, the other tiles are not, and each tap was saved on top of the previous one
    expect(tile('Menuiserie')).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['Menuiserie', 'Peinture']);
    expect(calls('company.set_industry').map((call) => call.input)).toEqual([
      { industries: ['menuiserie'], primary: 'menuiserie' },
      { industries: ['menuiserie', 'peinture'], primary: 'menuiserie' },
    ]);
    // the answer read back from the server also shows both (nothing only lives in the screen)
    await waitFor(() => expect(calls('company.industry_get').length).toBeGreaterThan(1));
    expect(tile('Menuiserie')).toHaveAttribute('aria-pressed', 'true');
    expect(tile('Peinture')).toHaveAttribute('aria-pressed', 'true');
  });

  it('refuses invisible characters in the free text: the save button stays off', async () => {
    const { user, calls } = renderAt('/a/parametres/societes');
    await user.click(await screen.findByRole('cell', { name: 'Atelier Démo' }));
    const group = await screen.findByRole('group', { name: 'Activités' });
    await user.click(within(group).getByRole('button', { name: 'Autre' }));
    const detail = await screen.findByRole('textbox', { name: /Précisez votre activité/ });
    const saveDetail = screen.getByRole('button', { name: 'Enregistrer la précision' });
    await user.click(detail);
    await user.paste('Marb\u200Brerie');
    expect(detail).toHaveAttribute('aria-invalid', 'true');
    expect(saveDetail).toBeDisabled();
    await user.clear(detail);
    await user.paste('Marb\u202Ererie');
    expect(saveDetail).toBeDisabled();
    await user.clear(detail);
    await user.paste('Marbrerie');
    expect(detail).not.toHaveAttribute('aria-invalid');
    expect(saveDetail).toBeEnabled();
    expect(calls('company.set_industry').every((call) => !JSON.stringify(call.input).includes('\u200B'))).toBe(true);
  });

  it('section=ia in FR: the owner sees the switch with Claude and ChatGPT, off, no placeholder copy', async () => {
    const initial = currentLanguage();
    try {
      await setLanguage('fr');
      renderAt('/a/parametres/general?section=ia');
      const heading = await screen.findByRole('heading', { name: 'Assistants IA' });
      const section = heading.closest('section')!;
      expect(await within(section).findByText('Connecteurs IA autorisés')).toBeInTheDocument();
      expect(within(section).getByRole('checkbox', { name: 'Claude' })).toBeInTheDocument();
      expect(within(section).getByRole('checkbox', { name: 'ChatGPT' })).toBeInTheDocument();
      expect(within(section).getByRole('button', { name: 'Activer les connecteurs' })).toBeDisabled();
      expect(within(section).queryByText(/Connexion externe non ouverte/)).toBeNull();
      expect(within(section).queryByText(/Bientôt disponible/i)).toBeNull();
    } finally {
      await setLanguage(initial);
    }
  });

  it('section=ia in AR: the owner sees the switch with Claude and ChatGPT, off, no placeholder copy', async () => {
    const initial = currentLanguage();
    try {
      await setLanguage('ar');
      renderAt('/a/parametres/general?section=ia');
      const heading = await screen.findByRole('heading', { name: 'مساعدو الذكاء الاصطناعي' });
      const section = heading.closest('section')!;
      expect(await within(section).findByText('موصّلات الذكاء الاصطناعي المسموح بها')).toBeInTheDocument();
      expect(within(section).getByRole('checkbox', { name: 'Claude' })).toBeInTheDocument();
      expect(within(section).getByRole('checkbox', { name: 'ChatGPT' })).toBeInTheDocument();
      expect(within(section).getByRole('button', { name: 'تفعيل الموصّلات' })).toBeDisabled();
      expect(within(section).queryByText(/الربط الخارجي غير متاح في هذا الإصدار/)).toBeNull();
      expect(within(section).queryByText(/قريباً/)).toBeNull();
    } finally {
      await setLanguage(initial);
    }
  });
});
