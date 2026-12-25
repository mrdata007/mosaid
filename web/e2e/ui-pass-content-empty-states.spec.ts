// UI Pass 2026-12-10 PR 4 (UI-19..UI-24): calc_annex label, Inbox dd/mm/yyyy & column width, Ventes AA contrast, desktop copy, /abonnement accordion & current CTA, clean empty states.
import {
  aiCreditsStatus,
  aiDraftsList,
  bankAccountsList,
  discountLimitsList,
  driveDocumentsList,
  planStatus,
} from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS, demoPlan } from '../src/apps/fixtures';
import { inboxServer } from '../src/apps/inbox/fixtures';
import { creditFixture, withOffers } from '../src/plan/__tests__/offers.fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';

const PERMS = [
  ...DEMO_PERMISSIONS,
  'drive.view',
  'inbox.view',
  'inbox.process',
  'cash.manage',
  'bank.view',
  'sales.view',
  'sales.manage',
  'partners.edit',
  'company.edit',
  'pricelists.manage',
];

function contentOps() {
  const ib = inboxServer({ permissions: ['inbox.view', 'inbox.process'] }).entries;
  const override = new Set<unknown>([
    driveDocumentsList,
    aiCreditsStatus,
    aiDraftsList,
    bankAccountsList,
    discountLimitsList,
    planStatus,
    ...ib.map((e) => e.op),
  ]);
  return [
    fixture(driveDocumentsList, {
      rows: [
        {
          id: '00000000-0000-4000-8000-00000000d901',
          folderId: '00000000-0000-4000-8000-00000000f901',
          folderName: 'Devis',
          name: 'Annexe technique — Menuiserie Aluminium & Inox.pdf',
          currentVersion: 1,
          fileId: '00000000-0000-4000-8000-00000000a901',
          mime: 'application/pdf',
          bytes: 84_000,
          ownerId: '00000000-0000-4000-8000-000000000001',
          ownerName: 'Propriétaire',
          linkedType: null,
          linkedId: null,
          linkedRecordState: null,
          deletable: false,
          source: 'generated',
          docType: 'calc_annex',
          issuedOn: '2026-12-10',
          expiresOn: null,
          expiryState: null,
          locked: false,
          trashedAt: null,
          createdAt: '2026-12-10T10:00:00Z',
          updatedAt: '2026-12-10T10:00:00Z',
          tagIds: [],
        },
      ],
      total: 1,
      groups: [],
      totals: null,
    }),
    fixture(aiDraftsList, [
      {
        id: '00000000-0000-4000-8000-000000009001',
        kind: 'partner',
        status: 'proposed',
        note: 'Client détecté depuis la boîte de réception.',
        createdAtLocal: '2026-12-10T13:13',
        createdByName: 'Mosaid IA',
        decidedAtLocal: null,
        decidedByName: null,
        resultId: null,
        rejectReason: null,
        transfer: null,
        filing: null,
        partner: {
          partnerKind: 'customer',
          name: 'Société Atlantique de Construction SARL',
          ice: '001234567000089',
          city: 'Casablanca',
          address: null,
          legalName: null,
          phone: null,
          isCompany: true,
        },
      },
    ]),
    fixture(bankAccountsList, []),
    fixture(discountLimitsList, { roles: [], people: [] }),
    fixture(planStatus, withOffers(demoPlan({ state: 'active', isOwner: true }), {
      tier: 'atelier',
      subscription: {
        phase: 'paid', paidUntil: '2027-03-31', graceUntil: '2027-04-10', daysToPaidUntil: 60,
        planTier: 'atelier', period: 'yearly', paymentRef: 'MOS-TEST-2612',
        amountHtCentimes: 299000, setupHtCentimes: 0, amountTtcCentimes: 358800,
      },
    })),
    fixture(aiCreditsStatus, creditFixture('basic')),
    ...ib,
    ...defaultOps({ permissions: PERMS }).filter((e) => !override.has(e.op)),
  ];
}

test.describe('UI pass PR 4: Content, Contrast, Plan & Empty States (UI-19..UI-24)', () => {
  test('1280x631 FR & AR: calc_annex localized, dd/mm/yyyy timestamps, no clipping, AA contrast, /abonnement accordion & clean empty states', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: contentOps(), routes: { ...signedIn } });

    // UI-19: /a/documents/pieces shows "Annexe de devis" (FR) and "ملحق عرض أثمان" (AR), never raw "calc_annex"
    await page.goto('/a/documents/pieces');
    await expect(page.getByText('Annexe de devis')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('calc_annex');

    await page.goto('/a/documents/pieces?lang=ar');
    await expect(page.getByText('ملحق عرض أثمان')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('calc_annex');

    // UI-20: /a/inbox/propositions-ia formats createdAtLocal as dd/mm/yyyy HH:mm (no ISO 2026-12-10)
    await page.goto('/a/inbox/propositions-ia?lang=fr');
    await expect(page.getByText(/10\/12\/2026 13:13/)).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('2026-12-10');

    // UI-20: /a/inbox/boite Reçu le column fits dd/mm/yyyy HH:mm without ellipsis truncation
    await page.goto('/a/inbox/boite?lang=fr');
    const dateCell = page.locator('.o-inbox__list tbody td:first-child').first();
    await expect(dateCell).toBeVisible();
    const clipped = await dateCell.evaluate((td) => td.scrollWidth > td.clientWidth + 1);
    expect(clipped).toBe(false);

    // UI-21: Ventes wholesale muted text uses AA token (not rgba(73, 80, 87, 0.76))
    await page.goto('/a/ventes/limites-remise?lang=fr');
    await expect(page.locator('.o-wholesale-muted').first()).toBeVisible();
    const mutedColor = await page.locator('.o-wholesale-muted').first().evaluate((el) => getComputedStyle(el).color);
    expect(mutedColor).not.toBe('rgba(73, 80, 87, 0.76)');

    // UI-22: /premiers-pas FR has zero desktop "Touchez" wording
    await page.goto('/premiers-pas?lang=fr');
    await expect(page.locator('.o-content, main').first()).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/\bTouchez\b/i);

    // UI-23: /abonnement bank-transfer accordion has spacing below the comparison and the current plan badge leaves all contact buttons the same colour
    await page.goto('/abonnement?lang=fr');
    const transfer = page.locator('.o-offers > .o-plan-transfer');
    const terms = page.locator('.o-offers__terms');
    await expect(transfer).toBeVisible();
    const [tBox, termsBox] = await Promise.all([transfer.boundingBox(), terms.boundingBox()]);
    expect(tBox!.y - (termsBox!.y + termsBox!.height)).toBeGreaterThanOrEqual(12);
    await expect(page.locator('.o-offer[data-current]')).toHaveAttribute('data-card', 'basic');
    await expect(page.locator('.o-offer[data-current] .o-offer__current')).toBeVisible();
    if ((await page.locator('.o-offer__button').count()) > 0) {
      const contacts = page.locator('.o-offer__button');
      await expect(contacts).toHaveCount(3);
      await expect(contacts).toHaveClass([/o-btn--primary/, /o-btn--primary/, /o-btn--primary/]);
      const backgrounds = await contacts.evaluateAll((links) => links.map((link) => {
        const style = getComputedStyle(link);
        return [style.backgroundColor, style.backgroundImage, style.color].join('|');
      }));
      expect(new Set(backgrounds).size).toBe(1);
      expect(backgrounds[0]).not.toContain('rgba(0, 0, 0, 0)|none|');
    }

    // UI-24: Empty custom screen (Comptes bancaires) renders its domain message without generic "Aucun enregistrement trouvé"
    await page.goto('/a/comptabilite/comptes-bancaires?lang=fr');
    await expect(page.locator('.o-state--empty .o-state__title')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('Aucun enregistrement trouvé');
  });
});
