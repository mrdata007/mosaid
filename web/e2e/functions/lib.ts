// Function-test harness: a tiny API client (Bearer session) used by the seed script and the specs.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const API = process.env.E2E_API ?? 'http://127.0.0.1:8410';
export const CONTROL = process.env.E2E_CONTROL ?? 'http://127.0.0.1:8411';
export const PIN = '482913';
export const STATE_FILE = process.env.E2E_STATE_FILE ?? join(tmpdir(), 'mosaid-fn-ventes.json');

export interface State {
  companyId: string;
  userIds: Record<string, string>;
  roleIds: Record<string, string>;
  customerId: string;
  supplierId: string;
  catalog: { wood: string; screw: string; piece: string; box: string; warehouse: string; vehicle: string; damaged: string };
  codes: Record<string, string[]>;
  seed?: Record<string, unknown>;
}
export const readState = (): State => JSON.parse(readFileSync(STATE_FILE, 'utf8')) as State;

export const uuid = () => randomUUID();

export async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  const r = await fetch(`${CONTROL}/sql`, { method: 'POST', body: JSON.stringify({ sql: query, params }) });
  const text = await r.text();
  if (!r.ok) throw new Error(`sql failed: ${text}\n${query}`);
  return JSON.parse(text) as T[];
}

/** Several statements in ONE admin transaction with the immutability triggers off (date shifts of the seed only). */
export async function sqlReplica(statements: { sql: string; params?: unknown[] }[]): Promise<void> {
  const r = await fetch(`${CONTROL}/sql`, { method: 'POST', body: JSON.stringify({ statements }) });
  if (!r.ok) throw new Error(`sqlReplica failed: ${await r.text()}`);
}

export class Session {
  token = '';
  constructor(public readonly label: string) {}
  async enrol(code: string): Promise<this> {
    const deviceSecret = randomBytes(32).toString('base64url');
    const enrol = await fetch(`${API}/v1/auth/enrol`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, deviceSecret }) });
    if (!enrol.ok) throw new Error(`enrol ${this.label}: ${enrol.status} ${await enrol.text()}`);
    const pin = await fetch(`${API}/v1/auth/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceSecret, pin: PIN }) });
    if (!pin.ok) throw new Error(`pin ${this.label}: ${pin.status} ${await pin.text()}`);
    const login = await fetch(`${API}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceSecret, pin: PIN }) });
    if (!login.ok) throw new Error(`login ${this.label}: ${login.status} ${await login.text()}`);
    this.token = ((await login.json()) as { token: string }).token;
    return this;
  }
  async stepUp(): Promise<void> {
    const r = await fetch(`${API}/v1/auth/step-up`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` }, body: JSON.stringify({ pin: PIN }) });
    if (!r.ok) throw new Error(`step-up ${this.label}: ${r.status}`);
  }
  /** One op; a PIN question is answered once with the test PIN. Returns the raw status and body. */
  async raw(name: string, input: object = {}): Promise<{ status: number; body: any }> {
    const go = async () => {
      const r = await fetch(`${API}/v1/op/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` }, body: JSON.stringify(input) });
      const text = await r.text();
      let body: any = text;
      try { body = JSON.parse(text); } catch { /* keep text */ }
      return { status: r.status, body };
    };
    let res = await go();
    if (res.status === 401 && res.body?.code === 'pin_required') {
      await this.stepUp();
      res = await go();
    }
    return res;
  }
  /** One op that must succeed; returns its data. */
  async op<T = any>(name: string, input: object = {}): Promise<T> {
    const r = await this.raw(name, input);
    if (r.status !== 200) throw new Error(`${this.label} ${name} -> ${r.status} ${JSON.stringify(r.body)}\n${JSON.stringify(input).slice(0, 400)}`);
    return (r.body as { data: T }).data;
  }
}

/** A Bearer session for a role; the token is cached on disk (12 h), so scripts do not use up the enrolment codes. */
export async function sessionFor(role: string, index = 3): Promise<Session> {
  const st = readState();
  const cacheFile = STATE_FILE.replace('.json', '-tok.json');
  let cache: Record<string, string> = {};
  try { cache = JSON.parse(readFileSync(cacheFile, 'utf8')); } catch { /* none yet */ }
  const s = new Session(role);
  if (cache[role]) {
    s.token = cache[role]!;
    const probe = await s.raw('me.permissions', {});
    if (probe.status === 200) return s;
  }
  const code = st.codes[role]?.[index];
  if (!code) throw new Error(`no code for ${role}[${index}]`);
  await s.enrol(code);
  cache[role] = s.token;
  writeFileSync(cacheFile, JSON.stringify(cache));
  return s;
}
