// Verifies that WhatsApp and CTA buttons in landing closing blocks and CTA rows fit cleanly
// at 360 px, 390 px, 768 px, and 1440 px in both French (LTR), Arabic (RTL), and English (LTR):
// - zero horizontal page scroll (documentElement.scrollWidth <= viewport.width)
// - every WhatsApp / CTA button stays inside both the viewport (0..vw) and its parent container
// - no internal text/icon clipping, icon keeps its 20x20 size, tap target height >= 44 px
// - at desktop (1440 px), WhatsApp buttons stay single-line
//   node landing/tools/wa-360-check.mjs        (uses installed Chrome; PW_CHROME=<path> to override)
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const landingDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
let chromium;
try {
  ({ chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test'));
} catch {
  ({ chromium } = createRequire('C:/dev/moussaid/web/package.json')('@playwright/test'));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const site = http.createServer((req, res) => {
  const rel = (req.url || '/').split('?')[0].replace(/^\/+/, '') || 'index.html';
  try {
    const p = join(landingDir, rel.endsWith('/') ? `${rel}index.html` : rel);
    res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' });
    res.end(readFileSync(p));
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;

const PAGES = [
  { path: '/index.html', dir: 'ltr', hasWa: false },
  { path: '/ar.html', dir: 'rtl', hasWa: false },
  { path: '/tarifs.html', dir: 'ltr', hasWa: false },
  { path: '/ar-tarifs.html', dir: 'rtl', hasWa: false },
  { path: '/merci.html', dir: 'ltr', hasWa: true },
  { path: '/ar-merci.html', dir: 'rtl', hasWa: true },
  { path: '/demo.html', dir: 'ltr', hasWa: false },
  { path: '/ar-demo.html', dir: 'rtl', hasWa: false },
  { path: '/comptabilite-facturation-maroc.html', dir: 'ltr', hasWa: true },
  { path: '/logiciel-btp-suivi-chantier.html', dir: 'ltr', hasWa: true },
  { path: '/logiciel-erp-maroc.html', dir: 'ltr', hasWa: true },
  { path: '/logiciel-gestion-commerciale-negoce.html', dir: 'ltr', hasWa: true },
  { path: '/logiciel-gestion-stock-achats.html', dir: 'ltr', hasWa: true },
  { path: '/logiciel-paie-maroc.html', dir: 'ltr', hasWa: true },
  { path: '/ar-erp.html', dir: 'rtl', hasWa: true },
  { path: '/erp-software-morocco.html', dir: 'ltr', hasWa: true },
  { path: '/actualites/index.html', dir: 'ltr', hasWa: true },
  { path: '/actualites/article.html', dir: 'ltr', hasWa: true },
  { path: '/articles/index.html', dir: 'ltr', hasWa: true },
  { path: '/articles/ar.html', dir: 'rtl', hasWa: true },
  { path: '/articles/repondre-appel-offres-maroc.html', dir: 'ltr', hasWa: true },
  { path: '/articles/ar-repondre-appel-offres-maroc.html', dir: 'rtl', hasWa: true },
  { path: '/outils/index.html', dir: 'ltr', hasWa: true },
  { path: '/outils/calculateur-amendes-loi-69-21.html', dir: 'ltr', hasWa: true },
  { path: '/modeles/index.html', dir: 'ltr', hasWa: true },
  { path: '/modeles/modele-facture-devis-maroc-excel.html', dir: 'ltr', hasWa: true },
  { path: '/guides/index.html', dir: 'ltr', hasWa: true },
  { path: '/guides/loi-69-21-delais-paiement-simpl-maroc.html', dir: 'ltr', hasWa: true },
  { path: '/secteurs/index.html', dir: 'ltr', hasWa: true },
  { path: '/secteurs/logiciel-btp-gros-oeuvre-suivi-chantier.html', dir: 'ltr', hasWa: true },
  { path: '/comparatifs/index.html', dir: 'ltr', hasWa: true },
  { path: '/maroc/index.html', dir: 'ltr', hasWa: true },
  { path: '/maroc/logiciel-gestion-pme-tanger.html', dir: 'ltr', hasWa: true },
];

const VIEWPORTS = [
  { name: '360x640', width: 360, height: 640 },
  { name: '360x800', width: 360, height: 800 },
  { name: '390x844', width: 390, height: 844 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1440x900', width: 1440, height: 900 },
];

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
let passed = 0;
let failed = 0;
const failures = [];

function check(label, ok, detail = '') {
  if (ok) {
    passed++;
  } else {
    failed++;
    failures.push(`FAIL  ${label}${detail ? ` (${detail})` : ''}`);
  }
}

try {
  await Promise.all(VIEWPORTS.map(async (vp) => {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    await ctx.route('**/*', (route) => {
      if (route.request().url().startsWith(base)) return route.continue();
      return route.abort();
    });
    const page = await ctx.newPage();
    for (const target of PAGES) {
      const errors = [];
      const onErr = (e) => errors.push(String(e));
      page.on('pageerror', onErr);
      await page.goto(`${base}${target.path}`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);

      // Initial-load checks (before scrolling): cookie banner button tap heights on mobile,
      // and hero CTA visibility without cookie banner obstruction on 360x800 / 390x844 home pages.
      const isHome = target.path === '/index.html' || target.path === '/ar.html';
      const topReport = await page.evaluate(({ vw, vh, checkHero }) => {
        const issues = [];
        const ck = document.querySelector('.ck');
        if (ck && vw <= 760) {
          const ckr = ck.getBoundingClientRect();
          if (ckr.left < -0.5 || ckr.right > vw + 0.5) {
            issues.push(`cookie banner overflow: L=${ckr.left.toFixed(1)} R=${ckr.right.toFixed(1)} vw=${vw}`);
          }
          for (const btn of ck.querySelectorAll('.btn')) {
            const br = btn.getBoundingClientRect();
            const label = btn.textContent.trim();
            if (br.height < 44) {
              issues.push(`cookie btn height < 44: "${label}" H=${br.height.toFixed(1)}`);
            }
            if (br.left < -0.5 || br.right > vw + 0.5) {
              issues.push(`cookie btn overflow: "${label}" L=${br.left.toFixed(1)} R=${br.right.toFixed(1)} vw=${vw}`);
            }
          }
          const ckb = ck.querySelector('.ck__b');
          const ckbr = ckb ? ckb.getBoundingClientRect() : null;
          for (const link of ck.querySelectorAll('.ck__t a')) {
            const lr = link.getBoundingClientRect();
            const label = link.textContent.trim();
            if (lr.height < 44 || lr.width < 44) {
              issues.push(`cookie link < 44x44: "${label}" ${lr.width.toFixed(1)}x${lr.height.toFixed(1)}`);
            }
            if (lr.left < -0.5 || lr.right > vw + 0.5) {
              issues.push(`cookie link overflow: "${label}" L=${lr.left.toFixed(1)} R=${lr.right.toFixed(1)} vw=${vw}`);
            }
            if (ckbr && lr.right > ckbr.left && lr.left < ckbr.right && lr.bottom > ckbr.top && lr.top < ckbr.bottom) {
              issues.push(`cookie link overlaps .ck__b: "${label}"`);
            }
          }
          if (checkHero) {
            const heroBtns = [...document.querySelectorAll('.hero__cta .btn')];
            if (heroBtns.length === 0) {
              issues.push('missing .hero__cta .btn');
            } else {
              const primary = heroBtns[0].getBoundingClientRect();
              if (primary.top < 0 || primary.bottom > vh) {
                issues.push(`hero primary CTA outside initial viewport: top=${primary.top.toFixed(1)} bottom=${primary.bottom.toFixed(1)} vh=${vh}`);
              }
              for (const btn of heroBtns) {
                const br = btn.getBoundingClientRect();
                const overlaps = br.bottom > ckr.top && br.top < ckr.bottom && br.right > ckr.left && br.left < ckr.right;
                if (overlaps) {
                  issues.push(`cookie banner obscures hero CTA "${btn.textContent.trim().slice(0, 30)}" (btn bottom=${br.bottom.toFixed(1)} > ck top=${ckr.top.toFixed(1)})`);
                }
              }
            }
          }
        }
        return { hasCk: !!ck, issues };
      }, { vw: vp.width, vh: vp.height, checkHero: isHome && vp.height >= 800 && vp.width <= 760 });

      // Force layout of content-visibility:auto closing blocks by scrolling to the bottom.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

      const report = await page.evaluate((vw) => {
        const sw = document.documentElement.scrollWidth;
        const dir = document.documentElement.dir || 'ltr';
        const waCount = document.querySelectorAll('.btn--wa').length;
        const issues = [];
        // Closing CTA headings must stay strictly inside their purple card and viewport (UX-05).
        for (const h of document.querySelectorAll('.final h2, .doc__end h2')) {
          const r = h.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const label = h.textContent.trim().slice(0, 40);
          if (r.left < -0.5 || r.right > vw + 0.5) {
            issues.push(`closing h2 viewport overflow: "${label}" L=${r.left.toFixed(1)} R=${r.right.toFixed(1)} vw=${vw}`);
          }
          const card = h.closest('.final, .doc__end');
          if (card) {
            const cr = card.getBoundingClientRect();
            const ccs = getComputedStyle(card);
            const cInnerL = cr.left + parseFloat(ccs.paddingLeft) + parseFloat(ccs.borderLeftWidth);
            const cInnerR = cr.right - parseFloat(ccs.paddingRight) - parseFloat(ccs.borderRightWidth);
            if (r.left < cInnerL - 0.5 || r.right > cInnerR + 0.5) {
              issues.push(`closing h2 card overflow: "${label}" L=${r.left.toFixed(1)}..${r.right.toFixed(1)} card=${cInnerL.toFixed(1)}..${cInnerR.toFixed(1)}`);
            }
          }
          if (h.scrollWidth > h.clientWidth + 1) {
            issues.push(`closing h2 internal clip: "${label}" sw=${h.scrollWidth} cw=${h.clientWidth}`);
          }
        }
        const sel = '.btn--wa, .doc__end .btn, .doc__actions .btn, .cta-row .btn, .final .btn, .actions--wrap .btn';
        for (const el of document.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const label = el.textContent.trim().slice(0, 40);
          const p = el.parentElement;
          const pr = p.getBoundingClientRect();
          const pcs = getComputedStyle(p);
          const pInnerL = pr.left + parseFloat(pcs.paddingLeft) + parseFloat(pcs.borderLeftWidth);
          const pInnerR = pr.right - parseFloat(pcs.paddingRight) - parseFloat(pcs.borderRightWidth);
          if (r.left < -0.5 || r.right > vw + 0.5) {
            issues.push(`viewport overflow: "${label}" L=${r.left.toFixed(1)} R=${r.right.toFixed(1)} vw=${vw}`);
          }
          if (r.left < pInnerL - 0.5 || r.right > pInnerR + 0.5) {
            issues.push(`parent overflow: "${label}" L=${r.left.toFixed(1)}..${r.right.toFixed(1)} parent=${pInnerL.toFixed(1)}..${pInnerR.toFixed(1)}`);
          }
          const card = el.closest('.final, .doc__end, .form');
          if (card) {
            const cr = card.getBoundingClientRect();
            const ccs = getComputedStyle(card);
            const cInnerL = cr.left + parseFloat(ccs.paddingLeft) + parseFloat(ccs.borderLeftWidth);
            const cInnerR = cr.right - parseFloat(ccs.paddingRight) - parseFloat(ccs.borderRightWidth);
            if (r.left < cInnerL - 0.5 || r.right > cInnerR + 0.5) {
              issues.push(`card overflow: "${label}" L=${r.left.toFixed(1)}..${r.right.toFixed(1)} card=${cInnerL.toFixed(1)}..${cInnerR.toFixed(1)}`);
            }
          }
          if (el.scrollWidth > el.clientWidth + 1) {
            issues.push(`internal clip: "${label}" sw=${el.scrollWidth} cw=${el.clientWidth}`);
          }
          if ((el.classList.contains('btn--wa') || el.classList.contains('btn--lg')) && r.height < 44) {
            issues.push(`tap height < 44: "${label}" H=${r.height.toFixed(1)}`);
          }
          if (el.classList.contains('btn--wa')) {
            const ico = el.querySelector('.wa-ico');
            if (!ico) {
              issues.push(`missing .wa-ico: "${label}"`);
            } else {
              const ir = ico.getBoundingClientRect();
              if (ir.width < 19.5 || ir.height < 19.5) {
                issues.push(`squished .wa-ico: "${label}" ${ir.width.toFixed(1)}x${ir.height.toFixed(1)}`);
              }
              if (ir.left < r.left - 0.5 || ir.right > r.right + 0.5 || ir.top < r.top - 0.5 || ir.bottom > r.bottom + 0.5) {
                issues.push(`clipped .wa-ico: "${label}"`);
              }
            }
            if (vw >= 1440 && r.height > 60) {
              issues.push(`unexpected desktop wrap: "${label}" H=${r.height.toFixed(1)}`);
            }
          }
        }
        if (vw <= 760) {
          for (const m of document.querySelectorAll('.ck__m')) {
            const mr = m.getBoundingClientRect();
            if (mr.width === 0 && mr.height === 0) continue;
            if (mr.height < 44) {
              issues.push(`.ck__m height < 44: "${m.textContent.trim()}" H=${mr.height.toFixed(1)}`);
            }
          }
        }
        return { sw, dir, waCount, issues };
      }, vp.width);

      page.off('pageerror', onErr);
      const tag = `${vp.name} ${target.path}`;
      check(`${tag}: dir=${target.dir}`, report.dir === target.dir, report.dir);
      check(`${tag}: scrollWidth <= ${vp.width}`, report.sw <= vp.width, `scrollWidth=${report.sw}`);
      if (target.hasWa) check(`${tag}: has .btn--wa`, report.waCount > 0, `count=${report.waCount}`);
      if (vp.width <= 760) check(`${tag}: mobile cookie banner & hero CTA fit cleanly`, topReport.issues.length === 0, topReport.issues.join(' ; '));
      check(`${tag}: CTA & WhatsApp buttons fit cleanly`, report.issues.length === 0, report.issues.join(' ; '));
      check(`${tag}: no pageerror`, errors.length === 0, errors.join(' | '));
    }
    await ctx.close();
  }));
} finally {
  await browser.close();
  site.close();
}

if (failures.length) {
  console.log(failures.join('\n'));
  console.log(`\nFAILED (${failed} failed, ${passed} passed)`);
  process.exit(1);
}
console.log(`ALL PASSED (${passed} checks across ${PAGES.length} pages x ${VIEWPORTS.length} viewports)`);
