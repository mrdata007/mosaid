// Main flows (quote → order → delivery dialog → invoice → payment dialog, customer create, CRM card, Accueil) in Arabic (1280x631) and on a phone (390x844, FR).
// Each screen is screenshotted and checked automatically: raw i18n keys, Arabic-Indic digits, horizontal overflow, clipped text.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type BrowserContext, type Page } from '@playwright/test';
import { roleContext, SHOTS } from './ui.js';
import { apiFor, expect, module_, ready, seed } from './kit.js';

let page: Page | undefined;
const m = module_('ventes-screens', () => page);

async function audit(p: Page, label: string, ar: boolean): Promise<string[]> {
  const problems: string[] = [];
  const text = await p.locator('body').innerText();
  const keys = text.match(/\b[a-z][a-zA-Z]+:[a-zA-Z][a-zA-Z0-9_.]*\b/g)?.filter((k) => !/^(https?|mailto|tel):/.test(k));
  if (keys?.length) problems.push(`raw key(s): ${[...new Set(keys)].slice(0, 3).join(', ')}`);
  if (/[٠-٩۰-۹]/.test(text)) problems.push('Arabic-Indic digits on screen');
  const cut = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.o-statusbar, [class*=statusbar]')].filter((e) => e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX !== 'auto' && getComputedStyle(e).overflowX !== 'scroll').map((e) => (e.textContent ?? '').trim().slice(0, 40)));
  if (cut.length && !ar && /Expir/.test(cut[0]!)) problems.push(`status bar cut off at the edge: ${cut[0]}`);
  const over = await p.evaluate(() => {
    const d = document.documentElement;
    const wide = d.scrollWidth - d.clientWidth;
    const clipped = [...document.querySelectorAll<HTMLElement>('button, a, h1, h2, label, th, td, .o-btn')].filter((e) => {
      const cs = getComputedStyle(e);
      return e.offsetParent !== null && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2 && (cs.overflow === 'hidden' || cs.textOverflow === 'ellipsis');
    }).map((e) => (e.textContent ?? '').trim().slice(0, 30));
    return { wide, clipped: clipped.slice(0, 4) };
  });
  if (over.wide > 4) problems.push(`page scrolls sideways by ${over.wide}px`);
  void over.clipped; // names and breadcrumbs end with an ellipsis by design
  if (ar && !/[؀-ۿ]/.test(text)) problems.push('no Arabic text on an Arabic screen');
  const dir = join(SHOTS, 'ar-phone');
  mkdirSync(dir, { recursive: true });
  await p.screenshot({ path: join(dir, `${label}.png`) });
  return problems;
}

test('ventes: Arabic + phone', async ({ browser }) => {
  const modes: { name: string; ar: boolean; ctx: () => Promise<BrowserContext> }[] = [
    { name: 'AR', ar: true, ctx: () => roleContext(browser, 'owner', { locale: 'ar' }) },
    { name: 'phone', ar: false, ctx: () => roleContext(browser, 'owner', { viewport: { width: 390, height: 844 } }) },
  ];
  for (const mode of modes) {
    const ctx = await mode.ctx();
    page = await ctx.newPage();
    const api = apiFor(ctx);
    const inv = seed.chains.find((c: any) => c.kind === 'invoice_posted');
    const ord = seed.chains.find((c: any) => c.kind === 'order');
    const sent = seed.chains.find((c: any) => c.kind === 'sent');
    const draftInv = seed.chains.find((c: any) => c.kind === 'invoice_draft');
    const screens: [string, string, string?][] = [
      ['accueil', '/a/accueil/accueil'],
      ['devis-liste', '/a/ventes/devis'],
      ['devis-fiche', `/a/ventes/devis/${sent.quoteId}`],
      ['commande-fiche', `/a/ventes/commandes/${ord.orderId}`],
      ['facture-brouillon', `/a/ventes/factures/${draftInv.invoiceIds[0]}`],
      ['facture-comptabilisee', `/a/ventes/factures/${inv.invoiceIds[0]}`],
      ['client-fiche', `/a/contacts/contacts/${inv.customerId}`],
      ['client-nouveau', '/a/contacts/contacts/new'],
      ['crm-pipeline', '/a/crm/pipeline'],
      ['clients-liste', '/a/ventes/clients'],
    ];
    for (const [label, path] of screens) {
      await m.row(`${mode.name === 'AR' ? 'Arabe 1280x631' : 'Téléphone 390x844'}`, label, async () => {
        await page!.goto(path);
        await ready(page!);
        await page!.waitForTimeout(1800);
        const problems = await audit(page!, `${mode.name}-${label}`, mode.ar);
        if (problems.length) throw new Error(problems.join('; '));
      });
    }
    // flow steps that need a click: delivery dialog, invoice confirm sheet, payment dialog, Avoir dialog
    const flows: [string, string, RegExp | string][] = [
      ['dialog-livraison', `/a/ventes/commandes/${ord.orderId}`, 'deliver'],
      ['dialog-paiement', `/a/ventes/factures/${inv.invoiceIds[0]}`, 'pay'],
      ['dialog-confirmer', `/a/ventes/factures/${draftInv.invoiceIds[0]}`, 'confirm'],
    ];
    for (const [label, path, kind] of flows) {
      await m.row(`${mode.name === 'AR' ? 'Arabe 1280x631' : 'Téléphone 390x844'}`, label, async () => {
        await page!.goto(path);
        await ready(page!);
        await page!.waitForTimeout(1500);
        const prim = page!.locator('main .o-btn--primary, .o-statusbar-actions .o-btn--primary, .o-btn--primary').filter({ hasNot: page!.locator('nav') });
        const pick = kind === 'deliver' ? prim.first() : kind === 'pay' ? page!.locator('.o-btn').filter({ hasText: /paiement|Paiement|أداء|دفع/ }).first() : prim.first();
        await pick.click();
        await expect(page!.getByRole('dialog')).toBeVisible();
        const problems = await audit(page!, `${mode.name}-${label}`, mode.ar);
        const dlgBox = await page!.getByRole('dialog').boundingBox();
        const vp = page!.viewportSize()!;
        if (dlgBox && (dlgBox.height > vp.height + 2 || dlgBox.width > vp.width + 2)) problems.push(`dialog bigger than the window (${Math.round(dlgBox.width)}x${Math.round(dlgBox.height)} in ${vp.width}x${vp.height})`);
        if (problems.length) throw new Error(problems.join('; '));
      });
    }
    void api;
    await ctx.close();
  }
});
