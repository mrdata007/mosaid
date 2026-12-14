// Verifies landing/inscription/ (FR + AR) at 360px width:
// - renders both OFF-switch fallback (demo link) and ON form (when /v1/public/signup/status answers 200)
// - zero horizontal scroll (scrollWidth <= 360)
// - no CNDP / certification wording, Western digits only
// - 1522: no aiData -> "Données et IA" box hidden and not sent; aiData -> box shown in the page's language, unticked,
//   >= 44px touch target, full text opens on the page, POST carries the exact version / lang / sha256
// - 1523: the box is OPTIONAL: not required, marked « (facultatif) » / « (اختياري) », an unticked submit goes through
//   with none of the four ia_* fields
// - 1523: the body's small markdown is rendered (##, -, >, **bold** as h3 / li / blockquote / strong built as DOM
//   nodes): no literal ** or leading "- " visible, HTML inside a body stays inert text, FR + AR/RTL
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const landingDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
let chromium;
try {
  const req = createRequire(new URL('../../web/package.json', import.meta.url));
  ({ chromium } = req('@playwright/test'));
} catch {
  const req = createRequire('C:/dev/moussaid/web/package.json');
  ({ chromium } = req('@playwright/test'));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

const staticSrv = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel.endsWith('/')) rel += 'index.html';
  const filePath = join(landingDir, rel);
  try {
    const buf = readFileSync(filePath);
    // Same rule as production (deploy/caddy/Caddyfile): no inline style, so a page-level <style> would be blocked (#472).
    const csp = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src *; form-action *";
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream', 'content-security-policy': csp });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

await new Promise((r) => staticSrv.listen(0, '127.0.0.1', r));
const port = staticSrv.address().port;
const base = `http://127.0.0.1:${port}`;

const AI_TEXT = (lang, sha) => ({
  title: lang === 'ar' ? 'المعطيات والذكاء الاصطناعي' : 'Données et IA',
  summary: lang === 'ar' ? 'ملخص النص.' : 'Résumé du texte.',
  checkbox: lang === 'ar' ? 'أوافق على نص المعطيات والذكاء الاصطناعي.' : 'J’accepte le texte Données et IA.',
  popup: lang === 'ar' ? 'تفعيل المساعد؟' : 'Activer l’assistant IA ?',
  body: lang === 'ar'
    ? '## ما يفعله المساعد\n\n**باختصار:** نص تجريبي.\n\n- **كيف يعمل:** ترسل رسائلك.\n- نقطة ثانية <b>pas du HTML</b>\n\n> اقتباس مهم\n\n<script>window.__pwned = 1</script> <img src=x onerror="window.__pwned = 2">\nligne 2'
    : '## Ce que fait Mosaid IA\n\n**En bref :** texte d’essai.\n\n- **Comment ça fonctionne :** vos messages partent.\n- Deuxième point <b>pas du HTML</b>\n\n> Citation importante\n\n<script>window.__pwned = 1</script> <img src=x onerror="window.__pwned = 2">\nligne 2',
  sha256: sha.repeat(64),
});
const AI_DATA = { version: 3, draft: true, fr: AI_TEXT('fr', 'a'), ar: AI_TEXT('ar', 'b') };

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
const results = [];
let failed = false;

function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed = true;
}

try {
  for (const [label, path, dir] of [
    ['FR', '/inscription/', 'ltr'],
    ['AR', '/inscription/ar.html', 'rtl'],
  ]) {
    // 1) OFF switch state (status returns 404)
    const ctxOff = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const pOff = await ctxOff.newPage();
    await pOff.route('**/v1/public/signup/status', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"code":"not_found"}' }));
    await pOff.goto(`${base}${path}`, { waitUntil: 'networkidle' });
    const offCheck = await pOff.evaluate(() => ({
      dir: document.documentElement.dir,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      offVisible: !document.getElementById('signup-off').hidden,
      formHidden: document.getElementById('signup-form').hidden,
      formDisplay: getComputedStyle(document.getElementById('signup-form')).display,
      formOffsetParent: document.getElementById('signup-form').offsetParent,
      formRectH: document.getElementById('signup-form').getBoundingClientRect().height,
      demoVisible: document.getElementById('signup-off').offsetParent !== null,
      text: document.body.innerText,
    }));
    check(`${label} OFF: dir=${dir}`, offCheck.dir === dir, offCheck.dir);
    check(`${label} OFF: shows demo fallback & hides form`, offCheck.offVisible && offCheck.formHidden);
    check(`${label} OFF: form really not rendered (display none, no box, no offsetParent)`, offCheck.formDisplay === 'none' && offCheck.formOffsetParent === null && offCheck.formRectH === 0, offCheck.formDisplay);
    check(`${label} OFF: demo-request block is visible`, offCheck.demoVisible);
    check(`${label} OFF: 360px no horizontal scroll`, offCheck.scrollWidth <= 360, `scrollWidth=${offCheck.scrollWidth}`);
    await ctxOff.close();

    // 2) ON state (status returns 200 { enabled: true })
    const ctxOn = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const pOn = await ctxOn.newPage();
    await pOn.route('**/v1/public/signup/status', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"enabled":true,"aiData":null}' }));
    await pOn.goto(`${base}${path}`, { waitUntil: 'networkidle' });
    await pOn.waitForSelector('#signup-form:not([hidden])');
    const onCheck = await pOn.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      offHidden: document.getElementById('signup-off').hidden,
      formVisible: !document.getElementById('signup-form').hidden,
      formDisplay: getComputedStyle(document.getElementById('signup-form')).display,
      formOffsetParent: document.getElementById('signup-form').offsetParent !== null,
      offDisplay: getComputedStyle(document.getElementById('signup-off')).display,
      text: document.body.innerText,
      hasArabicIndicDigits: /[٠-٩۰-۹]/.test(document.body.innerText),
      hasForbiddenWords: /\b(cndp|certifi[ée]|certif|homologu)\b/i.test(document.body.innerText),
      fieldsCount: document.querySelectorAll('#signup-form input, #signup-form select').length,
    }));
    check(`${label} ON: shows signup form & hides fallback`, onCheck.formVisible && onCheck.offHidden, `fields=${onCheck.fieldsCount}`);
    check(`${label} ON: form rendered (display not none, offsetParent set), demo block display none`, onCheck.formDisplay !== 'none' && onCheck.formOffsetParent && onCheck.offDisplay === 'none', onCheck.formDisplay);
    check(`${label} ON: 360px no horizontal scroll`, onCheck.scrollWidth <= 360, `scrollWidth=${onCheck.scrollWidth}`);
    check(`${label} ON: Western digits only`, !onCheck.hasArabicIndicDigits);
    check(`${label} ON: no CNDP / certification words`, !onCheck.hasForbiddenWords);
    check(`${label} ON, no text: "Données et IA" box hidden`, await pOn.evaluate(() => document.getElementById('ia-block').hidden));
    await ctxOn.close();

    // 3) ON with a published "Données et IA" text (1522)
    const lang = dir === 'rtl' ? 'ar' : 'fr';
    const ctxIa = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const pIa = await ctxIa.newPage();
    await pIa.route('**/v1/public/signup/status', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true, aiData: AI_DATA }) }));
    let posted = null;
    await pIa.route('**/v1/public/signup', (route) => {
      posted = new URLSearchParams(route.request().postData() || '');
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"status":"pending"}' });
    });
    await pIa.goto(`${base}${path}`, { waitUntil: 'networkidle' });
    await pIa.waitForSelector('#ia-block:not([hidden])');
    const ia = await pIa.evaluate(() => {
      const box = document.getElementById('s-ia');
      const lbl = box.closest('label').getBoundingClientRect();
      const more = document.getElementById('ia-more').getBoundingClientRect();
      return {
        checked: box.checked,
        required: box.required,
        label: document.getElementById('ia-checkbox').textContent,
        boxLabel: box.closest('label').textContent.replace(/\s+/g, ' ').trim(),
        optVisible: (() => { const o = box.closest('label').querySelector('.signup-ia__opt'); return !!o && o.offsetParent !== null; })(),
        labelH: lbl.height,
        moreH: more.height,
        textHidden: document.getElementById('ia-text').hidden,
      };
    });
    check(`${label} IA: box shown, unticked, NOT required (1523), in the page's language`, !ia.checked && !ia.required && ia.label === AI_DATA[lang].checkbox, ia.label);
    const optWord = lang === 'ar' ? '(اختياري)' : '(facultatif)';
    check(`${label} IA: box marked optional ${optWord} next to its label`, ia.optVisible && ia.boxLabel === `${AI_DATA[lang].checkbox} ${optWord}`, ia.boxLabel);
    check(`${label} IA: touch targets >= 44px (box label, "read" button)`, ia.labelH >= 44 && ia.moreH >= 44, `label=${ia.labelH} more=${ia.moreH}`);
    check(`${label} IA: full text closed by default`, ia.textHidden);
    await pIa.click('#ia-more');
    const opened = await pIa.evaluate(() => ({
      hidden: document.getElementById('ia-text').hidden,
      expanded: document.getElementById('ia-more').getAttribute('aria-expanded'),
      text: document.getElementById('ia-block').innerText,
      scrollWidth: document.documentElement.scrollWidth,
      bodyHtml: document.getElementById('ia-body').innerHTML,
    }));
    const t = AI_DATA[lang];
    check(`${label} IA: "read" opens every hashed part on the page`, !opened.hidden && opened.expanded === 'true'
      && [t.title, t.summary, t.checkbox, t.popup, 'ligne 2'].every((x) => opened.text.includes(x)));
    check(`${label} IA: text is set as text, never as HTML`, !opened.bodyHtml.includes('<b>') && opened.bodyHtml.includes('&lt;b&gt;'));
    const md = await pIa.evaluate(() => {
      const body = document.getElementById('ia-body');
      const ul = body.querySelector('ul');
      return {
        text: body.innerText,
        h3: [...body.querySelectorAll('h3')].map((e) => e.textContent),
        strong: [...body.querySelectorAll('strong')].map((e) => e.textContent),
        li: [...body.querySelectorAll('ul > li')].map((e) => e.textContent),
        quote: [...body.querySelectorAll('blockquote')].map((e) => e.textContent),
        liMarker: ul ? getComputedStyle(ul).listStyleType : '',
        ulDir: ul ? getComputedStyle(ul).direction : '',
        bodyDir: getComputedStyle(body).direction,
        unsafe: body.querySelectorAll('script, img, b, [onerror]').length,
        pwned: window.__pwned === undefined ? null : window.__pwned,
      };
    });
    check(`${label} MD: no literal ** / leading "- " / "## " / "> " visible in the rendered text`,
      !md.text.includes('**') && !/^\s*-\s/m.test(md.text) && !/^\s*##\s/m.test(md.text) && !/^\s*>\s/m.test(md.text),
      md.text.slice(0, 60).replace(/\n/g, ' | '));
    check(`${label} MD: heading, bold, list items and quote are real elements`, md.h3.length === 1 && md.strong.length === 2
      && md.li.length === 2 && md.li[0].startsWith(md.strong[1]) && md.quote.length === 1 && md.liMarker === 'disc',
      `h3=${md.h3.length} strong=${md.strong.length} li=${md.li.length} quote=${md.quote.length} marker=${md.liMarker}`);
    check(`${label} MD: <script> / <img onerror> / <b> inside a body stay inert text`, md.unsafe === 0 && md.pwned === null
      && md.text.includes('<script>window.__pwned = 1</script>') && md.text.includes('<img src=x onerror=') && md.li[1].includes('<b>pas du HTML</b>'),
      `unsafe=${md.unsafe} pwned=${md.pwned}`);
    check(`${label} MD: direction follows the page (${dir})`, md.bodyDir === dir && md.ulDir === dir, `${md.bodyDir}/${md.ulDir}`);
    check(`${label} IA: draft label shown for a draft text`, await pIa.evaluate(() => !document.getElementById('ia-draft').hidden));
    check(`${label} IA: 360px no horizontal scroll with the text open`, opened.scrollWidth <= 360, `scrollWidth=${opened.scrollWidth}`);
    check(`${label} IA: no CNDP / certification words`, !/\b(cndp|certifi[ée]|certif|homologu)\b/i.test(opened.text));

    const fill = async () => {
      await pIa.fill('#s-entreprise', 'Atlas Travaux SARL');
      await pIa.fill('#s-ice', '001535275000040');
      await pIa.selectOption('#s-metier', 'btp');
      await pIa.fill('#s-ville', 'Rabat');
      await pIa.fill('#s-nom', 'Karim Benali');
      await pIa.fill('#s-email', 'karim@atlas.ma');
      await pIa.fill('#s-tel', '0612345678');
      await pIa.check('#s-cgu');
    };
    await fill();
    await pIa.click('#signup-submit');
    await pIa.waitForFunction(() => document.getElementById('signup-msg').textContent.length > 20);
    const unticked = await pIa.evaluate(() => ({
      err: document.getElementById('err-ia_donnees').textContent,
      msg: document.getElementById('signup-msg').textContent,
    }));
    check(`${label} IA (1523): unticked submit goes through, no error, none of the ia_* fields sent`, posted !== null
      && unticked.err === '' && ['ia_donnees', 'ia_version', 'ia_langue', 'ia_sha256'].every((k) => !posted.has(k))
      && posted.get('cgu') === 'oui', unticked.msg.slice(0, 40));
    posted = null;
    await fill();
    await pIa.click('#s-ia');
    await pIa.click('#signup-submit');
    await pIa.waitForFunction(() => document.getElementById('signup-msg').textContent.length > 20);
    check(`${label} IA: POST carries the box and the exact text`, posted !== null && posted.get('ia_donnees') === 'oui'
      && posted.get('ia_version') === String(AI_DATA.version) && posted.get('ia_langue') === lang && posted.get('ia_sha256') === t.sha256,
      posted ? `${posted.get('ia_version')}/${posted.get('ia_langue')}` : 'no post');
    await ctxIa.close();
  }
} finally {
  await browser.close();
  await new Promise((r) => staticSrv.close(() => r()));
}

for (const line of results) console.log(line);
if (failed) process.exit(1);
