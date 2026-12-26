import { accountGet, cashForecastGet, meCompany, moneyDirectorAccess, moneyFinanceWeekly, moneyFinanceWeeklyRows, moneyInstrumentExposure, moneyReceivableCheck, moneyReceivables, moneySetWeeklyEmail, moneyWeeklyEmail, type WeeklyMoneyKey, type WeeklyMoneyRow } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { accueilServer, OWNER } from '../src/apps/accueil/fixtures';
import { ledgerInvoiceId } from '../src/apps/comptabilite/fixtures';
import { weekForecast } from '../src/apps/finance/fixtures';
import { companyServer } from '../src/apps/fixtures';
import { mockApi } from './mock-api';
import { openFinancePage } from './finance-menu';
import { expect, test, type Locator } from './settled';

function row(n: number, source: WeeklyMoneyRow['source'], reference: string, status: string, centimes: string, dueDate: string): WeeklyMoneyRow {
  return {
    id: n === 1 ? ledgerInvoiceId(4) : `00000000-0000-4000-8000-00000000000${n}`, source, reference, status, centimes, dueDate,
    party: source === 'invoice' ? 'Résidences Atlas et Aménagement du Littoral SARL' : 'شركة الأطلس',
  };
}

const proof: Record<WeeklyMoneyKey, WeeklyMoneyRow[]> = {
  late: [row(1, 'invoice', 'FA-21', 'posted', '19999', '2026-10-28'), row(2, 'invoice', 'FA-22', 'posted', '59996', '2026-10-29')],
  bills: [row(3, 'bill', 'FR-25', 'confirmed', '40004', '2026-12-14'), row(4, 'bill', 'FR-26', 'confirmed', '60006', '2026-12-20')],
  incoming: [row(5, 'payment', 'CH-35', 'recorded', '30003', '2026-12-16'), row(6, 'payment', 'LCN-36', 'deposited', '70008', '2026-12-17')],
  outgoing: [row(7, 'payment', 'LCN-47', 'recorded', '88009', '2026-12-16'), row(8, 'issued', 'LCN-48', 'given', '11992', '2026-12-19')],
};

async function fits(card: Locator) {
  // the "i" (.o-info__btn) is a small circle by design; its 44 px tap area is a ::before, proven in e2e/info-hint.spec.ts
  const dimensions = await card.locator('button:not(.o-info__btn), label').evaluateAll(nodes => nodes.map(el => {
    const { width, height } = el.getBoundingClientRect();
    return Math.min(width, height);
  }));
  expect(Math.min(...dimensions)).toBeGreaterThanOrEqual(card.page().viewportSize()!.width < 768 ? 44 : 36);
  const overflow = await card.evaluate(el => Math.max(
    document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth,
    ...Array.from(document.querySelectorAll('.o-finance, .o-finance-page, .o-finance-support'), node => node.scrollWidth - node.clientWidth),
    // the "i" again: its ::before tap area overflows the small circle on purpose (12 px each side)
    ...Array.from(el.querySelectorAll('button:not(.o-info__btn), label, li, li > div'), node => node.scrollWidth - node.clientWidth),
  ));
  expect(overflow).toBeLessThanOrEqual(1);
}

// Parse rendered amounts independently of the application's formatter.
function cents(rendered: string) {
  // the Arabic text isolates an amount left to right (U+2066 ... U+2069)
  const text = rendered.replace(/[\u2066-\u2069]/g, '');
  expect(text).toMatch(/^[0-9]{1,3}(?:\s[0-9]{3})*,[0-9]{2}\sDH$/);
  return BigInt(text.replace(/\D/g, ''));
}

for (const lang of ['fr', 'ar'] as const) {
  test(`Weekly activation counts and next action · ${lang}`, async ({ page, isMobile }) => {
    const seen = await mockApi(page, {
      permissions: OWNER,
      first: [
        fixture(moneyDirectorAccess, { enabled: true, weekly: true, receivables: false, exposure: false, cash: false, owner: false }),
        fixture(moneyFinanceWeekly, { state: 'learning', today: '2026-12-15', monday: '2026-12-14', facts: [],
          progress: { invoices: 4, instruments: 1 } }),
      ],
    });
    await page.goto(`/a/finance/resume?lang=${lang}`);
    const card = page.locator('.o-weekly');
    await expect(card).toContainText(lang === 'ar' ? 'يكفي استيفاء أحد الشرطين' : 'Un seul de ces deux seuils suffit');
    await expect(card.locator('dd')).toHaveText(lang === 'ar' ? ['4 من 5', '1 من 2'] : ['4 sur 5', '1 sur 2']);
    // how the count is made is explanation: it sits behind the "i" of the invoices line
    const info = card.getByRole('button', { name: lang === 'ar' ? 'معلومات: فواتير الزبناء المصادق عليها' : 'Information : Factures clients comptabilisées' });
    if (isMobile) await info.tap();
    else await info.click();
    await expect(card.locator('.o-info__panel')).toBeVisible();
    await expect(card.locator('.o-info__panel')).toContainText(lang === 'ar' ? 'الأرصدة الافتتاحية' : 'Soldes d’ouverture');
    await page.keyboard.press('Escape');
    await expect(card.locator('.o-info__panel')).toBeHidden();
    expect(seen.find(r => r.path === `/v1/op/${moneyFinanceWeekly.name}`)?.body).toEqual({ includeProgress: true });
    await fits(card);
    const action = card.getByRole('link');
    await expect(action).toHaveCount(1);
    await expect(action).toHaveAccessibleName(lang === 'ar' ? 'عرض الفواتير بانتظار الاعتماد' : 'Voir les factures à valider');
    if (isMobile) await action.tap();
    else await action.click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures\?f=draft/);
  });

  test(`Weekly brief, proof totals and personal email consent · ${lang}`, async ({ page, isMobile }, testInfo) => {
    await page.clock.setFixedTime(new Date('2026-12-15T10:00:00Z'));
    let subscribed = false;
    let verified = true;
    const preference = () => ({ state: !verified ? 'unverified' as const : subscribed ? 'on' as const : 'off' as const });
    const facts = [
      { key: 'late', count: 1, centimes: '79995', revision: 'r1' },
      { key: 'bills', count: 2, centimes: '100010', revision: 'r2' },
      { key: 'incoming', count: 2, centimes: '100011', revision: 'r3' },
      { key: 'outgoing', count: 2, centimes: '100001', revision: 'r4' },
    ] as const;
    const seen = await mockApi(page, {
      permissions: [...OWNER, 'collection.view', 'collection.send'],
      first: [
        fixture(accountGet, { email: 'samir@exemple.test', emailVerified: false, emailClaim: null, hasPassword: true }),
        ...companyServer({ cashForecast: true }).filter(e => e.op === meCompany),
        fixture(cashForecastGet, weekForecast('2026-12-15')),
        ...accueilServer(OWNER).filter(({ op }) => op !== moneyDirectorAccess && op !== moneyFinanceWeekly && op !== moneyWeeklyEmail),
        fixture(moneyDirectorAccess, { enabled: true, weekly: true, receivables: true, exposure: true, cash: true, owner: true }),
        fixture(moneyFinanceWeekly, { state: 'ready', today: '2026-12-15', monday: '2026-12-14', facts: [...facts] }),
        fixture(moneyFinanceWeeklyRows, ({ key, includeReminders }) => ({ stale: false, nextCursor: null,
          rows: proof[key].map((r, i) => key === 'late' && includeReminders && i === 0 ? { ...r, reminderRevision: 'a'.repeat(64) } : r) })),
        fixture(moneyReceivableCheck, { valid: true }),
        fixture(moneyReceivables, { state: 'empty', today: '2026-12-15', totalCentimes: null, count: 0, rows: [], next: null }),
        fixture(moneyInstrumentExposure, { state: 'empty', today: '2026-12-15' }),
        fixture(moneyWeeklyEmail, preference),
        fixture(moneySetWeeklyEmail, ({ enabled }) => { subscribed = enabled; return preference(); }),
      ],
    });
    const activate = (el: Locator) => isMobile ? el.tap() : el.click();
    const beta = lang === 'ar' ? 'تجريبي' : 'Bêta';
    const brand = `Mosaid Finance, ${beta}`;
    async function checkName(container: Locator) {
      await expect(container.locator('.o-finance-name > bdi')).toHaveText('Mosaid Finance');
      const badge = container.locator('.o-finance-beta');
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText(beta);
      await page.evaluate(() => document.fonts.ready);
      const fit = await badge.evaluate(tag => {
        const name = tag.parentElement!.querySelector('bdi')!;
        const a = name.getBoundingClientRect();
        const b = tag.getBoundingClientRect();
        const row = tag.parentElement!.getBoundingClientRect();
        // a launcher tile too narrow for both puts the mark under the name, never cuts the name
        const below = b.top >= a.bottom - 1;
        return {
          offset: below ? 0 : Math.abs(a.y + a.height / 2 - b.y - b.height / 2),
          whole: name.scrollWidth <= name.clientWidth + 1,
          size: parseFloat(getComputedStyle(tag).fontSize),
          ratio: parseFloat(getComputedStyle(tag).fontSize) / parseFloat(getComputedStyle(name).fontSize),
          inside: b.left >= row.left - 1 && b.right <= row.right + 1 && tag.scrollWidth <= tag.clientWidth + 1,
          follows: below || (document.dir === 'rtl' ? b.right <= a.left : b.left >= a.right),
        };
      });
      expect(fit.offset).toBeLessThanOrEqual(1);
      expect(fit.ratio).toBeGreaterThanOrEqual(0.6);
      // the smallest text the project allows (12 px), and never as big as the name
      expect(fit.size).toBe(12);
      expect(fit.ratio).toBeLessThan(1);
      expect(fit.inside && fit.follows && fit.whole).toBe(true);
    }
    await page.goto(`/apps?lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const tile = page.locator('.o-app[href="/a/finance/resume"]');
    await expect(tile).toHaveAccessibleName(brand);
    await checkName(tile.locator('.o-app__caption'));
    const rail = page.locator('.design-destinations a[href="/a/finance/resume"]');
    if (await rail.locator('.o-finance-name').isVisible()) {
      await expect(rail).toHaveAccessibleName(new RegExp(brand));
      await checkName(rail);
    }
    await activate(tile);
    await expect(page).toHaveURL(/\/a\/finance\/resume(?:\?|$)/);
    await checkName(page.locator('.design-heading'));
    await expect(page.locator('.design-heading a')).toHaveAccessibleName(new RegExp(brand));
    const menu = page.locator('.o-navbar__burger');
    if (await menu.isVisible()) {
      const toggle = menu.locator('button[aria-expanded]');
      await activate(toggle);
      await checkName(menu.locator('.o-menu__header'));
      await expect(menu.getByRole('menuitem')).toHaveText(lang === 'ar'
        ? ['ملخص أسبوعي', 'ذمم الزبناء المدينة', 'الشيكات والكمبيالات', 'توقعات الخزينة (13 أسبوعًا)']
        : ['Synthèse hebdomadaire', 'Créances clients', 'Chèques et LCN', 'Prévision de trésorerie (13 semaines)']);
      await page.keyboard.press('Escape');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    } else if (await rail.locator('.o-finance-name').isVisible()) {
      await checkName(rail);
    }
    const support = page.locator('.o-finance-support a');
    await expect(support).toBeVisible();
    await expect(support).toHaveAttribute('href', /^(?:https:\/\/wa\.me\/\d{8,15}|mailto:contact@mosaid\.ma\?subject=Mosaid%20Finance)$/);
    const card = page.getByRole('region', { name: lang === 'ar' ? 'ملخص أسبوعي' : 'Synthèse hebdomadaire' });
    await expect(card).toContainText('14/12/2026 – 20/12/2026');
    const consent = card.getByRole('checkbox', { name: lang === 'ar' ? /تلقي رابط/ : /Recevoir le lien/ });
    await expect(consent).toBeVisible();
    await expect(consent).not.toBeChecked();
    await page.evaluate(() => document.fonts.ready);
    const buttons = card.locator('button[aria-expanded]');
    const priorities = card.locator('.o-weekly-priorities button');
    await expect(priorities).toHaveCount(2);
    await expect(priorities.first()).toContainText('FA-21');
    await expect(priorities.last()).toContainText('FR-25');
    await expect(buttons.first()).toContainText('28/10/2026');
    if (lang === 'fr') await expect(buttons.first()).toContainText('1 client · 2 factures');
    await expect(buttons).toHaveCount(4);
    await fits(card);
    await page.screenshot({ path: testInfo.outputPath(`overview-${lang}.png`), scale: 'css', animations: 'disabled' });
    for (const [index, fact] of facts.entries()) {
      const button = buttons.nth(index);
      await activate(index === 0 ? priorities.first() : button);
      if (index === 0) await expect(button).toBeFocused();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      const items = card.getByRole('listitem');
      await expect(items).toHaveCount(2);
      await expect(items.locator('strong')).toHaveText(proof[fact.key].map(r => r.reference));
      const amounts = (await items.locator(':scope > bdi[dir=ltr]').allTextContents()).map(cents);
      expect(amounts).toEqual(proof[fact.key].map(r => BigInt(r.centimes)));
      const total = cents(await button.locator('strong bdi[dir=ltr]').innerText());
      expect(total).toEqual(BigInt(fact.centimes));
      expect(amounts.reduce((a, b) => a + b, 0n)).toEqual(total);
      await expect(card).not.toContainText(/[٠-٩۰-۹]/);
      await fits(card);
      const action = ['factures', 'factures-fournisseurs', 'paiements', 'paiements-fournisseurs'][index];
      await expect(items.first().getByRole('link')).toHaveAttribute('href', '/a/comptabilite/' + action + '/' + proof[fact.key][0]!.id);
      if (index === 0) {
        await card.locator('div:has(> button[aria-expanded="true"])').screenshot({ path: testInfo.outputPath('proof.png'), scale: 'css' });
        const draft = items.first().getByRole('button');
        await expect(items.last().getByRole('button')).toHaveCount(0);
        await activate(draft);
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('textbox')).toHaveValue(/FA-21/);
        await expect(dialog.getByRole('textbox')).toHaveValue(/199,99/);
        await dialog.getByRole('textbox').fill('Atlas');
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(draft).toBeFocused();
      }
      if (index === 1 && lang === 'fr') {
        await expect(items.first()).toContainText('1 jour de retard');
        await expect(items.last()).toContainText('Dans 5 jours');
      }
    }
    await activate(buttons.last());
    await expect(card.getByRole('list')).toHaveCount(0);
    for (const enabled of [true, false]) {
      await activate(card.locator('label'));
      await expect(consent).toBeChecked({ checked: enabled });
      await expect(consent).toBeEnabled();
      if (enabled) await card.screenshot({ path: testInfo.outputPath('consent.png'), scale: 'css' });
    }
    const cash = page.locator('.o-finance-cash');
    await expect(cash).toContainText('15/12/2026 – 21/12/2026');
    await activate(cash.locator('summary'));
    await expect(cash.locator('tbody tr')).toHaveCount(7);
    await fits(cash);
    await cash.screenshot({ path: testInfo.outputPath('cash.png'), scale: 'css' });
    const calls = (op: string) => seen.filter(r => r.path === `/v1/op/${op}`).map(r => r.body);
    expect(calls(moneyFinanceWeeklyRows.name)).toHaveLength(4);
    expect(calls(moneyFinanceWeeklyRows.name)).toEqual(expect.arrayContaining(facts.map(({ key, revision }) =>
      ({ key, revision, cursor: null, ...(key === 'late' && { includeReminders: true }) }))));
    expect(calls(moneyReceivableCheck.name)).toEqual([{ invoiceId: proof.late[0]!.id, revision: 'a'.repeat(64) }]);
    expect(calls(cashForecastGet.name)).toContainEqual({ days: 7 });
    expect(calls(moneySetWeeklyEmail.name)).toEqual([{ enabled: true }, { enabled: false }]);
    expect(calls(moneyWeeklyEmail.name).length).toBeGreaterThanOrEqual(3);
    const refresh = card.locator('header button');
    await refresh.focus();
    await page.keyboard.press('Enter');
    await expect(card.locator('header [role=status]')).toContainText(lang === 'ar' ? 'تم تحديث الملخص' : 'Résumé actualisé');
    await expect(refresh).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-history', 'ready');
    await activate(priorities.first());
    await expect(buttons.first()).toBeFocused();
    const invoice = card.getByRole('listitem').first().getByRole('link');
    await expect(invoice).toBeInViewport();
    const scroll = () => page.locator('.o-finance').evaluate(el => el.scrollTop);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const before = await scroll();
    await activate(invoice);
    await expect(page).toHaveURL(new RegExp('/a/comptabilite/factures/' + ledgerInvoiceId(4)));
    await expect(page.locator('.o-finance')).toHaveCount(0);
    verified = false;
    await page.goBack();
    await expect(buttons.first()).toHaveAttribute('aria-expanded', 'true');
    await expect(invoice).toBeVisible();
    await expect.poll(scroll).toBeCloseTo(before, 0);
    const verification = card.locator('.o-weekly-email a');
    await expect(verification).toHaveAttribute('href', '/profil#email');
    expect(calls(moneySetWeeklyEmail.name)).toHaveLength(2);

    expect(calls(moneyReceivables.name)).toEqual([]);
    await openFinancePage(page, isMobile, 'creances');
    const balances = page.getByRole('region', { name: lang === 'ar' ? 'ذمم الزبناء المدينة' : 'Créances clients' });
    await expect(balances).toContainText(lang === 'ar' ? 'لا توجد مبالغ متبقية' : 'Aucun solde client ouvert');
    await expect(balances).not.toContainText('0,00 DH');
    expect(calls(moneyReceivables.name)).toEqual([{ after: null }]);
    expect(calls(moneyInstrumentExposure.name)).toEqual([]);
    await openFinancePage(page, isMobile, 'instruments');
    const instruments = page.getByRole('region', { name: lang === 'ar' ? 'الشيكات والكمبيالات' : 'Chèques et LCN' });
    await expect(instruments).toContainText(lang === 'ar' ? 'ستظهر هنا شيكات' : 'apparaîtront ici');
    await expect(instruments).not.toContainText('0,00 DH');
    expect(calls(moneyInstrumentExposure.name)).toEqual([{}]);
    await activate(page.locator('a.design-back'));
    await expect(balances).toBeVisible();
    await activate(page.locator('a.design-back'));
    await expect(page).toHaveURL(/\/a\/finance\/resume(?:\?|$)/);
    await expect(buttons.first()).toHaveAttribute('aria-expanded', 'true');
    await activate(verification);
    await expect(page.locator('h2#email')).toBeFocused();
  });
}
