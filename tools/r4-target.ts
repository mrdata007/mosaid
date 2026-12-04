// Shared by the launcher and a directly invoked Playwright config. Validate before any I/O.
import { lookup } from 'node:dns/promises';
import { isIP, isIPv4 } from 'node:net';

export const LOCAL_R4_ORIGIN = 'http://127.0.0.1:4395';
const PRODUCTION_IP = '2.31.160.130';
const cleanHost = (host: string) => host.toLowerCase().replace(/\.+$/, '');
const loopback = (host: string) => host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'));

function targetHost(value: string, database: boolean, key: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid target in ' + key); }
  const host = cleanHost(url.hostname);
  if (!host || host === 'mosaid.ma' || host.endsWith('.mosaid.ma') || host === PRODUCTION_IP || host === '[::ffff:21f:a082]') {
    throw new Error('R4 refuses a production or empty host in ' + key);
  }
  if (database) {
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || [...url.searchParams.keys()].some(k => ['host', 'hostaddr', 'service'].includes(k.toLowerCase()))) {
      throw new Error('Use an explicit PostgreSQL host in ' + key);
    }
  } else if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTP origin without credentials, path or query in ' + key);
  }
  return host;
}

export function validateR4Target(env: NodeJS.ProcessEnv) {
  const origins = ['R4_APP_ORIGIN', 'R4_SITE_ORIGIN', 'R4_ADMIN_ORIGIN'] as const;
  const hosts = origins.map(key => env[key] ? targetHost(env[key]!, false, key) : null);
  const databases = ['R4_DATABASE_URL', 'TEST_DATABASE_URL'].map(key => env[key] ? targetHost(env[key]!, true, key) : null);
  const approved = cleanHost(env.R4_ALLOW_TARGET ?? '');
  if (!hosts[0] && (hosts[1] || hosts[2] || env.R4_DATABASE_URL)) throw new Error('R4 secondary targets require R4_APP_ORIGIN');
  hosts[0] ??= new URL(LOCAL_R4_ORIGIN).hostname;
  if (hosts.some(host => host !== null && host !== approved) || databases.some(host => host !== null && !loopback(host) && host !== approved)) {
    throw new Error('Set R4_ALLOW_TARGET to the exact target hostname for this R4 run');
  }
  return [...new Set([...hosts, ...databases].filter((host): host is string => host !== null))];
}

type Addresses = (host: string) => Promise<{ address: string }[]>;

export async function checkR4Target(env: NodeJS.ProcessEnv, addresses: Addresses = host => lookup(host, { all: true })) {
  for (const host of validateR4Target(env)) {
    if (loopback(host) || isIP(host.replace(/^\[|\]$/g, ''))) continue;
    const resolved = await addresses(host);
    if (!resolved.length) throw new Error('R4 could not resolve the approved target');
    for (const { address } of resolved) {
      const literal = isIP(address) === 6 ? '[' + address + ']' : address;
      targetHost('http://' + literal, false, 'the approved target address');
    }
  }
}
