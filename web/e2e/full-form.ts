// A saved document that is no longer edited opens on its reading page, by address as by a click (UI audit round 2,
// DESIGN.md "Reading page"). On a computer "Détails et historique" opens the full form (tabs, fields, chatter).
// The phone opens the full form by address.
import { expect, type Page } from './settled';

export async function fullForm(page: Page, isMobile: boolean, lang: 'fr' | 'ar' = 'fr') {
  if (isMobile) return;
  await page.getByRole('button', { name: lang === 'ar' ? 'التفاصيل والسجل' : 'Détails et historique', exact: true }).click();
  await expect(page.locator('.o-desk')).toHaveCount(0);
}
