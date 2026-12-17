// Fictional text only. Exercise the owner and member gates without submitting any acceptance.
import { TERMS_ACCEPT_PATH, termsPending, type TermsPendingDocValue } from '@erp/contract';
import { expect, test } from '@playwright/test';
import { failure, fixture } from '../src/api/transport';
import { mockApi } from './mock-api';

function sample(kind: TermsPendingDocValue['kind'], fr: string, ar: string): TermsPendingDocValue {
  const text = (title: string, summary: string, checkbox: string, hash: string) => ({
    title, summary, checkbox, popup: kind === 'ai_data' ? title : null,
    body: `## ${title}\n\n${summary}`, sha256: hash.repeat(64),
  });
  return {
    kind, version: 1, draft: false, declinable: kind === 'ai_data',
    requiredFor: kind === 'privacy' || kind === 'guidelines' ? 'member' : 'owner',
    texts: {
      fr: text(fr, 'Document de la société TEST.', `Choix TEST · ${fr}`, 'a'),
      ar: text(ar, 'وثيقة تجريبية لشركة TEST.', `اختيار تجريبي · ${ar}`, 'b'),
    },
  };
}

const documents = [
  sample('cgu', 'Conditions générales', 'الشروط العامة'),
  sample('privacy', 'Confidentialité', 'الخصوصية'),
  sample('ai_data', 'Mosaid IA', 'Mosaid IA'),
  sample('guidelines', 'Règles d’utilisation', 'قواعد الاستخدام'),
];

for (const lang of ['fr', 'ar']) {
  test(`terms: full-size labels, reader and optional choice in ${lang}`, async ({ page, isMobile }) => {
    const seen = await mockApi(page, { first: [fixture(termsPending, {
      company: 'TEST', isOwner: true, aiDataOn: false, docs: documents,
    })] });
    await page.goto('/?lang=' + lang);
    const gate = page.getByRole('main');
    const boxes = gate.getByRole('checkbox');
    await expect(boxes).toHaveCount(3);
    await expect(gate.locator('section')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const enter = gate.getByRole('button', { name: lang === 'ar' ? 'الدخول إلى فضاء شركتي' : 'Accéder à mon espace' });
    await expect(enter).toBeDisabled();
    const targets = gate.locator('label, button');
    for (const target of await targets.all()) {
      const box = await target.boundingBox();
      expect(Math.min(box!.height, box!.width)).toBeGreaterThanOrEqual(isMobile ? 48 : 44);
    }
    expect(await gate.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await gate.locator('label').first().click();
    await expect(boxes.first()).toBeChecked();
    await gate.getByRole('button', { name: /Conditions générales|الشروط العامة/ }).click();
    await expect(page.getByRole('article').getByRole('heading', { level: 1 })).toBeFocused();
    await page.getByRole('button', { name: lang === 'ar' ? 'إغلاق' : 'Fermer' }).click();
    await expect(boxes.first()).toBeChecked();
    await expect(enter).toBeDisabled();
    await boxes.last().press('Space');
    await expect(enter).toBeEnabled();
    await expect(boxes.nth(1)).not.toBeChecked();
    expect(seen.filter(r => r.path === TERMS_ACCEPT_PATH)).toHaveLength(0);
  });

  test(`terms: retry returns to the member choices in ${lang}`, async ({ page }) => {
    const seen = await mockApi(page, { first: [
      failure(termsPending, 400, 'invalid_input'),
      fixture(termsPending, {
        company: 'TEST', isOwner: false, aiDataOn: false, docs: documents.filter(d => d.requiredFor === 'member'),
      }),
    ] });
    await page.goto('/?lang=' + lang);
    const alert = page.getByRole('alert');
    await expect(alert.getByRole('heading')).toBeVisible();
    await alert.locator('.o-btn--primary').click();
    await expect(page.getByRole('heading', { name: /TEST/, level: 1 })).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(2);
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
    expect(seen.filter(r => r.path === TERMS_ACCEPT_PATH)).toHaveLength(0);
  });
}
