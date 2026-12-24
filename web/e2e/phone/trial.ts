// Work without internet, tried on a whole phone instead of a phone-sized window (docs/offline.md): Android with its own
// Chrome (airplane mode, app killed, phone restarted) or an iPhone with its own Safari (app killed). Run by
// .github/workflows/phone.yml, which starts the phone; here: node ../api/node_modules/tsx/dist/cli.mjs e2e/phone/trial.ts android|iphone
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { androidPhone } from './android';
import { iphone } from './iphone';
import type { Phone } from './phone';

const PIN = '482913';
const [WEB, BEHIND, API, CONTROL] = [4292, 4293, 8291, 8292];
const which = process.argv[2];
const OUT = `test-results/phone-${which}`;
mkdirSync(OUT, { recursive: true });

// ---- the server side: the real API (invented company), the built app, and a gate in front that can be shut
const children: ChildProcess[] = [];
const env = {
  ...process.env,
  MOSAID_E2E_API_PORT: String(API),
  MOSAID_E2E_CONTROL_PORT: String(CONTROL),
  MOSAID_E2E_WEB_ORIGIN: `http://localhost:${WEB}`,
  MOSAID_E2E_STATE: 'mosaid-phone-e2e.json',
  MOSAID_API_TARGET: `http://127.0.0.1:${API}`,
  MOSAID_E2E_PWA: 'on',
};
function start(args: string[]) {
  children.push(spawn(process.execPath, args, { env, stdio: 'inherit' }));
}
async function until(what: string, check: () => Promise<boolean>, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      if (await check()) return;
    } catch (e) {
      last = e;
    }
    await sleep(400);
  }
  throw new Error(`Waited ${ms / 1000} s in vain: ${what}${last ? ` (${String(last)})` : ''}`);
}

let gate: Server | undefined;
const open = new Set<Socket>();
function openGate(): Promise<void> {
  gate = createServer((inside) => {
    const out = connect(BEHIND, '127.0.0.1');
    for (const s of [inside, out]) {
      open.add(s);
      s.on('error', () => undefined);
      s.on('close', () => {
        open.delete(s);
        inside.destroy();
        out.destroy();
      });
    }
    inside.pipe(out).pipe(inside);
  });
  return new Promise((done) => gate!.listen(WEB, () => done()));
}
function shutGate(): void {
  gate?.close();
  for (const s of open) s.destroy();
}

interface Setup {
  companyId: string;
  userId: string;
  site: string;
  store: string;
  wood: string;
  codes: { owner: string };
}
const control = async (path: string, method = 'GET') => {
  const r = await fetch(`http://127.0.0.1:${CONTROL}${path}`, { method });
  if (!r.ok) throw new Error(await r.text());
  return r.text();
};

/** What the phone's browser holds: the small marks, and the keys (not the contents) of the drawers. */
const HELD = `
  const names = (await indexedDB.databases()).map((d) => d.name);
  const db = names.includes('mosaid-offline') ? await new Promise((ok, no) => { const r = indexedDB.open('mosaid-offline'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }) : null;
  const count = (d) => new Promise((ok) => { const r = db.transaction(d).objectStore(d).getAllKeys(); r.onsuccess = () => ok(d === 'meta' ? r.result : r.result.length); });
  return JSON.stringify({ marks: { ...localStorage }, copies: db && (await count('copies')), outbox: db && (await count('outbox')), meta: db && (await count('meta')), files: (await caches.keys()).length });`;

let phone: Phone | undefined;
let step = 'starting the phone';
const passed: string[] = [];
async function check(name: string, run: () => Promise<void>): Promise<void> {
  step = name;
  const t0 = Date.now();
  await run();
  passed.push(name);
  console.log(`  ok  ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

async function main(): Promise<void> {
  start(['../api/node_modules/tsx/dist/cli.mjs', 'e2e/real-api/server.ts']);
  start(['node_modules/vite/bin/vite.js', 'preview', '--port', String(BEHIND), '--strictPort', '--host', '127.0.0.1']);
  await until('the API', async () => (await fetch(`http://127.0.0.1:${API}/healthz`)).ok, 360_000);
  await until('the app', async () => (await fetch(`http://127.0.0.1:${BEHIND}/`)).ok);
  await openGate();
  const s = JSON.parse(await control('/offline/setup', 'POST')) as Setup;
  const level = async () => Number(await control(`/offline/level?company=${s.companyId}&user=${s.userId}&item=${s.wood}&location=${s.store}`));

  const p = which === 'iphone' ? await iphone(OUT) : await androidPhone(OUT);
  phone = p;
  console.log(`Phone: ${p.name}`);
  writeFileSync(`${OUT}/phone.txt`, `${p.name}\n`);
  const base = `http://localhost:${WEB}`;
  const go = (path: string) => p.goto(base + path);
  const text = () => p.run<string>('return document.body.innerText');
  const sees = (what: string | RegExp, ms = 45_000) =>
    until(`« ${what} » on the screen`, async () => {
      const t = await text();
      return typeof what === 'string' ? t.includes(what) : what.test(t);
    }, ms);
  const stock = `/a/chantiers/terrain?p=${s.site}&v=stock`;
  const shows = (qty: number) =>
    until(`${qty} planks on the card`, async () =>
      new RegExp(`(^|\\D)${qty}(\\D|$)`).test(await p.run<string>(`return [...document.querySelectorAll('.o-cw-card')].find((c) => c.innerText.includes('Planche bois'))?.innerText ?? ''`)),
    );
  const enter = async (button: string, qty: string) => {
    await p.tap(button, 'card');
    await p.type(qty, '[role=dialog] input');
    await p.tap(button, 'dialog');
  };
  const cut = async () => {
    await p.cut();
    shutGate();
    await until('no network at all', () => p.run<boolean>(`return fetch('/healthz?' + Date.now(), { cache: 'no-store' }).then(() => false, () => true)`), 30_000);
  };
  const back = async () => {
    await openGate();
    await p.back();
  };

  await check('sign in with a PIN', async () => {
    await go('/enrol');
    await p.run(`localStorage.setItem('mosaid.v1.ui.lang', JSON.stringify('fr')); return true`);
    await go('/hors-ligne');
    await go(`/enrol#c=${s.codes.owner}`);
    await until('the PIN boxes', () => p.run<boolean>(`return document.querySelectorAll('input').length > 0`));
    const boxes = await p.run<number>(`return document.querySelectorAll('input').length`);
    for (let i = 0; i < boxes; i++) await p.type(PIN, 'input', i);
    await p.tap('Enregistrer le code PIN|Se connecter|Entrer', 'page');
    await until('signed in', () => p.run<boolean>(`return /^[1-9]/.test(document.querySelector('#app')?.dataset.permissions ?? '')`));
  });
  await check('the phone keeps what it needs', async () => {
    await go('/hors-ligne');
    await sees(/Dernière mise à jour/, 120_000);
    await until('the app is held by the phone', () => p.run<boolean>('return navigator.serviceWorker.controller !== null'));
    await p.shot('1-ready');
  });
  await check('no network: material used is kept and the stock follows', async () => {
    await cut();
    await go(stock);
    await shows(10);
    await enter('Utilisé', '3');
    await shows(7);
    await sees('1 saisie à envoyer');
    await p.shot('2-used-without-network');
  });
  await check('no network: the app is killed and opened again', async () => {
    await p.killApp();
    await go(stock);
    console.log(`      kept: ${await p.run<string>(HELD)}`);
    await shows(7);
  });
  if (p.restart)
    await check('no network: the whole phone is restarted', async () => {
      await p.restart!();
      await go(stock);
      await shows(7);
      await sees('1 saisie à envoyer');
      await p.shot('3-after-restart');
    });
  await check('no network: a count and a request to the office', async () => {
    await enter('Compter', '6');
    await shows(6);
    await go(`/a/chantiers/demande?p=${s.site}`);
    await until('the request form', () => p.run<boolean>(`return document.querySelector('main input[type=text], main input:not([type]), main textarea') !== null`));
    await p.type('Sable 0/3', 'main input[type=text], main input:not([type]), main textarea');
    await p.tap('Envoyer.*', 'page');
    await sees('3 saisies à envoyer');
    await sees('Sable 0/3');
    await p.shot('4-waiting');
    if ((await level()) !== 10) throw new Error('Something reached the server while the network was cut');
  });
  await check('network back: all three leave by themselves, once', async () => {
    await back();
    await sees('Rien à envoyer.', 90_000);
    if ((await level()) !== 6) throw new Error(`The server holds ${await level()} planks instead of 6`);
    await p.shot('5-sent');
    await go(`/a/chantiers/terrain?p=${s.site}&v=demandes`);
    await until('one request', async () => (await p.run<number>(`return document.querySelectorAll('.o-cw-card').length`)) === 1);
  });
  await check('no network: Arabic, right to left, nothing off the screen', async () => {
    await p.run(`localStorage.setItem('mosaid.v1.ui.lang', JSON.stringify('ar')); return true`);
    await go('/hors-ligne');
    await until('Arabic', () => p.run<boolean>(`return document.documentElement.dir === 'rtl'`));
    await sleep(2000);
    await cut();
    await go('/hors-ligne');
    await until('Arabic without network', () => p.run<boolean>(`return document.documentElement.dir === 'rtl' && document.querySelector('#app') !== null`));
    if (!(await p.run<boolean>('return document.documentElement.scrollWidth <= window.innerWidth'))) throw new Error('The page is wider than the phone');
    await p.shot('6-arabic');
    await back();
  });
}

let failed: unknown;
try {
  await main();
} catch (e) {
  failed = e;
  console.error(`FAILED at « ${step} »`, e);
  if (phone) {
    await phone.shot('failed').catch(() => undefined);
    console.error('kept:', await phone.run<string>(HELD).catch(String));
    console.error(await phone.run<string>('return location.href + "\\n" + document.body.innerText').catch(String));
  }
}
writeFileSync(`${OUT}/result.txt`, [...passed.map((n) => `ok  ${n}`), ...(failed ? [`FAILED  ${step}: ${String(failed)}`] : [])].join('\n') + '\n');
await phone?.close().catch(() => undefined);
for (const c of children) c.kill();
process.exit(failed ? 1 : 0);
