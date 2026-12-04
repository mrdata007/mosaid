import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runIssueRegister } from '../src/cli/issue-register.js';

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../src/cli/pg-db.js', () => ({
  openAdminDb: async () => ({ query: db.query, close: async () => undefined }),
  requireEnv: () => 'synthetic-database',
}));

const target = {
  version: 1, lineage: '11111111-1111-1111-1111-111111111111',
  generation: '22222222-2222-2222-2222-222222222222', target: '33333333-3333-3333-3333-333333333333',
};
const dumpAt = '2026-12-04T13:50:00.000Z';

beforeEach(() => { db.query.mockReset(); });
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
});
