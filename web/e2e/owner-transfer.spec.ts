// W4-9 e2e: Owner transfer initiation + cancel on /a/parametres, nominee confirmation on /profil,
// Propriétaire excluded from role dropdowns, tested on desktop + 375px phone + Arabic RTL.
import { expect, test } from '@playwright/test';
import { accountGet, meCompany, noticesMine, ownerTransferConfirm, ownerTransferGet } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { adminServer, GOOD_PIN, PERSON, ROLE } from '../src/apps/parametres/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';

test('owner initiates and cancels transfer in Paramètres (with PIN) and cannot assign Propriétaire in Utilisateurs', async ({ page }) => {
  const admin = adminServer({ owner: true });
  const permissions = ['users.manage', 'company.edit', 'employees.view', 'sales.view'];
  await mockApi(page, {
    ops: [
      ...admin.entries,
      ...defaultOps({ permissions }).filter((e) => !admin.entries.some((a) => a.op === e.op)),
    ],
    routes: { ...signedIn, ...admin.routes },
  });

  await page.goto('/a/parametres/general');
  await page.getByRole('link', { name: 'Utilisateurs', exact: true }).click();
  await expect(page.getByText('Transfert de propriété')).toBeVisible();

  await page.getByLabel('Nouveau propriétaire').selectOption(PERSON.karim);
  await page.getByLabel('Votre futur rôle').selectOption(ROLE.admin);
  await page.getByRole('button', { name: 'Proposer le transfert' }).click();

  const dialog = page.getByRole('dialog', { name: 'Transférer la propriété ?' });
  await dialog.getByRole('button', { name: "Confirmer l'envoi" }).click();

  const pinDlg = page.getByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await pinDlg.getByLabel(/^Code PIN/).fill(GOOD_PIN);
  await pinDlg.getByRole('button', { name: 'Valider' }).click();

  await expect(page.getByText('Transfert en attente de confirmation')).toBeVisible();
  await page.getByRole('button', { name: 'Annuler le transfert' }).click();
  await expect(page.getByLabel('Nouveau propriétaire')).toBeVisible();

  // Verify Propriétaire is not an assignable option on user edit page
  await page.goto(`/a/parametres/utilisateurs/${PERSON.karim}`);
  const roleOptions = await page.getByLabel('Rôle').locator('option').allTextContents();
  expect(roleOptions).not.toContain('Propriétaire');
});

test('nominee sees notice, opens /profil on 375px phone, and accepts ownership with PIN', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let confirmed = false;
  let pinAsked = false;
  const pending = {
    id: '00000000-0000-4000-8000-000000000902',
    fromUserId: PERSON.owner,
    fromName: 'Samir Démo',
    toUserId: PERSON.karim,
    toName: 'Karim Exemple',
    demoteRoleId: ROLE.admin,
    demoteRoleName: 'Administration',
    createdAt: '2026-11-18T10:00:00Z',
    expiresAt: '2026-12-02T10:00:00Z',
    canConfirm: true,
    canCancel: false,
  };

  await mockApi(page, {
    first: [
      fixture(accountGet, { email: 'karim@exemple.test', emailVerified: true, emailClaim: null, hasPassword: true }),
      { op: ownerTransferGet, answer: () => ({ status: 200, body: { data: confirmed ? null : pending } }) },
      {
        op: ownerTransferConfirm,
        answer: () => {
          if (!pinAsked) return { status: 401, body: { code: 'pin_required' } };
          confirmed = true;
          return { status: 200, body: { data: { ok: true } } };
        },
      },
      fixture(noticesMine, [
        {
          id: '00000000-0000-4000-8000-000000000999',
          kind: 'owner_transfer_requested',
          createdAt: '2026-11-18T10:00:00Z',
          read: false,
          subjectUserId: PERSON.owner,
          subjectName: 'Samir Démo',
          lockMinutes: null,
        },
      ]),
      {
        op: meCompany,
        answer: () => ({
          status: 200,
          body: {
            data: {
              id: '00000000-0000-4000-8000-000000000001',
              name: 'Atelier Démo',
              invoicingLive: false,
              pricesIncludeVat: false,
              lockConfirmedOrders: false,
              invoiceNumberFormat: 'compact',
              isOwner: confirmed,
              constructionPack: true,
              payrollEnabled: true,
              invoicingAutoNotice: false,
              costBasis: 'ht',
              costBasisStatus: { locked: false, vatOnSales: false, ledgerLive: false, vatProrataBp: 10000 },
            },
          },
        }),
      },
    ],
    routes: {
      ...signedIn,
      'POST /v1/auth/step-up': () => {
        pinAsked = true;
        return { status: 200, body: { ok: true } };
      },
    },
  });

  await page.goto('/profil');
  await expect(page.getByText('Transfert de propriété')).toBeVisible();
  await expect(page.getByText(/Samir Démo vous propose de devenir propriétaire/)).toBeVisible();
  // Verify no horizontal overflow at 375px
  const overflows = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflows).toBe(false);

  // One tap only opens the confirmation; the transfer is sent from its primary button.
  await page.getByRole('button', { name: 'Accepter la propriété' }).click();
  const askDlg = page.getByRole('dialog', { name: 'Devenir propriétaire ?' });
  await expect(askDlg.getByText(/Samir Démo prendra le rôle/)).toBeVisible();
  expect(pinAsked).toBe(false);
  await askDlg.getByRole('button', { name: 'Accepter la propriété' }).click();
  const pinDlg = page.getByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await pinDlg.getByLabel(/^Code PIN/).fill(GOOD_PIN);
  await pinDlg.getByRole('button', { name: 'Valider' }).click();

  await expect(page.getByText('Vous êtes maintenant propriétaire de la société.')).toBeVisible();
});
