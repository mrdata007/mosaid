import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runIssueRegister } from '../src/cli/issue-register.js';
import { publishRegister, registerKey } from '../src/cli/issue-register-transport.js';

const { db, io } = vi.hoisted(() => ({ db: { query: vi.fn() }, io: { exec: vi.fn(), question: vi.fn() } }));
vi.mock('../src/cli/pg-db.js', () => ({
  openAdminDb: async () => ({ query: db.query, close: async () => undefined }),
  requireEnv: () => 'synthetic-database',
}));
vi.mock('node:child_process', () => ({ execFile: io.exec }));
vi.mock('node:readline/promises', () => ({ createInterface: () => ({ question: io.question, close: () => undefined }) }));

const target = {
  version: 1, lineage: '11111111-1111-1111-1111-111111111111',
  generation: '22222222-2222-2222-2222-222222222222', target: '33333333-3333-3333-3333-333333333333',
};
const dumpAt = '2026-12-04T13:50:00.000Z';

function holdRestoredProject() {
  vi.stubEnv('MOSAID_OPS_PROJECT', 'restored-project');
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes('numbering_register_restore_info()')) return [{ value: {
      dumpAt, project: 'restored-project', purpose: 'recovery', lineageKnown: true, held: true, ancestors: [],
    } }];
    if (sql.includes('numbering_register_target()')) return [{ value: target }];
    if (sql.includes('numbering_register_resume(')) return [{ value: {} }];
    throw new Error('unexpected database call');
  });
}

async function fakeOffsiteProgress() {
  const prefix = 'box:fixture/';
  const master = Buffer.alloc(32, 17);
  const objects = new Map<string, Buffer>();
  vi.stubEnv('BACKUP_REMOTE', 'box:fixture');
  vi.stubEnv('FILES_MASTER_KEY', master.toString('base64'));
  vi.stubEnv('FILES_MASTER_KEY_ID', 'test-key');
  const at = '2026-12-04T13:52:00.000Z';
  const series = { documents: [], contracts: [], ledger: [], physical: [] };
  await publishRegister({
    read: async path => objects.get(path) ?? null,
    publish: async (path, bytes) => { objects.set(path, bytes); },
    progressFiles: async () => [], generationNames: async () => [],
  }, { version: 2, lineage: target.lineage, generation: target.generation, ancestors: [], revision: '1',
    observedAt: at, target: null, terminal: false, series }, registerKey(master));
  io.exec.mockImplementation((_command: string, args: string[], _options: unknown, done: (err: Error | null, bytes: Buffer) => void) => {
    const path = args.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
    if (!path) throw new Error('unexpected remote');
    if (args[0] === 'lsf') {
      const directory = path + '/';
      const children = [...objects.keys()].filter(name => name.startsWith(directory)).map(name => name.slice(directory.length));
      const listed = args.includes('--dirs-only')
        ? [...new Set(children.filter(name => name.includes('/')).map(name => name.split('/')[0] + '/'))]
        : children.filter(name => !name.includes('/'));
      done(null, Buffer.from(listed.join('\n')));
    } else if (args[0] === 'lsjson') {
      const value = objects.get(path);
      done(null, Buffer.from(JSON.stringify(value ? { IsDir: false, Size: value.length } : null)));
    } else if (args[0] === 'cat' && objects.has(path)) {
      done(null, objects.get(path)!);
    } else {
      done(new Error('unexpected remote read'), Buffer.alloc(0));
    }
  });
  return { objects, at, series };
}

const laterSourceActivity = '2026-12-04T17:52:00.000Z';
function recordLaterActivity(objects: Map<string, Buffer>) {
  objects.set('drive/manifest.json', Buffer.from(JSON.stringify({ version: 1, createdAt: laterSourceActivity, keys: [], files: [] })));
}

beforeEach(() => { db.query.mockReset(); io.exec.mockReset(); io.question.mockReset(); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('issue-register recovery entry point', () => {
  it('acknowledges an already committed restore through its local receipt without reapplying later observations', async () => {
    vi.stubEnv('MOSAID_OPS_PROJECT', 'restored-project');
    vi.stubEnv('FILES_MASTER_KEY', 'invalid');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('numbering_register_restore_info()')) return [{ value: {
        dumpAt, project: 'restored-project', purpose: 'recovery', lineageKnown: true, held: false, ancestors: [target.generation],
      } }];
      if (sql.includes('numbering_register_target()')) return [{ value: target }];
      throw new Error('recovery must not be reapplied');
    });
    await runIssueRegister(['resume']);
    expect(log).toHaveBeenCalledWith('Checked recovery evidence already applied. Numbering is available.');
    expect(db.query).toHaveBeenCalledTimes(2);
  });

  it('refuses a drill seal on a live authority even when both project flags are supplied', async () => {
    const proof = { target, dumpAt, project: 'restored-drill', purpose: 'drill', proof: '1'.repeat(64) };
    vi.stubEnv('MOSAID_OPS_PROJECT', 'live-main');
    vi.stubEnv('MOSAID_ALLOW_DRILL_SEAL_SOURCE', 'live-main');
    vi.stubEnv('BACKUP_REMOTE', '/remote');
    db.query.mockResolvedValueOnce([{ value: { purpose: 'normal', project: null } }]);
    await expect(runIssueRegister(['seal', '--source-project', 'live-main', '--restored-project', 'restored-drill'],
      Readable.from([JSON.stringify(proof)]))).rejects.toThrow('Only an isolated disposable drill writer');
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0]?.[0]).toContain('restored_context');
  });

  it('keeps a promoted drill on the ordinary off-site box read-only', async () => {
    vi.stubEnv('MOSAID_OPS_PROJECT', 'restored-drill');
    vi.stubEnv('BACKUP_REMOTE', 'box:ordinary');
    vi.stubEnv('FILES_MASTER_KEY', 'invalid');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    db.query.mockResolvedValueOnce([{ value: {
      version: 2, lineage: target.lineage, generation: target.target, ancestors: [target.generation],
      revision: '1', observedAt: dumpAt, terminal: false, target: null, series: {},
    } }]);
    db.query.mockResolvedValueOnce([{ value: { purpose: 'drill', project: 'restored-drill' } }]);
    await runIssueRegister(['publish']);
    expect(log).toHaveBeenCalledWith('Drill writer keeps the off-site register read-only.');
  });

  it('prints the chronology and stays held when an independently checked file arrives without confirmation', async () => {
    vi.stubEnv('MOSAID_OPS_PROJECT', 'restored-project');
    vi.stubEnv('BACKUP_REMOTE', undefined);
    vi.stubEnv('FILES_MASTER_KEY', undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const counters = { version: 2, target, checkedIssuedDocuments: true, checkedPhysicalBooks: true,
      series: { documents: [], contracts: [], ledger: [], physical: [] } };
    db.query.mockImplementation(async (sql: string, inputs?: unknown[]) => {
      if (sql.includes('numbering_register_restore_info()')) return [{ value: {
        dumpAt, project: 'restored-project', purpose: 'recovery', lineageKnown: true, held: true, ancestors: [],
      } }];
      if (sql.includes('numbering_register_target()')) return [{ value: target }];
      if (sql.includes('numbering_register_resume(')) {
        expect(log).toHaveBeenCalledWith(`Source last alive UTC ${dumpAt}`);
        expect(inputs).toEqual([null, counters, true, dumpAt]);
        return [{ value: {} }];
      }
      throw new Error('unexpected database call');
    });
    await expect(runIssueRegister(['resume', '--counters-stdin'], Readable.from([JSON.stringify(counters)])))
      .rejects.toThrow('Recovery was not confirmed');
    expect(log).toHaveBeenCalledWith(`Selected dump UTC ${dumpAt}`);
    expect(log).toHaveBeenCalledWith('Register publication UTC unavailable');
    expect(log).toHaveBeenCalledWith('Register gap unavailable');
    expect(db.query).toHaveBeenCalledTimes(2);
    await runIssueRegister(['resume', '--counters-stdin', '--confirm'], Readable.from([JSON.stringify(counters)]));
    expect(db.query.mock.calls.filter(([sql]) => sql.includes('numbering_register_resume('))).toHaveLength(1);
  });

  it('returns before reading backup credentials when the database heartbeat guard suppresses writing', async () => {
    vi.stubEnv('BACKUP_REMOTE', 'box:ordinary');
    vi.stubEnv('FILES_MASTER_KEY', 'invalid');
    db.query.mockResolvedValueOnce([{ value: null }]);
    await runIssueRegister(['heartbeat']);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0]?.[0]).toContain("coalesce(restored_context->>'purpose','normal') IN ('normal','recovery')");
  });

  it('scans only after delayed counters input completes, then passes the current cutoff on a confirmed run', async () => {
    holdRestoredProject();
    const { objects, series } = await fakeOffsiteProgress();
    const counters = { version: 2, target, checkedIssuedDocuments: true, checkedPhysicalBooks: true, series };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    async function* delayedCounters() {
      yield Buffer.from(JSON.stringify(counters));
      expect(io.exec).not.toHaveBeenCalled();
      recordLaterActivity(objects);
    }
    await runIssueRegister(['resume', '--counters-stdin', '--confirm'], delayedCounters());
    expect(log).toHaveBeenCalledWith(`Source last alive UTC ${laterSourceActivity}`);
    expect(log).toHaveBeenCalledWith('Register publication trails source activity by more than 15 minutes. Checked counters are required.');
    const calls = db.query.mock.calls.filter(([sql]) => sql.includes('numbering_register_resume('));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toEqual([expect.objectContaining({ series }), counters, true, laterSourceActivity]);
    expect(io.exec.mock.calls.filter(([, args]) => args[0] === 'lsf' && args.includes('box:fixture/db/paired'))).toHaveLength(1);
  });

  it('prints changed evidence and refuses to unlock after a delayed interactive confirmation', async () => {
    holdRestoredProject();
    const { objects } = await fakeOffsiteProgress();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    io.question.mockImplementation(async () => { recordLaterActivity(objects); return 'yes'; });
    try {
      await expect(runIssueRegister(['resume'])).rejects.toThrow('Recovery evidence changed during confirmation');
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
    expect(log).toHaveBeenCalledWith(`Source last alive UTC ${dumpAt}`);
    expect(log).toHaveBeenCalledWith(`Source last alive UTC ${laterSourceActivity}`);
    expect(io.question).toHaveBeenCalledOnce();
    expect(db.query.mock.calls.some(([sql]) => sql.includes('numbering_register_resume('))).toBe(false);
  });
});
