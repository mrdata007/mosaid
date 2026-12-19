// Shared helpers for the tutorial recordings: a visible cursor, a French caption bar, slow human-paced actions,
// a problem log (the walk-through is also a test) and the MP4 conversion. Host-agnostic: BASE_URL, STORAGE_STATE.
import { chromium, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const BASE_URL = (process.env.BASE_URL ?? 'http://127.0.0.1:4292').replace(/\/$/, '');
export const OUT_DIR = process.env.TUTORIALS_OUT ?? 'C:\\dev\\mosaid-tutorials';
const SLOW = Number(process.env.TUTO_SLOW ?? 1); // 1 = human pace; 0.3 for a quick dry run
const PIN = '482913'; // local throw-away stack only
const LOCAL_STATE = process.env.MOSAID_E2E_STATE ?? 'mosaid-tuto-e2e.json';
const LOCAL_SESSION = join(tmpdir(), 'mosaid-tuto-session.json');

export type Severity = 'S1' | 'S2' | 'S3' | 'S4';
export interface Finding { module: string; step: string; severity: Severity; what: string; shot?: string; url?: string }

const INIT = () => {
  const css = `#__cur{position:fixed;z-index:2147483647;width:18px;height:18px;margin:-4px 0 0 -4px;border-radius:50%;background:rgba(239,68,68,.85);border:2px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.35);pointer-events:none}
#__cur.d{transform:scale(.6);background:rgba(37,99,235,.9)}
#__cap{position:fixed;z-index:2147483646;left:50%;bottom:14px;transform:translateX(-50%);max-width:80%;padding:10px 22px;border-radius:12px;background:rgba(17,24,39,.92);color:#fff;font:600 19px/1.3 system-ui,sans-serif;pointer-events:none;box-shadow:0 4px 18px rgba(0,0,0,.35)}`;
  let text = '';
  const mount = () => {
    if (document.getElementById('__cur') || !document.body) return;
    const st = document.createElement('style'); st.textContent = css; document.documentElement.appendChild(st);
    const c = document.createElement('div'); c.id = '__cur'; c.style.left = '-50px'; c.style.top = '-50px'; document.body.appendChild(c);
    const cap = document.createElement('div'); cap.id = '__cap'; cap.style.display = text ? 'block' : 'none'; cap.textContent = text; document.body.appendChild(cap);
  };
  const w = window as unknown as { __caption: (t: string) => void; __pos: [number, number] };
  w.__pos = [-50, -50];
  w.__caption = (t) => { text = t; const cap = document.getElementById('__cap'); if (cap) { cap.textContent = t; cap.style.display = t ? 'block' : 'none'; } };
  addEventListener('mousemove', (e) => { w.__pos = [e.clientX, e.clientY]; const c = document.getElementById('__cur'); if (c) { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; } }, true);
  addEventListener('mousedown', () => document.getElementById('__cur')?.classList.add('d'), true);
  addEventListener('mouseup', () => document.getElementById('__cur')?.classList.remove('d'), true);
  setInterval(() => { mount(); const c = document.getElementById('__cur'); if (c) { c.style.left = w.__pos[0] + 'px'; c.style.top = w.__pos[1] + 'px'; } }, 250);
  mount();
};

/** Local stack only: enrol the seeded owner once (single-use link) and keep the session in a temp file. */
async function localSession(): Promise<string> {
  if (existsSync(LOCAL_SESSION)) return LOCAL_SESSION;
  const state = JSON.parse(readFileSync(join(tmpdir(), LOCAL_STATE), 'utf8')) as { webCode: string };
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({ locale: 'fr-FR' });
  const page = await ctx.newPage();
  await page.goto(`${BASE_URL}/enrol#c=${state.webCode}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await page.waitForFunction(() => /^[1-9]/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''), null, { timeout: 30_000 });
  await ctx.storageState({ path: LOCAL_SESSION });
  await browser.close();
  return LOCAL_SESSION;
}

export interface Tuto {
  page: Page;
  ctx: BrowserContext;
  module: string;
  pause(ms?: number): Promise<void>;
  caption(text: string): Promise<void>;
  goto(path: string): Promise<void>;
  /** Move the cursor to the element, then click. */
  click(target: Locator): Promise<void>;
  /** Click the field then type like a person. */
  type(target: Locator, text: string): Promise<void>;
  /** A captioned step; a failure is logged as a finding and the video goes on. */
  step(caption: string, fn: () => Promise<void>): Promise<boolean>;
  /** Look at the screen for the usual problems (raw keys, clipped text, wrong money format, error toasts). */
  scan(label: string): Promise<void>;
  note(severity: Severity, step: string, what: string): Promise<void>;
}

const RAW_KEY = '\\b[a-z][a-z0-9]*(?:[._][a-z0-9]+)+\\b';
const MONEY_BAD = '(?:\\d+\\.\\d{2}\\s?(?:DH|MAD)|\\b\\d{4,}(?:,\\d{2})?\\s?DH|\\bMAD\\s?\\d)';

export function tutorial(nn: string, module: string, title: string, body: (t: Tuto) => Promise<void>) {
  test(`${nn}-${module}: ${title}`, async () => {
    mkdirSync(join(OUT_DIR, 'shots'), { recursive: true });
    mkdirSync(join(OUT_DIR, 'raw'), { recursive: true });
    const storageState = process.env.STORAGE_STATE || (await localSession());
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 }, locale: 'fr-FR', timezoneId: 'Africa/Casablanca', colorScheme: 'light', bypassCSP: true,
      storageState, recordVideo: { dir: join(OUT_DIR, 'raw', `${nn}-${module}`), size: { width: 1280, height: 720 } },
    });
    ctx.setDefaultTimeout(10_000);
    ctx.setDefaultNavigationTimeout(20_000);
    await ctx.addInitScript(INIT);
    const page = await ctx.newPage();
    const started = Date.now();
    const steps: string[] = [];
    const findings: Finding[] = [];
    let current = 'début';
    let shotN = 0;
    const shot = async (tag: string) => {
      const f = join(OUT_DIR, 'shots', `${nn}-${module}-${String(++shotN).padStart(2, '0')}-${tag.replace(/[^a-z0-9]+/gi, '-').slice(0, 30)}.png`);
      await page.screenshot({ path: f }).catch(() => undefined);
      return f;
    };
    const note = async (severity: Severity, step: string, what: string) => {
      if (findings.some((f) => f.what === what)) return;
      findings.push({ module, step, severity, what, shot: await shot(severity), url: page.url().replace(BASE_URL, '') });
    };
    page.on('pageerror', (e) => void note('S1', current, `Erreur JavaScript : ${e.message.slice(0, 200)}`));
    page.on('response', (r) => {
      const s = r.status();
      if (s >= 400 && r.url().startsWith(BASE_URL) && !/\/(manifest|favicon|sw\.js)/.test(r.url()))
        void note(s >= 500 ? 'S1' : 'S3', current, `Réponse ${s} sur ${r.request().method()} ${r.url().replace(BASE_URL, '').split('?')[0]}`);
    });
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) void note('S3', current, `Console : ${m.text().slice(0, 200)}`); });

    const pace = (ms: number) => page.waitForTimeout(Math.round(ms * SLOW));
    const t: Tuto = {
      page, ctx, module,
      pause: (ms = 1600) => pace(ms),
      caption: async (text) => {
        current = text || current; if (text) steps.push(text);
        await page.evaluate((x) => (window as unknown as { __caption?: (s: string) => void }).__caption?.(x), text).catch(() => undefined);
        await pace(700);
      },
      goto: async (path) => {
        await page.goto(path.startsWith('http') ? path : BASE_URL + path);
        await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
        await page.evaluate(() => document.fonts.ready).catch(() => undefined);
        await pace(800);
      },
      click: async (target) => {
        await target.first().scrollIntoViewIfNeeded({ timeout: 8000 });
        const b = await target.first().boundingBox();
        if (b) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 18 });
        await pace(350);
        await target.first().click({ timeout: 10_000 });
        await pace(450);
      },
      type: async (target, text) => {
        await t.click(target);
        await page.keyboard.press('Control+A');
        await page.keyboard.type(text, { delay: 45 * SLOW });
        await pace(300);
      },
      step: async (caption, fn) => {
        await t.caption(caption);
        try { await fn(); await t.scan(caption); await pace(1500); return true; }
        catch (e) {
          await note('S2', caption, `Étape impossible : ${String((e as Error).message).split('\n')[0]!.slice(0, 220)}`);
          await page.keyboard.press('Escape').catch(() => undefined);
          return false;
        }
      },
      scan: async (label) => {
        const found = await page.evaluate(({ rawSrc, moneySrc }) => {
          const out: string[] = [];
          const raw = new RegExp(rawSrc, 'g'); const money = new RegExp(moneySrc);
          const body = document.body.innerText || '';
          const keys = new Set<string>();
          for (const m of body.matchAll(raw)) if (!/^www\.|\.(ma|com|fr|pdf|png|jpg|csv|xlsx)$|^\d/.test(m[0]) && /[a-z]{3}[._][a-z]{3}/.test(m[0])) keys.add(m[0]);
          if (keys.size) out.push('Texte technique visible : ' + [...keys].slice(0, 5).join(', '));
          const mm = body.split('\n').find((l) => money.test(l));
          if (mm) out.push('Format d’argent à vérifier : « ' + mm.trim().slice(0, 80) + ' »');
          const toast = [...document.querySelectorAll('[role="alert"],.o-toast,[class*="toast"]')].map((e) => (e as HTMLElement).innerText.trim()).find((x) => /erreur|échec|impossible|invalide|refus|n’a pas pu|failed/i.test(x));
          if (toast) out.push('Message d’erreur affiché : « ' + toast.slice(0, 120) + ' »');
          const vw = innerWidth; let clipped = 0; let sample = '';
          for (const el of document.querySelectorAll<HTMLElement>('button,a,th,td,label,h1,h2,h3,[role="tab"],[role="menuitem"]')) {
            const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
            const cs = getComputedStyle(el); if (cs.visibility === 'hidden') continue;
            if (el.closest('aside, header, [class*="navbar"], [class*="topbar"], [class*="user-chip"]')) continue;
            if (r.right > vw + 1 && r.left < vw) { clipped++; sample ||= el.innerText.trim().slice(0, 40); continue; }
            if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && el.clientWidth > 0 && el.innerText.trim()) { clipped++; sample ||= el.innerText.trim().slice(0, 40); }
          }
          if (clipped) out.push(`Texte coupé ou qui dépasse (${clipped}) : « ${sample} »`);
          if (document.documentElement.scrollWidth > vw + 2) out.push('La page déborde à droite (défilement horizontal)');
          return out;
        }, { rawSrc: RAW_KEY, moneySrc: MONEY_BAD });
        for (const f of found) await note(/erreur/.test(f) ? 'S2' : 'S3', label, f);
      },
      note,
    };

    try {
      await body(t);
      await t.caption('');
      await pace(1200);
    } finally {
      const video = page.video();
      await ctx.close();
      await browser.close();
      const webm = video ? await video.path() : '';
      if (webm && existsSync(webm)) {
        const mp4 = join(OUT_DIR, `${nn}-${module}.mp4`);
        const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-vf', 'scale=1280:720,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
        if (r.status !== 0) process.exitCode = 1; // ffmpeg printed why
      }
      writeFileSync(join(OUT_DIR, 'raw', `${nn}-${module}.json`), JSON.stringify({ nn, module, title, steps, findings, seconds: Math.round((Date.now() - started) / 1000) }, null, 1));
      appendFileSync(join(OUT_DIR, 'raw', 'log.txt'), `${nn}-${module} ${findings.length} findings\n`);
    }
  });
}
