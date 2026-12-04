// Release gate 3 (launch check R1-R6): k6 load test of the main app reads, signed in, on a THROWAWAY copy.
// Run ONLY by ops/ci/mosaid-release-gates-aws.sh (outside the repo) on its temporary AWS machine, inside the
// official grafana/k6 image pinned by digest. Never point it at the live site: the guard below refuses it.
//
//   BASE_URL     the copy's app origin, e.g. https://app.mosaid.localhost (default)
//   TOKENS_FILE  JSON array of session tokens of SYNTHETIC test companies (minted on the copy by the
//                device + PIN login, the same calls as deploy/scripts/ops/seed-files.mjs); never printed
//   SUMMARY_FILE where the JSON summary goes (default /out/k6-summary.json)
//
// Load: 20 users, then 100 users, each one opening a main page (its HTML + the reads that page makes),
// then thinking 1-3 s. Thresholds = the gate: failed < 1 %, p95 < 800 ms, p99 < 1500 ms, and no request
// may silently land on the login page (a 401 / no-session answer, a redirect to a login URL, or the
// login screen's markers in a body all count as "landed on login" and fail the gate).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'https://app.mosaid.localhost').replace(/\/+$/, '');
const SUMMARY_FILE = __ENV.SUMMARY_FILE || '/out/k6-summary.json';

// Hard guard: the live Mosaid hosts are never a target.
const FORBIDDEN = ['mosaid.ma', 'app.mosaid.ma', 'api.mosaid.ma', 'portail.mosaid.ma', 'admin.mosaid.ma', 'mcp.mosaid.ma', 'www.mosaid.ma', '2.31.160.130'];
const host = BASE_URL.replace(/^https?:\/\//, '').split(/[/:]/)[0].toLowerCase();
if (FORBIDDEN.includes(host) || host.endsWith('.mosaid.ma')) {
  throw new Error(`refused: ${host} is a live Mosaid host; this test runs only against a throwaway copy`);
}

const TOKENS = JSON.parse(open(__ENV.TOKENS_FILE || '/in/tokens.json'));
if (!Array.isArray(TOKENS) || TOKENS.length === 0) throw new Error('no session token in TOKENS_FILE');

// The main pages and the reads each one makes when it opens (inputs = the screens' defaults).
const PAGES = [
  { path: '/a/accueil/accueil', ops: [['plan.status', {}], ['onboarding.status', {}]] },
  { path: '/a/ventes/clients', ops: [['customers.list', {}]] },
  { path: '/a/ventes/devis', ops: [['quotes.list', {}], ['customers.list', { limit: 20 }]] },
  { path: '/a/ventes/commandes', ops: [['orders.list', {}]] },
  { path: '/a/comptabilite/factures', ops: [['invoices.list', {}]] },
  { path: '/a/achats/fournisseurs', ops: [['suppliers.list', {}]] },
  { path: '/a/inventaire/produits', ops: [['items.list', {}], ['units.list', {}]] },
];

export const landedOnLogin = new Rate('landed_on_login');
export const opErrors = new Counter('op_errors');

export const options = {
  insecureSkipTLSVerify: true, // the copy's certificates come from Caddy's own local authority
  discardResponseBodies: false,
  // p(99) is not in k6's default summary: without it the summary JSON shows no p99 (the threshold still runs).
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
  scenarios: {
    launch: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: 20 },
        { duration: '1m', target: 20 },
        { duration: '30s', target: 100 },
        { duration: '2m', target: 100 },
        { duration: '15s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800', 'p(99)<1500'],
    landed_on_login: ['rate==0'],
    checks: ['rate>0.99'],
  },
};

const LOGIN_URL = /\/(login|connexion|enrol)(\b|\/|\?|#|$)/i;
// The login screen is drawn by the app in the browser; these strings exist only if a server sent it as text.
const LOGIN_TEXT = /Choisissez votre code PIN|"state"\s*:\s*"(no_device|signed_out)"/;

function onLogin(res) {
  if (res.status === 401) return true;
  if (res.status >= 300 && res.status < 400 && LOGIN_URL.test(String(res.headers.Location || ''))) return true;
  if (LOGIN_URL.test(res.url || '')) return true;
  const body = typeof res.body === 'string' ? res.body : '';
  return /"code"\s*:\s*"(no_session|session_expired|signed_out|invalid_session)"/.test(body) || LOGIN_TEXT.test(body);
}

export default function () {
  const token = TOKENS[(__VU - 1) % TOKENS.length];
  const page = PAGES[Math.floor(Math.random() * PAGES.length)];

  const html = http.get(`${BASE_URL}${page.path}`, { tags: { name: `page ${page.path}` }, redirects: 0 });
  const htmlLogin = onLogin(html);
  landedOnLogin.add(htmlLogin);
  check(html, {
    'page 200': (r) => r.status === 200,
    'page is the app shell': (r) => typeof r.body === 'string' && r.body.includes('id="root"'),
    'page not on login': () => !htmlLogin,
  });

  const reqs = page.ops.map(([name, input]) => ({
    method: 'POST',
    url: `${BASE_URL}/v1/op/${name}`,
    body: JSON.stringify(input),
    params: {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: BASE_URL },
      tags: { name: `op ${name}` },
      redirects: 0,
    },
  }));
  const answers = http.batch(reqs);
  answers.forEach((r, i) => {
    const login = onLogin(r);
    landedOnLogin.add(login);
    let hasData = false;
    try { hasData = r.status === 200 && r.json('data') !== undefined; } catch (_) { hasData = false; }
    if (!hasData) opErrors.add(1, { op: page.ops[i][0], status: String(r.status) });
    check(r, {
      'op 200 with data': () => hasData,
      'op not on login': () => !login,
    });
  });

  sleep(1 + Math.random() * 2);
}

export function handleSummary(data) {
  const m = data.metrics;
  const v = (name, key) => (m[name] && m[name].values ? m[name].values[key] : undefined);
  const lines = [
    `requests: ${v('http_reqs', 'count')}  (${(v('http_reqs', 'rate') || 0).toFixed(1)}/s)`,
    `failed: ${((v('http_req_failed', 'rate') || 0) * 100).toFixed(2)} %`,
    `p95: ${(v('http_req_duration', 'p(95)') || 0).toFixed(0)} ms   p99: ${(v('http_req_duration', 'p(99)') || 0).toFixed(0)} ms   max: ${(v('http_req_duration', 'max') || 0).toFixed(0)} ms`,
    `landed on login: ${((v('landed_on_login', 'rate') || 0) * 100).toFixed(2)} %   op errors: ${v('op_errors', 'count') || 0}`,
    `checks passed: ${((v('checks', 'rate') || 0) * 100).toFixed(2)} %`,
    ...Object.entries(m).filter(([, x]) => x.thresholds).flatMap(([name, x]) =>
      Object.entries(x.thresholds).map(([t, r]) => `threshold ${name} ${t}: ${r.ok ? 'ok' : 'FAILED'}`)),
  ];
  return { stdout: lines.join('\n') + '\n', [SUMMARY_FILE]: JSON.stringify(data, null, 2) };
}
