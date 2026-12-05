// MCP go-live review (2026-12-05) F1 + F3, static checks of the deploy files (no Docker; the Docker side is in
// deploy/test/compose-check.sh):
//  F1  setting MCP_PUBLIC_URL on the server must not stop the API: the compose file hands the API a consent address
//      (default: the web app's /connecteurs/autoriser), and passes no empty MCP_REDIRECT_URIS / MCP_CIMD_HOSTS.
//  F3  `deploy/mosaid.sh purge-oauth` exists and a daily systemd timer runs it, installed by install.sh, with the
//      failure alert (OnFailure=mosaid-alert@).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const file = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const compose = file('deploy/docker-compose.prod.yml');

function service(name: string): string[] {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l) || /^[a-z]/.test(l));
  return rest.slice(0, end === -1 ? undefined : end);
}

/** The `environment:` entries of a service as written (comments skipped). */
function envOf(name: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of service(name)) {
    const m = /^ {6}([A-Z][A-Z0-9_]*): (.*)$/.exec(l);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^"(.*)"$/, '$1');
  }
  return out;
}

/** Compose interpolation as Docker does it for `${X}`, `${X:-d}`, `${X:?msg}` (innermost first). */
function interpolate(raw: string, vars: Record<string, string>): string {
  let s = raw;
  for (let i = 0; i < 20 && /\$\{/.test(s); i++) {
    s = s.replace(/\$\{([A-Z_][A-Z0-9_]*)(?::([-?])([^${}]*))?\}/g, (_m, n: string, op: string | undefined, arg: string | undefined) => {
      const v = vars[n] ?? '';
      if (v !== '') return v;
      if (op === '?') throw new Error(`${n} is required: ${arg}`);
      return op === '-' ? (arg ?? '') : '';
    });
  }
  return s;
}

/** What the API container would get from compose, given the server env file. */
function apiEnv(serverEnv: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  // Only the settings this file is about (the others need their own secrets).
  for (const [k, v] of Object.entries(envOf('api'))) if (k.startsWith('MCP_') || k === 'WEB_ORIGINS') out[k] = interpolate(v, serverEnv);
  return out;
}

const SERVER = { APP_DOMAIN: 'app.mosaid.ma', FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64') };
const loadFrom = (env: Record<string, string>) =>
  loadConfig({ DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: SERVER.FILES_MASTER_KEY, ...env });

describe('F1: the API container starts when MCP_PUBLIC_URL is set (compose passes the consent address)', () => {
  it('MCP_CONSENT_URL defaults to the web app\'s consent page', () => {
    expect(envOf('api').MCP_CONSENT_URL).toBe('${MCP_CONSENT_URL:-https://${APP_DOMAIN}/connecteurs/autoriser}');
    expect(apiEnv({ ...SERVER, MCP_PUBLIC_URL: 'https://mcp.mosaid.ma' }).MCP_CONSENT_URL).toBe('https://app.mosaid.ma/connecteurs/autoriser');
    expect(apiEnv({ ...SERVER, MCP_CONSENT_URL: 'https://app.mosaid.ma/autre' }).MCP_CONSENT_URL).toBe('https://app.mosaid.ma/autre');
  });

  it('MCP on (MCP_PUBLIC_URL set, MCP_CONSENT_URL unset in the env file): the API config loads', () => {
    const env = apiEnv({ ...SERVER, MCP_PUBLIC_URL: 'https://mcp.mosaid.ma' });
    const cfg = loadFrom(env);
    expect(cfg.mcp).toMatchObject({ issuer: 'https://mcp.mosaid.ma', resource: 'https://mcp.mosaid.ma/mcp', consentUrl: 'https://app.mosaid.ma/connecteurs/autoriser', cimdHosts: ['claude.ai', 'chatgpt.com'] });
    expect(cfg.mcp!.redirectUris).toContain('https://claude.ai/api/mcp/auth_callback');
  });

  it('MCP off (default): the API config loads and MCP stays off', () => {
    expect(loadFrom(apiEnv(SERVER)).mcp).toBeNull();
  });

  it('the old compose (no MCP_CONSENT_URL) really did crash: the check above is not vacuous', () => {
    const env = apiEnv({ ...SERVER, MCP_PUBLIC_URL: 'https://mcp.mosaid.ma' });
    delete env.MCP_CONSENT_URL;
    expect(() => loadFrom(env)).toThrow(/MCP_CONSENT_URL/);
  });

  it('MCP_REDIRECT_URIS and MCP_CIMD_HOSTS are not passed as ${VAR:-} (an empty string would empty the lists)', () => {
    const env = envOf('api');
    for (const k of ['MCP_REDIRECT_URIS', 'MCP_CIMD_HOSTS']) {
      if (k in env) expect([k, env[k]]).not.toEqual([k, expect.stringMatching(/:-\}$/)]);
    }
    for (const [k, v] of Object.entries(apiEnv({ ...SERVER, MCP_PUBLIC_URL: 'https://mcp.mosaid.ma' }))) {
      if (k.startsWith('MCP_') && k !== 'MCP_PUBLIC_URL') expect([k, v]).not.toEqual([k, '']);
    }
  });

  it('the env example says the consent address defaults to the app name', () => {
    expect(file('deploy/mosaid.env.example')).toMatch(/defaults to https:\/\/<APP_DOMAIN>\/connecteurs\/autoriser/);
  });
});

describe('F3: purge-oauth runs every day on the server, with the failure alert', () => {
  const mosaid = file('deploy/mosaid.sh');
  const install = file('deploy/install.sh');
  it('deploy/mosaid.sh has a purge-oauth command running the CLI in ops', () => {
    const line = mosaid.split('\n').find((l) => /^\s+purge-oauth\)/.test(l))!;
    expect(line).toMatch(/run --rm -T -w \/srv\/api ops node_modules\/\.bin\/tsx src\/cli\/purge-oauth\.ts "\$@"/);
  });
  it('the service alerts on failure and the timer is daily, off-hours', () => {
    const svc = file('deploy/systemd/mosaid-purge-oauth.service');
    expect(svc).toMatch(/^OnFailure=mosaid-alert@%n\.service$/m);
    expect(svc).toMatch(/^ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh purge-oauth$/m);
    expect(svc).toMatch(/^Type=oneshot$/m);
    const timer = file('deploy/systemd/mosaid-purge-oauth.timer');
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* 01:50:00$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
  });
  it('install.sh copies, enables and starts the timer', () => {
    expect(install).toMatch(/mosaid-purge-oauth\.service mosaid-purge-oauth\.timer/);
    expect(install).toMatch(/systemctl enable [^\n]*mosaid-purge-oauth\.timer/);
    expect(install).toMatch(/systemctl start [^\n]*mosaid-purge-oauth\.timer/);
  });
});
