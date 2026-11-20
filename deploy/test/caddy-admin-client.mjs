// The checks of deploy/test/caddy-admin.sh, run in a container next to Caddy (CADDY = its address).
// MODE=open    no IP allow-list: T29, T30, T31, health check not routed, X-Forwarded-For overwritten.
// MODE=refused allow-list without this client: the admin site answers 403, the other sites still work.
// MODE=allowed allow-list holding this client's address: the admin site answers.
// MODE=down    the admin program stopped: the error answer keeps the admin site's headers.
import https from 'node:https';

const CADDY = process.env.CADDY ?? 'caddy';
const MODE = process.env.MODE ?? 'open';
const CSP = process.env.EXPECT_CSP ?? '';
const ME = process.env.CLIENT_IP ?? '';
const SITE = 'mosaid.localhost';
const APP = 'app.mosaid.localhost';
const API = 'api.mosaid.localhost';
const MCP = 'mcp.mosaid.localhost';
const ADMIN = 'admin.mosaid.localhost';

let failed = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const ko = (m) => {
  console.log(`  FAIL  ${m}`);
  failed++;
};
const check = (cond, m) => (cond ? ok(m) : ko(m));

/** One request to Caddy for `host` (SNI + Host), raw path (no normalisation by the client). */
function req(host, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = https.request(
      { host: CADDY, port: 443, servername: host, method, path, rejectUnauthorized: false, headers: { host, ...headers } },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    r.on('error', reject);
    r.setTimeout(10_000, () => r.destroy(new Error('timeout')));
    r.end();
  });
}
const upstreamOf = (r) => {
  try {
    return JSON.parse(r.body);
  } catch {
    return null;
  }
};

// Caddy makes its local certificates at start: wait until the admin name answers TLS.
for (let i = 0; ; i++) {
  try {
    await req(APP, '/');
    break;
  } catch (e) {
    if (i > 60) throw e;
    await new Promise((r) => setTimeout(r, 500));
  }
}

if (MODE === 'refused') {
  const a = await req(ADMIN, '/');
  check(a.status === 403, `allow-list on, client not in it: admin / -> ${a.status} (want 403)`);
  const b = await req(ADMIN, '/admin/v1/session', { headers: { 'x-mosaid-admin': '1' } });
  check(b.status === 403 && upstreamOf(b) === null, `allow-list on: /admin/v1/session -> ${b.status}, not forwarded`);
  const c = await req(APP, '/a/ventes');
  check(c.status === 200, `allow-list on: the app is not affected (${APP}/a/ventes -> ${c.status})`);
} else if (MODE === 'down') {
  // the admin program is not running: an error answer, with the same headers
  const r = await req(ADMIN, '/admin/v1/session', { headers: { 'x-mosaid-admin': '1' } });
  const h = r.headers;
  check(r.status === 502, `admin program down: /admin/v1/session -> ${r.status} (want 502)`);
  check(h['cache-control'] === 'no-store' && h['x-robots-tag'] === 'noindex', `T31 error answer: no-store + noindex [${h['cache-control']}] [${h['x-robots-tag']}]`);
  check(h['content-security-policy'] === CSP && h['x-content-type-options'] === 'nosniff' && h['referrer-policy'] === 'no-referrer', 'T31 error answer: CSP, nosniff, no-referrer');
  check(h.server === undefined, 'T31 error answer: no Server header');
} else if (MODE === 'allowed') {
  const a = await req(ADMIN, '/admin/v1/session', { headers: { 'x-mosaid-admin': '1' } });
  check(a.status === 200 && upstreamOf(a)?.upstream === 8081, `allow-list holding ${ME}: /admin/v1/session forwarded (${a.status})`);
} else {
  // T29: no other site reaches the admin program, whatever the method or the case of the path
  for (const host of [SITE, APP, API, MCP]) {
    for (const [method, path] of [
      ['GET', '/admin/v1/session'],
      ['POST', '/admin/v1/login'],
      ['GET', '/admin/v1/healthz'],
      ['GET', '/ADMIN/v1/session'],
      ['GET', '/admin/v1'],
    ]) {
      const r = await req(host, path, { method, headers: { 'x-mosaid-admin': '1' } });
      check(r.status === 404 && upstreamOf(r) === null, `T29 ${method} ${host}${path} -> ${r.status} (want 404, not forwarded)`);
    }
  }
  // the other sites still do their job
  const app = await req(APP, '/a/ventes/devis');
  check(app.status === 200 && app.body.includes('<div id="root">') && !app.body.includes('ADMIN-PAGE'), `${APP} deep link -> the app (${app.status})`);
  const apiV1 = await req(API, '/v1/op/nope', { method: 'POST' });
  check(upstreamOf(apiV1)?.upstream === 8080, `${API}/v1/* still reaches the API`);
  const appV1 = await req(APP, '/v1/op/nope', { method: 'POST' });
  check(upstreamOf(appV1)?.upstream === 8080, `${APP}/v1/* still reaches the API`);

  // T30: the customer API is not on the admin name
  for (const path of ['/v1/op/nope', '/v1/auth/session', '/v1', '/healthz']) {
    const r = await req(ADMIN, path);
    check(r.status === 404 && upstreamOf(r) === null, `T30 ${ADMIN}${path} -> ${r.status} (want 404, not forwarded)`);
  }
  // the container health check is never routed from outside (exact path and look-alikes)
  for (const path of ['/admin/v1/healthz', '/ADMIN/V1/HEALTHZ', '/admin/v1/%68ealthz', '/admin/v1/healthz/', '/admin/v1//healthz', '/admin/v1/healthz?x=1']) {
    const r = await req(ADMIN, path);
    const u = upstreamOf(r);
    check(!(u && u.url === '/admin/v1/healthz'), `health check not routed: ${path} -> ${r.status}${u ? ` (forwarded as ${u.url}: the admin guard sees a non-exact path)` : ''}`);
  }
  check((await req(ADMIN, '/admin/v1/healthz')).status === 404, `${ADMIN}/admin/v1/healthz -> 404`);

  // the admin program is reached, over the admin network, with X-Forwarded-For OVERWRITTEN
  const s = await req(ADMIN, '/admin/v1/session', { headers: { 'x-mosaid-admin': '1', 'x-forwarded-for': '6.6.6.6, 7.7.7.7' } });
  const u = upstreamOf(s);
  check(u?.upstream === 8081, `${ADMIN}/admin/v1/* -> admin program (port ${u?.upstream})`);
  check(u?.headers['x-forwarded-for'] === ME, `X-Forwarded-For overwritten: upstream saw [${u?.headers['x-forwarded-for']}] (want [${ME}] only)`);
  check(u?.headers.host === ADMIN, `Host passed unchanged (${u?.headers.host})`);
  check(u?.headers['x-mosaid-admin'] === '1', 'X-Mosaid-Admin passed to the admin program');
  if (process.env.EXPECT_PROXY_FROM) {
    check(u?.from?.replace(/^::ffff:/, '') === process.env.EXPECT_PROXY_FROM, `Caddy connects from its admin-network address (${u?.from}; want ${process.env.EXPECT_PROXY_FROM} = ADMIN_TRUSTED_PROXY)`);
  }

  // T31: headers on the admin site (page, deep link, admin program answer whose own Cache-Control is public)
  const page = await req(ADMIN, '/');
  check(page.status === 200 && page.body.includes('ADMIN-PAGE'), `${ADMIN}/ -> the dashboard page (${page.status})`);
  const deep = await req(ADMIN, '/entreprises/42');
  check(deep.status === 200 && deep.body.includes('ADMIN-PAGE'), `${ADMIN}/entreprises/42 -> the dashboard page (${deep.status})`);
  for (const [what, r] of [['page', page], ['deep link', deep], ['admin program', s]]) {
    const h = r.headers;
    check(CSP !== '' && h['content-security-policy'] === CSP, `T31 ${what}: CSP equals web/vite.config.ts`);
    check(h['x-content-type-options'] === 'nosniff', `T31 ${what}: nosniff`);
    check(h['referrer-policy'] === 'no-referrer', `T31 ${what}: no-referrer`);
    check(typeof h['strict-transport-security'] === 'string', `T31 ${what}: HSTS`);
    check(h['cache-control'] === 'no-store', `T31 ${what}: Cache-Control [${h['cache-control']}] (want no-store)`);
    check(h['x-robots-tag'] === 'noindex', `T31 ${what}: X-Robots-Tag noindex`);
    check(h.server === undefined, `T31 ${what}: no Server header`);
  }
}

console.log(failed === 0 ? `CADDY ADMIN TEST (${MODE}) OK` : `CADDY ADMIN TEST (${MODE}) FAILED: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
