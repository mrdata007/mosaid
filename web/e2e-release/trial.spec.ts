import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { control, local, op, signInFixture, webHeaders } from './browser';

// Literal release expectations are independent from the deployed translations and access calculation.
const copy = {
  fr: {
    weekBeforeEdit: 'Dans 7 jours, votre compte passera en lecture seule. Vous pourrez consulter vos documents, sans pouvoir les modifier.',
    tomorrowEdit: 'Demain, votre compte passera en lecture seule. Vous pourrez consulter vos documents, sans pouvoir les modifier.',
    readOnly: 'Essai terminé. Vous pouvez consulter et imprimer vos documents, mais vous ne pouvez plus rien ajouter.',
    weekBeforeBlock: 'Dans 7 jours, l’accès à vos documents sera bloqué.',
    tomorrowBlock: 'Demain, l’accès à vos documents sera bloqué.',
    blocked: 'Votre essai est terminé. Vos données sont conservées.',
    method: 'Paiement par virement bancaire', missing: 'Contactez Mosaid pour obtenir le RIB de paiement.',
    proof: 'Après le virement, envoyez la preuve de paiement à votre interlocuteur Mosaid.',
  },
  ar: {
    weekBeforeEdit: 'بعد 7 أيام، سيصبح حسابك للقراءة فقط. ستتمكن من الاطلاع على مستنداتك دون تعديلها.',
    tomorrowEdit: 'غداً، سيصبح حسابك للقراءة فقط. ستتمكن من الاطلاع على مستنداتك دون تعديلها.',
    readOnly: 'انتهت فترة التجربة. يمكنك معاينة وثائقك وطباعتها، لكن لا يمكنك إضافة أي شيء جديد.',
    weekBeforeBlock: 'بعد 7 أيام، سيتوقف وصولك إلى مستنداتك.',
    tomorrowBlock: 'غداً، سيتوقف وصولك إلى مستنداتك.',
    blocked: 'انتهت فترة تجربتك. بياناتك محفوظة بأمان.',
    method: 'الدفع بالتحويل البنكي', missing: 'تواصل مع Mosaid للحصول على رقم الحساب البنكي المخصص للدفع.',
    proof: 'بعد التحويل، أرسل إثبات الدفع إلى ممثل Mosaid.',
  },
};

for (const lang of ['fr', 'ar'] as const) {
  const words = copy[lang];
  for (const [day, access, notice] of [
    [23, 'full', [words.weekBeforeEdit]], [29, 'full', [words.tomorrowEdit]],
    [30, 'read_only', [words.readOnly]], [52, 'read_only', [words.readOnly]],
    [53, 'read_only', [words.readOnly, words.weekBeforeBlock]], [59, 'read_only', [words.readOnly, words.tomorrowBlock]],
    [60, 'blocked', [words.blocked]],
  ] as const) {
    test(lang + ' owner on trial day ' + day + ' has ' + access + ' access and the exact notice', async ({ page }) => {
      // Day zero is the Casablanca signup date. Reset only this dedicated company before signing in.
      await control('/trial/0');
      await signInFixture(page, 'trial');
      await control('/trial/' + day);
      await page.goto('/a/accueil/accueil?lang=' + lang);
      const plan = await op<{ state: string; access: string; isOwner: boolean; daysLeft: number }>(page, 'plan.status');
      expect([plan.state, plan.access, plan.isOwner, plan.daysLeft]).toEqual(['trial', access, true, 30 - day]);
      const write = await page.request.post('/v1/op/customers.create', { headers: webHeaders, data: { name: 'Trial ' + day + ' ' + lang } });
      const read = await page.request.post('/v1/op/customers.list', { headers: webHeaders, data: {} });
      expect(write.status()).toBe(access === 'full' ? 200 : 403);
      if (access !== 'full') expect(await write.json()).toEqual({ code: access === 'blocked' ? 'account_blocked' : 'account_read_only' });
      expect(read.status()).toBe(access === 'blocked' ? 403 : 200);
      if (access === 'blocked') expect(await read.json()).toEqual({ code: 'account_blocked' });

      const area = page.locator(access === 'blocked' ? '.o-plan-lock' : '.o-plan-strip');
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      if (access === 'blocked') await expect(area.getByRole('heading', { name: words.blocked, exact: true })).toBeVisible();
      else await expect(area.locator('.o-plan-strip__text')).toHaveText([...notice]);
      await area.getByText(words.method, { exact: true }).click();
      await expect(area.getByText(words.missing, { exact: true })).toBeVisible();
      await expect(area.getByText(words.proof, { exact: true })).toBeVisible();
    });
  }
}

test('the owner receives the configured beneficiary and proof instruction during read-only and blocked access', async ({ page }) => {
  await control('/trial/0');
  await signInFixture(page, 'trial');
  const admin = 'http://127.0.0.1:4397';
  // One platform account for every client (admin only). Key 21 is the published Moroccan example's.
  const holder = 'RISMA Technologies SASU';
  const configure = (rib: string | null) => page.request.post(admin + '/admin/v1/payment-account', {
    headers: { origin: admin, cookie: local().cookie, 'x-mosaid-admin': '1' },
    data: { clientEventId: randomUUID(), reason: 'Test de virement synthétique', rib, holder, bank: 'Banque de test' },
  });
  const rib = '011519000001205000534921';
  expect((await configure(rib)).status()).toBe(200);
  try {
    for (const [day, lang] of [[30, 'fr'], [60, 'ar']] as const) {
      await control('/trial/' + day);
      await page.goto('/abonnement?lang=' + lang);
      const payment = page.locator('.o-offers details');
      await payment.getByText(copy[lang].method, { exact: true }).click();
      await expect(payment.locator('bdi')).toHaveText(rib);
      await expect(payment.getByText(holder)).toBeVisible();
      await expect(payment.getByText('Banque de test')).toBeVisible();
      await expect(payment.locator('bdi')).toHaveAttribute('dir', 'ltr');
      await expect(payment.getByText(copy[lang].proof, { exact: true })).toBeVisible();
    }
  } finally {
    expect((await configure(null)).status()).toBe(200);
  }
});
