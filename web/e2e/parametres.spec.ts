// W12 Paramètres in the built app, every op answered by the invented admin server (made-up people, drawn faces):
// the general page (no e-mail invitation), people (role change with the PIN asked again, a new device by a one-time
// link + QR shown on screen), roles (ticks pull in what they require, a shop phone role takes draft codes only),
// devices (kind, revoke with the PIN) and a new person.
import { expect, test, type Page } from './settled';
import { activityTypesList, companySetConstructionPack, CONSTRUCTION_PACK_CODES, devicesList, meCompany, mePermissions, recoveryGet } from '@erp/contract';
import { failure, fixture } from '../src/api/transport';
import { DEMO_ACTIVITY_TYPES } from '../src/apps/chatter-fixtures';
import { companyServer, demoFixtures } from '../src/apps/fixtures';
import { adminServer, DEVICE, ENROLMENT, GOOD_PIN, PERSON, ROLE, type AdminOptions } from '../src/apps/parametres/fixtures';
import { drawnAvatarSvg } from '../src/apps/employes/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const OWNER = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage', 'partners.view'];

async function open(page: Page, path: string, admin: AdminOptions = {}): Promise<SeenRequest[]> {
  const s = adminServer(admin);
  // the demo company's me.company / devices.list give way to the admin server's (the owner flag, the devices)
  const demo = demoFixtures().filter((f) => f.op !== mePermissions && f.op !== devicesList && f.op !== meCompany);
  const seen = await mockApi(page, { ops: [fixture(mePermissions, OWNER), ...companyServer({ isOwner: admin.owner ?? true }), ...demo, ...s.entries, fixture(activityTypesList, DEMO_ACTIVITY_TYPES)], routes: { ...signedIn, ...s.routes } });
  // faces: drawn avatars only (registered after mockApi: this route answers first)
  await page.route('**/v1/files/*', (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: drawnAvatarSvg('Démo', 2) }));
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const bodies = (seen: SeenRequest[], path: string) => seen.filter((r) => r.path === path).map((r) => r.body);

async function typePin(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await dialog.getByLabel('Code PIN (6 chiffres)').fill(GOOD_PIN);
  await dialog.getByRole('button', { name: 'Valider' }).click();
}

test.describe('P-01 Paramètres généraux', () => {
  test('people and devices, the links to the existing settings, no invitation by e-mail', async ({ page }) => {
    await open(page, '/apps');
    await page.getByRole('link', { name: 'Paramètres', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/parametres\/general$/);
    // one section at a time (2026-11-30): the sidebar (computer) or the list (phone) opens each
    const sections = page.getByRole('navigation', { name: 'Sections des paramètres' });
    await sections.getByRole('link', { name: 'Utilisateurs', exact: true }).click();
    await expect(page).toHaveURL(/\?section=utilisateurs$/);
    await expect(page.getByText('6 utilisateurs actifs')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Inviter' })).toHaveCount(0);
    await page.goto('/a/parametres/general?section=ia');
    const connectors = page.locator('[data-section="connectors"]');
    await expect(connectors.getByRole('heading', { name: 'Assistants IA' })).toBeVisible();
    // the owner's switch: off, the two assistants to tick, "Activer" waits for a tick and "J'ai lu"
    await expect(connectors.getByText('Connecteurs IA autorisés', { exact: true })).toBeVisible();
    await expect(connectors.getByRole('checkbox', { name: 'Claude' })).not.toBeChecked();
    await expect(connectors.getByRole('checkbox', { name: 'ChatGPT' })).not.toBeChecked();
    await expect(connectors.getByRole('button', { name: 'Activer les connecteurs' })).toBeDisabled();
    // off: nothing to connect yet (the "Connecter à …" guides and the address come once it is on)
    await expect(connectors.getByRole('link', { name: /Connecter à (Claude|ChatGPT)/ })).toHaveCount(0);
    await expect(connectors.getByText('https://mcp.mosaid.ma/mcp')).toHaveCount(0);
    await page.goto('/a/parametres/general');
    await expect(sections.getByRole('link', { name: 'Société', exact: true })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('parametres-general.png');
  });
});

test.describe('Owner recovery', () => {
  test('a pending address opens the code field with focus and preserves the channel', async ({ page }, info) => {
    const phone = info.project.name === 'phone';
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: phone ? 'dark' : 'light' });
    const s = adminServer({ owner: true });
    const seen = await mockApi(page, {
      ops: [
        fixture(mePermissions, OWNER),
        fixture(recoveryGet, { phoneTail: '5678', email: 'atelier@example.test', emailVerified: false, channel: 'email' }),
        ...companyServer({ isOwner: true }),
        ...s.entries,
      ],
      routes: {
        ...signedIn, ...s.routes,
        'POST /v1/web/recovery/channels': { status: 200, body: { sms: false, email: true } },
        'POST /v1/web/recovery/email/start': { status: 200, body: { ok: true } },
      },
    });
    await page.goto('/a/parametres/general?section=recuperation&lang=' + (phone ? 'ar' : 'fr'));
    const root = page.locator('[data-section="recovery"]');
    await expect(page.locator('html')).toHaveAttribute('dir', phone ? 'rtl' : 'ltr');
    await expect(root.getByRole('radio', { name: /^\u200F?SMS/ })).toBeDisabled();
    await expect(root.getByRole('radio').last()).toBeDisabled();
    await expect(root.getByRole('button')).toHaveCount(1);
    await root.getByRole('button', { name: phone ? 'إرسال رمز التحقق' : 'Envoyer un code de vérification' }).click();
    const code = root.getByLabel(phone ? 'الرمز المستلم عبر البريد الإلكتروني' : 'Code reçu par e-mail');
    await expect(code).toBeFocused();
    await expect(code).toBeInViewport();
    await expect(code).toHaveAttribute('dir', 'ltr');
    await expect(code).toHaveAccessibleDescription(phone ? 'أدخل الرمز المكوّن من 6 أرقام المرسل إلى بريدك الإلكتروني.' : 'Saisissez les 6 chiffres reçus dans votre boîte e-mail.');
    await code.fill('12');
    await expect(root.getByRole('button', { name: phone ? 'تحقق' : 'Vérifier' })).toBeDisabled();
    if (phone) await page.setViewportSize({ width: 844, height: 390 });
    for (const control of await root.locator('input, button').all()) {
      await expect.poll(() => control.evaluate((el) => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height))).toBeGreaterThanOrEqual(phone ? 48 : 36);
    }
    expect(bodies(seen, '/v1/web/recovery/email/start')).toHaveLength(1);
    expect(bodies(seen, '/v1/web/recovery/email/finish')).toHaveLength(0);
    expect(bodies(seen, '/v1/op/recovery.set_channel')).toHaveLength(0);
    expect(bodies(seen, '/v1/op/recovery.set_email')).toHaveLength(0);
  });

  test('a non-owner opening the section directly sees no recovery controls or requests', async ({ page }) => {
    const seen = await open(page, '/a/parametres/general?section=recuperation', { owner: false });
    await expect(page.getByRole('heading', { name: 'Paramètres', exact: true }).first()).toBeVisible();
    await settle(page);
    await expect(page.locator('[data-section="recovery"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Récupération du compte' })).toHaveCount(0);
    expect(bodies(seen, '/v1/op/recovery.get')).toHaveLength(0);
    expect(bodies(seen, '/v1/web/recovery/channels')).toHaveLength(0);
  });
});

test.describe('0175 Pack construction', () => {
  test('owner unticks it (PIN): Chantiers, Pointage and Marchés leave the home grid; ticked again they are back', async ({ page }) => {
    const s = adminServer({});
    const codes = [...OWNER, ...CONSTRUCTION_PACK_CODES];
    // one company server only (demoFixtures has its own me.company / switch answers)
    const demo = demoFixtures().filter((f) => f.op !== mePermissions && f.op !== devicesList && f.op !== meCompany && f.op !== companySetConstructionPack);
    const seen = await mockApi(page, {
      ops: [failure(companySetConstructionPack, 401, 'pin_required'), ...companyServer({ isOwner: true, permissions: codes }), ...demo, ...s.entries.filter((e) => e.op !== mePermissions)],
      routes: { ...signedIn, ...s.routes },
    });
    await page.goto('/apps');
    const grid = page.getByRole('main');
    for (const name of ['Chantiers', 'Pointage', 'Marchés publics']) await expect(grid.getByRole('link', { name, exact: true })).toBeVisible();
    await page.goto('/a/parametres/general?section=metiers');
    const box = page.getByRole('checkbox', { name: 'Pack construction' });
    await expect(box).toBeChecked();
    await box.click();
    await typePin(page);
    await expect(box).not.toBeChecked();
    await expect(box).toBeFocused();
    expect(bodies(seen, '/v1/op/company.set_construction_pack')).toEqual([{ on: false }, { on: false }]);
    await page.goto('/apps');
    await expect(grid.getByRole('link', { name: 'Paramètres', exact: true })).toBeVisible();
    for (const name of ['Chantiers', 'Pointage', 'Marchés publics']) await expect(grid.getByRole('link', { name, exact: true })).toHaveCount(0);
    await page.goto('/a/parametres/general?section=metiers');
    await page.getByRole('checkbox', { name: 'Pack construction' }).click();
    await expect(page.getByRole('checkbox', { name: 'Pack construction' })).toBeChecked();
    await page.goto('/apps');
    await expect(grid.getByRole('link', { name: 'Chantiers', exact: true })).toBeVisible();
  });
});

test.describe('P-11 / P-12 Utilisateurs', () => {
  test('the list, then a person: change the role with the PIN asked again', async ({ page }) => {
    const seen = await open(page, '/a/parametres/utilisateurs');
    await expect(page.getByRole('row', { name: /Youssef Bloqué/ })).toContainText('Bloqué');
    await settle(page);
    await expect(page).toHaveScreenshot('parametres-users-list.png');
    await page.getByText('Karim Exemple').click();
    await page.getByRole('combobox', { name: 'Rôle' }).selectOption(ROLE.magasin);
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await typePin(page);
    await expect.poll(() => bodies(seen, '/v1/op/people.set_role').length).toBe(2);
    expect(bodies(seen, '/v1/op/people.set_role')[1]).toEqual({ userId: PERSON.karim, roleId: ROLE.magasin });
  });

  test('Ajouter son téléphone: PIN, then a one-time link and its QR on the screen (never sent)', async ({ page }) => {
    const seen = await open(page, `/a/parametres/utilisateurs/${PERSON.karim}`);
    await page.getByRole('button', { name: 'Ajouter son téléphone' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Créer le lien' }).click();
    await page.getByRole('dialog').getByLabel('Code PIN (6 chiffres)').fill(GOOD_PIN);
    await page.getByRole('dialog').getByRole('button', { name: 'Valider' }).click();
    const done = page.getByRole('dialog', { name: 'Lien pour Karim Exemple' });
    await expect(done.getByRole('img', { name: "QR du lien d'inscription" })).toBeVisible();
    await expect(done.getByRole('textbox', { name: "Lien d'inscription" })).toHaveValue(/\/enrol#c=Enrol\d{6}x+$/);
    expect(bodies(seen, '/v1/auth/enrolments')).toHaveLength(2);
    // nothing else left the page: no mail, no SMS route exists in the app
    expect(seen.some((r) => /mail|sms|invite/i.test(r.path))).toBe(false);
    await settle(page);
    // the link (and so its QR) holds the preview port: both masked, the dialog's words are compared
    await expect(page).toHaveScreenshot('parametres-enrol-qr.png', { mask: [done.getByRole('textbox', { name: "Lien d'inscription" }), done.getByRole('img', { name: "QR du lien d'inscription" })] });
  });

  test('a locked person: Débloquer on his phone', async ({ page }) => {
    const seen = await open(page, `/a/parametres/utilisateurs/${PERSON.locked}`, { fresh: true });
    await page.getByRole('button', { name: 'Débloquer' }).click();
    await page.getByRole('dialog', { name: 'Débloquer Youssef Bloqué' }).getByRole('button', { name: 'Débloquer' }).click();
    await expect.poll(() => bodies(seen, '/v1/op/people.unlock')).toEqual([{ userId: PERSON.locked, deviceId: DEVICE.lockedPhone }]);
  });
});

test.describe('Cheque permissions on a 375 px phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });
  const labels = {
    fr: { tab: "Droits d'accès", prepare: 'Préparer les chèques et les effets', issue: 'Émettre les chèques et les effets', record: 'Enregistrer un paiement fournisseur', dir: 'ltr' },
    ar: { tab: 'صلاحيات الولوج', prepare: 'إعداد الشيكات والكمبيالات', issue: 'إصدار الشيكات والكمبيالات', record: 'تسجيل أداء مورّد', dir: 'rtl' },
  } as const;
  for (const lang of ['fr', 'ar'] as const) {
    test(lang, async ({ page }) => {
      const text = labels[lang];
      await open(page, '/a/parametres/roles/' + ROLE.magasin + '?lang=' + lang, { fresh: true });
      await page.getByRole('tab', { name: text.tab }).click();
      await expect(page.locator('html')).toHaveAttribute('dir', text.dir);
      const prepare = page.getByRole('checkbox', { name: text.prepare });
      const issue = page.getByRole('checkbox', { name: text.issue });
      const record = page.getByRole('checkbox', { name: text.record });
      await prepare.check();
      await expect(record).not.toBeChecked();
      await issue.check();
      await expect(record).toBeChecked();
      for (const box of [prepare, issue]) {
        const bounds = await box.evaluate((el) => {
          const label = (el as HTMLInputElement).labels?.[0];
          if (!label) throw new Error('Missing permission label');
          const { left, right } = label.getBoundingClientRect();
          return { left, right };
        });
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(375);
      }
    });
  }
});

test.describe('Rôles', () => {
  test('ticks: a code brings what it requires; the shop role takes draft codes only', async ({ page }) => {
    const seen = await open(page, `/a/parametres/roles/${ROLE.magasin}`, { fresh: true });
    await page.getByRole('tab', { name: "Droits d'accès" }).click();
    await page.getByRole('checkbox', { name: /Modifier les salaires/ }).check();
    await expect(page.getByRole('checkbox', { name: /^Voir les employés/ })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: /^Voir la comptabilité/ })).not.toBeChecked();
    await settle(page);
    await expect(page).toHaveScreenshot('parametres-role-ticks.png');
    await page.getByRole('button', { name: 'Enregistrer les droits' }).click();
    await expect(page.getByText('Droits enregistrés')).toBeVisible();
    expect(bodies(seen, '/v1/op/roles.set_permissions')).toEqual([{ roleId: ROLE.magasin, codes: ['employees.view', 'stock.post', 'stock.view_movements', 'wages.edit', 'wages.view'] }]);
    await page.goto(`/a/parametres/roles/${ROLE.atelier}`);
    await page.getByRole('tab', { name: "Droits d'accès" }).click();
    await expect(page.getByRole('checkbox', { name: /Voir les ventes/ })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: /Préparer une fabrication/ })).toBeEnabled();
  });

  test('not the owner: the roles he may give, read only', async ({ page }) => {
    await open(page, '/a/parametres/roles', { owner: false });
    await expect(page.getByText('Seul le propriétaire modifie les rôles.', { exact: false })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
  });
});

test.describe('Appareils', () => {
  test('the list by kind; revoke one with the PIN', async ({ page }) => {
    const seen = await open(page, '/a/parametres/appareils');
    await expect(page.getByRole('row', { name: /PC bureau/ })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('parametres-devices.png');
    await page.getByText('Téléphone de Nadia').click();
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Révoquer' }).click();
    await page.getByRole('dialog', { name: "Révoquer l'appareil" }).getByRole('button', { name: 'Révoquer' }).click();
    await typePin(page);
    await expect.poll(() => bodies(seen, '/v1/op/devices.revoke').length).toBe(2);
  });
});

test.describe('Nouvelle personne', () => {
  test('phone, role and face; then the upload and people.create', async ({ page }) => {
    const seen = await open(page, '/a/parametres/nouvel-utilisateur', { fresh: true });
    await page.getByLabel('Nom', { exact: true }).fill('Rachid Nouveau');
    await page.getByRole('textbox', { name: 'Téléphone' }).fill('06 12 34 56 78');
    await page.getByRole('combobox', { name: 'Rôle' }).selectOption(ROLE.chef);
    await page.getByLabel('Photo du visage').setInputFiles({ name: 'visage.svg', mimeType: 'image/png', buffer: Buffer.from(drawnAvatarSvg('Rachid Nouveau', 3)) });
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    // the next step is asked first; "Plus tard" opens the person's form
    await page.getByRole('button', { name: 'Plus tard' }).click();
    await expect(page).toHaveURL(/\/a\/parametres\/utilisateurs\/[0-9a-f-]{36}$/);
    const create = bodies(seen, '/v1/op/people.create')[0] as { phone: string; facePhotoPath: string };
    expect(create.phone).toBe('+212612345678');
    expect(create.facePhotoPath).toMatch(/^file:[0-9a-f-]{36}$/);
  });
});

test.describe('0106 Sociétés: legal details', () => {
  test('a wrong ICE is said in French; a good one asks the PIN and goes to the Checker', async ({ page }) => {
    const seen = await open(page, '/a/parametres/societes');
    await page.getByRole('main').getByText('Atelier Démo', { exact: true }).click();
    await expect(page.getByText(/Toute modification des informations légales est soumise au Vérificateur/)).toBeVisible();
    const ice = page.getByRole('textbox', { name: 'ICE', exact: true });
    await expect(ice).toHaveValue('001234567000089');
    await ice.fill('12345');
    await expect(page.getByText('Il faut exactement 15 chiffres (les espaces ne comptent pas).')).toBeVisible();
    await ice.fill('0012 3456 7000 090');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await typePin(page);
    await expect(page.getByText('Enregistré. Les informations légales sont soumises au Vérificateur.')).toBeVisible();
    expect(bodies(seen, '/v1/op/company.set_legal_details')).toEqual([{ ice: '001234567000090' }, { ice: '001234567000090' }]);
  });
});

test.describe('0106 people: rename and face', () => {
  test('Corriger le nom, then Changer le visage (upload kind face)', async ({ page }) => {
    const seen = await open(page, `/a/parametres/utilisateurs/${PERSON.karim}`, { fresh: true });
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Corriger le nom' }).click();
    const rename = page.getByRole('dialog', { name: 'Corriger le nom de Karim Exemple' });
    await rename.getByLabel('Nom').fill('Karim Corrigé');
    await rename.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('heading', { level: 1 }).getByRole('textbox', { name: 'Nom' })).toHaveValue('Karim Corrigé');
    expect(bodies(seen, '/v1/op/people.rename')).toEqual([{ userId: PERSON.karim, displayName: 'Karim Corrigé' }]);
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Changer le visage' }).click();
    const face = page.getByRole('dialog', { name: 'Changer le visage de Karim Corrigé' });
    await face.getByLabel('Photo du visage').setInputFiles({ name: 'visage.png', mimeType: 'image/png', buffer: Buffer.from(drawnAvatarSvg('Karim Corrigé', 2)) });
    await face.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => bodies(seen, '/v1/op/people.set_face').length).toBe(1);
    const upload = seen.find((r) => r.path === '/v1/files')!.body as { query: string };
    expect(new URLSearchParams(upload.query).get('kind')).toBe('face');
    expect(bodies(seen, '/v1/op/people.set_face')[0]).toEqual({ userId: PERSON.karim, facePhotoPath: `file:${new URLSearchParams(upload.query).get('id')}` });
  });
});

test.describe("0106 Codes d'inscription", () => {
  test('the unused links; Annuler le lien without a PIN (2026-12-04 PIN reduction)', async ({ page }) => {
    const seen = await open(page, '/a/parametres/inscriptions');
    await expect(page.getByRole('row', { name: /Téléphone de Hind/ })).toBeVisible();
    await page.getByText('Téléphone de Hind').click();
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Annuler le lien' }).click();
    await page.getByRole('dialog', { name: "Annuler le lien d'inscription" }).getByRole('button', { name: 'Annuler le lien' }).click();
    await expect.poll(() => bodies(seen, '/v1/op/enrolments.cancel').length).toBe(1);
    await expect(page.getByLabel(/^Code PIN/)).toHaveCount(0);
    expect(bodies(seen, '/v1/op/enrolments.cancel')[0]).toEqual({ enrolmentId: ENROLMENT.hind });
  });
});
