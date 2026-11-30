// Measure phone load speed (375x812, Slow 4G, 4x CPU, cold cache, median of 3 runs)
// against the built production bundle (vite preview) + local Fastify API.
//
// Usage:
//   node web/tools/measure-speed.mjs [--seed-json .speed-seed.json] [--out .speed-measure.json]
//
// By default starts local Fastify API on 127.0.0.1:18080 and `vite preview` on 127.0.0.1:14173
// (proxying /v1 via MOSAID_API_TARGET), enrols the seeded browser device, sets/verifies PIN, and
// runs 3 cold-cache iterations per screen. Each screen is compared with the 2,000 ms target.
// XFAIL records a known slow screen. An unexpected pass or a new failure exits nonzero; setup and page errors fail normally.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { PHONE_READY_TARGET_MS, phoneReadiness } from './phone-readiness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '..');
const ROOT_DIR = resolve(WEB_DIR, '..');

const args = process.argv.slice(2);
const argVal = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolvePort(port));
    });
    s.on('error', rejectPort);
  });
}

const SEED_JSON_PATH = resolve(ROOT_DIR, argVal('--seed-json', '.speed-seed.json'));
const OUT_JSON_PATH = argVal('--out', '');
const API_PORT = process.env.MEASURE_API_PORT ? Number(process.env.MEASURE_API_PORT) : await freePort();
const WEB_PORT = process.env.MEASURE_WEB_PORT ? Number(process.env.MEASURE_WEB_PORT) : await freePort();
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const DB_URL = process.env.DATABASE_URL ?? 'postgres://erp_api:dev@127.0.0.1:55435/erp';
const ITERATIONS = Number(process.env.MEASURE_ITERS ?? 3);
if (!Number.isSafeInteger(ITERATIONS) || ITERATIONS < 1) throw new Error('MEASURE_ITERS must be a positive integer');

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function waitForHttp(url, timeoutMs = 180_000, proc = null) {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  let exitCode = null;
  if (proc) {
    proc.once('exit', (c) => {
      exited = true;
      exitCode = c;
    });
  }
  while (Date.now() < deadline) {
    if (exited) throw new Error(`Process exited (${exitCode}) before ${url} became ready`);
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function startApi(filesDir, serverTimings, bundlePath) {
  const esbuildUrl = pathToFileURL(resolve(ROOT_DIR, 'api', 'node_modules', 'esbuild', 'lib', 'main.js')).href;
  const { build } = await import(esbuildUrl);
  const contractEntry = resolve(ROOT_DIR, 'contract', 'src', 'index.ts');
  await build({
    entryPoints: [resolve(ROOT_DIR, 'api', 'src', 'main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: bundlePath,
    alias: { '@erp/contract': contractEntry },
    plugins: [
      {
        name: 'external-api-deps',
        setup(b) {
          b.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === 'entry-point' || /^[A-Za-z]:[\\/]/.test(args.path) || args.path === '@erp/contract' || args.path.startsWith('node:')) return null;
            if (args.path === 'yaml') {
              return { path: pathToFileURL(resolve(ROOT_DIR, 'knowledge', 'node_modules', 'yaml', 'dist', 'index.js')).href, external: true };
            }
            return { path: args.path, external: true };
          });
        },
      },
    ],
  });
  const env = {
    ...process.env,
    DATABASE_URL: DB_URL,
    HOST: '127.0.0.1',
    PORT: String(API_PORT),
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'false',
    WEB_ORIGINS: WEB_ORIGIN,
    PIN_PEPPER: process.env.PIN_PEPPER ?? randomBytes(32).toString('hex'),
    FILES_MASTER_KEY: process.env.FILES_MASTER_KEY ?? randomBytes(32).toString('base64'),
    FILES_MASTER_KEY_ID: 'spd1',
    FILES_DIR: filesDir,
    LOG_LEVEL: 'info',
    OP_IP_MAX_PER_MIN: '5000',
    AUTH_IP_MAX_PER_MIN: '5000',
    AUTH_DEVICE_MAX_PER_MIN: '5000',
    ENROL_IP_MAX_PER_MIN: '5000',
  };
  const child = spawn(process.execPath, [bundlePath], {
    cwd: resolve(ROOT_DIR, 'api'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const reqUrls = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.reqId && obj.req?.url) reqUrls.set(obj.reqId, { method: obj.req.method, url: obj.req.url });
        if (obj.reqId && typeof obj.responseTime === 'number') {
          const info = reqUrls.get(obj.reqId);
          if (info) {
            serverTimings.push({ url: info.url, status: obj.res?.statusCode ?? 0, serverMs: obj.responseTime, at: Date.now() });
            reqUrls.delete(obj.reqId);
          }
        }
      } catch {
        // ignore non-json log
      }
    }
  });
  let errLog = '';
  child.stderr.on('data', (c) => {
    errLog += c.toString('utf8');
  });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) console.error(`API exited (${code}): ${errLog}`);
  });
  return child;
}

function startPreview() {
  const viteBin = resolve(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'], {
    cwd: WEB_DIR,
    env: { ...process.env, MOSAID_API_TARGET: API_ORIGIN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errLog = '';
  child.stderr.on('data', (c) => {
    errLog += c.toString('utf8');
  });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) console.error(`vite preview exited (${code}): ${errLog}`);
  });
  return child;
}

function parseSetCookies(res) {
  const out = {};
  const headers = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const h of headers) {
    const semi = h.indexOf(';');
    const kv = semi >= 0 ? h.slice(0, semi) : h;
    const eq = kv.indexOf('=');
    if (eq > 0) out[kv.slice(0, eq).trim()] = kv.slice(eq + 1).trim();
  }
  return out;
}

async function obtainCookies(enrolCode, pin) {
  const headers = { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1', Origin: WEB_ORIGIN };
  const enrolRes = await fetch(`${WEB_ORIGIN}/v1/web/enrol`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ code: enrolCode }),
  });
  if (!enrolRes.ok) throw new Error(`enrol failed: ${enrolRes.status} ${await enrolRes.text()}`);
  const enrolBody = await enrolRes.json();
  const cookies = parseSetCookies(enrolRes);
  if (!cookies.mo_dev) throw new Error('missing mo_dev cookie from /v1/web/enrol');

  if (enrolBody.needsPin) {
    const pinRes = await fetch(`${WEB_ORIGIN}/v1/web/pin`, {
      method: 'POST',
      headers: { ...headers, Cookie: `mo_dev=${cookies.mo_dev}` },
      body: JSON.stringify({ pin }),
    });
    if (!pinRes.ok) throw new Error(`pin set failed: ${pinRes.status} ${await pinRes.text()}`);
  }

  const loginRes = await fetch(`${WEB_ORIGIN}/v1/web/login`, {
    method: 'POST',
    headers: { ...headers, Cookie: `mo_dev=${cookies.mo_dev}` },
    body: JSON.stringify({ pin }),
  });
  if (!loginRes.ok) throw new Error(`login failed: ${loginRes.status} ${await loginRes.text()}`);
  const loginCookies = parseSetCookies(loginRes);
  return { moDev: loginCookies.mo_dev ?? cookies.mo_dev, moSess: loginCookies.mo_sess };
}

// #141 tracks these four cold-phone screens. Remove a screen’s marker once its median meets the target.
const SCREENS = [
  {
    id: 'login',
    expectedFailure: true,
    label: 'Phone login',
    path: '/',
    signedIn: false,
    waitReady: async (page) => {
      await page.locator('.mo-auth__pin').waitFor({ state: 'visible', timeout: 30_000 });
    },
  },
  {
    id: 'accueil',
    expectedFailure: true,
    label: 'Accueil (phone)',
    path: '/a/accueil/accueil',
    signedIn: true,
    waitReady: async (page) => {
      await page.locator('.o-accueil__tile').first().waitFor({ state: 'visible', timeout: 30_000 });
    },
  },
  {
    id: 'reassort',
    expectedFailure: true,
    label: 'Inventaire > Réassort',
    path: '/a/inventaire/reassort',
    signedIn: true,
    waitReady: async (page) => {
      await page.locator('.o-list-view tbody tr').first().waitFor({ state: 'visible', timeout: 30_000 });
    },
  },
  {
    id: 'demandes',
    expectedFailure: true,
    label: 'Achats > Demandes',
    path: '/a/achats/demandes',
    signedIn: true,
    waitReady: async (page) => {
      await page.waitForFunction(
        () => {
          const kpis = document.querySelector('.o-po-kpis');
          const empty = document.querySelector('.o-list-empty');
          if (!kpis || !empty) return false;
          const kStyle = getComputedStyle(kpis);
          const eStyle = getComputedStyle(empty);
          if (kStyle.display === 'none' || kStyle.visibility === 'hidden' || eStyle.display === 'none' || eStyle.visibility === 'hidden') return false;
          const nums = [...kpis.querySelectorAll('.o-po-kpis__n, .o-po-kpis__value')];
          if (nums.length === 0) return false;
          return nums.every((el) => !el.textContent?.includes('…'));
        },
        null,
        { timeout: 30_000 },
      );
    },
  },
];

async function measureScreen(browser, screen, cookies, serverTimings) {
  const runs = [];
  for (let iter = 1; iter <= ITERATIONS; iter++) {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      locale: 'fr-FR',
      timezoneId: 'Africa/Casablanca',
    });
    const cookieList = [
      { name: 'mo_dev', value: cookies.moDev, url: WEB_ORIGIN, httpOnly: true, sameSite: 'Strict' },
      ...(screen.signedIn ? [{ name: 'mo_sess', value: cookies.moSess, url: WEB_ORIGIN, httpOnly: true, sameSite: 'Strict' }] : []),
    ];
    await context.addCookies(cookieList);

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (res) => {
      if (res.url().startsWith(WEB_ORIGIN + '/v1/') && res.status() >= 400) {
        pageErrors.push(res.status() + ' ' + new URL(res.url()).pathname);
      }
    });
    page.on('requestfailed', (req) => {
      if (req.url().startsWith(WEB_ORIGIN + '/v1/')) pageErrors.push('Request failed: ' + new URL(req.url()).pathname);
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    let jsBytes = 0;
    let jsFiles = 0;
    const jsAssets = [];
    const apiCalls = [];
    const reqStarts = new Map();
    const timingStartIdx = serverTimings.length;
    let done = false;

    cdp.on('Network.loadingFinished', (ev) => {
      if (done) return;
      const meta = reqStarts.get(ev.requestId);
      if (meta?.type === 'Script') {
        jsBytes += ev.encodedDataLength;
        jsFiles += 1;
        jsAssets.push({ url: meta.url.replace(WEB_ORIGIN, ''), bytes: ev.encodedDataLength });
      }
    });
    cdp.on('Network.requestWillBeSent', (ev) => {
      if (done) return;
      reqStarts.set(ev.requestId, { url: ev.request.url, type: ev.type, start: ev.wallTime * 1000 });
    });

    page.on('requestfinished', async (req) => {
      if (done) return;
      const u = req.url();
      if (!u.startsWith(`${WEB_ORIGIN}/v1/`)) return;
      const res = await req.response().catch(() => null);
      const timing = req.timing();
      const httpMs = timing.responseEnd > 0 ? Math.round(timing.responseEnd) : null;
      apiCalls.push({
        path: u.slice(WEB_ORIGIN.length),
        status: res?.status() ?? 0,
        httpMs,
      });
    });

    const t0 = performance.now();
    await page.goto(`${WEB_ORIGIN}${screen.path}`, { waitUntil: 'domcontentloaded' });
    try {
      await screen.waitReady(page);
    } catch (error) {
      const headings = await page.locator('h1, [role="alert"]').allTextContents();
      throw new Error(`${screen.label} failed to render. Headings: ${headings.join(' | ')}. Browser errors: ${pageErrors.join(' | ')}`, { cause: error });
    }
    if (pageErrors.length) throw new Error(screen.label + ' failed during measurement: ' + pageErrors.join(' | '));
    const totalMs = Math.round(performance.now() - t0);
    done = true;

    // Give Fastify stdout a tiny moment to flush the final request log
    await new Promise((r) => setTimeout(r, 50));
    const srv = serverTimings.slice(timingStartIdx);
    const callsWithServer = apiCalls.map((c) => {
      const m = srv.find((s) => s.url === c.path);
      return { ...c, serverMs: m ? Number(m.serverMs.toFixed(1)) : null };
    });

    runs.push({ iter, totalMs, jsBytes, jsFiles, jsAssets, calls: callsWithServer });
    await context.close();
  }

  const medMs = Math.round(median(runs.map((r) => r.totalMs)));
  const medJs = Math.round(median(runs.map((r) => r.jsBytes)));
  return { id: screen.id, label: screen.label, path: screen.path, medianMs: medMs, medianJsBytes: medJs, runs };
}

async function main() {
  const seed = JSON.parse(readFileSync(SEED_JSON_PATH, 'utf8'));
  const filesDir = mkdtempSync(join(tmpdir(), 'mosaid-speed-files-'));
  const bundlePath = resolve(ROOT_DIR, 'api', 'src', 'einvoice', `.speed-api-bundle-${process.pid}.mjs`);
  const serverTimings = [];
  const api = await startApi(filesDir, serverTimings, bundlePath);
  const preview = startPreview();

  try {
    await waitForHttp(`${API_ORIGIN}/healthz`, 180_000, api);
    await waitForHttp(WEB_ORIGIN, 180_000, preview);
    const cookies = await obtainCookies(seed.enrolCode, seed.pin);

    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const results = [];
      for (const s of SCREENS) {
        const r = await measureScreen(browser, s, cookies, serverTimings);
        r.targetMs = PHONE_READY_TARGET_MS;
        r.outcome = phoneReadiness(r.medianMs, s.expectedFailure === true);
        results.push(r);
        console.log(`\n=== ${r.label} (${r.path}) ===`);
        console.log(`Median: ${r.medianMs} ms | JS before ready: ${(r.medianJsBytes / 1024).toFixed(1)} kB`);
        for (const run of r.runs) {
          console.log(`  Run ${run.iter}: ${run.totalMs} ms | JS ${(run.jsBytes / 1024).toFixed(1)} kB (${run.jsFiles} scripts)`);
          for (const c of run.calls) {
            console.log(`    ${c.status} ${c.path} — client ${c.httpMs ?? '?'} ms | server ${c.serverMs ?? '?'} ms`);
          }
        }
      }

      console.log(`\n=== PHONE READINESS (median of ${ITERATIONS}, target ≤ ${PHONE_READY_TARGET_MS} ms) ===`);
      for (const r of results) {
        console.log(`${r.outcome} ${r.label}: ${r.medianMs} ms (JS ${(r.medianJsBytes / 1024).toFixed(1)} kB)`);
        if (r.outcome === 'FAIL' || r.outcome === 'XPASS') process.exitCode = 1;
      }
      if (OUT_JSON_PATH) {
        writeFileSync(resolve(ROOT_DIR, OUT_JSON_PATH), JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2));
      }
    } finally {
      await browser.close();
    }
  } finally {
    preview.kill('SIGTERM');
    api.kill('SIGTERM');
    rmSync(bundlePath, { force: true });
    rmSync(filesDir, { recursive: true, force: true });
  }
}

await main();
