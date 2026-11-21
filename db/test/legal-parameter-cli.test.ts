import { afterAll, beforeAll, expect, it } from 'vitest';
import { parseSetLegalParameterArgs, setLegalParameter } from '../../api/src/cli/set-legal-parameter.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const args = [
  '--code', 'test_cli_figure',
  '--valid-from', '2026-01-01',
  '--value', '{"test":true,"units":2}',
  '--source-url', 'https://example.invalid/test-source',
  '--source-date', '2025-12-31',
];

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.db.close();
});

it('inserts a fake signed figure and refuses an overlapping CLI submission', async () => {
  const signed = parseSetLegalParameterArgs([
    ...args, '--valid-to', '2026-01-31',
    '--verified-by', 'Expert-comptable fictif',
    '--verified-at', '2026-01-01T00:00:00Z',
    '--verified-doc', 'test-signed-document',
  ]);
  await setLegalParameter(t.db, signed);
  await expect(setLegalParameter(t.db, signed)).rejects.toThrow('overlapping_validity');
  const overlapping = args.map((arg) => arg === '2026-01-01' ? '2026-01-31' : arg);
  await expect(setLegalParameter(t.db, parseSetLegalParameterArgs(overlapping))).rejects.toThrow('overlapping_validity');
  await expect(t.db.query(`SELECT value, verified_doc FROM app.legal_parameter_verified('test_cli_figure', '2026-01-31')`))
    .resolves.toEqual([{ value: { test: true, units: 2 }, verified_doc: 'test-signed-document' }]);
});

it('preserves JSON null and accepts unsigned rows', async () => {
  const unsigned = args.map((arg) => arg === 'test_cli_figure' ? 'test_cli_unsigned' : arg);
  await setLegalParameter(t.db, parseSetLegalParameterArgs(unsigned.map((arg) => arg === '{"test":true,"units":2}' ? 'null' : arg)));
  await expect(t.db.query(`SELECT value = 'null'::jsonb AS json_null, verified_at FROM app.legal_parameter('test_cli_unsigned', '2026-01-31')`))
    .resolves.toEqual([{ json_null: true, verified_at: null }]);
});

it('refuses malformed or incomplete input before connecting', () => {
  for (const invalid of [
    [...args, '--verified-by', 'Expert-comptable fictif'],
    [...args, '--valid-to', '2026-02-30'],
    [...args, '--valid-to', '2025-12-31'],
    [...args, '--code', 'test_duplicate_flag'],
    [...args, '--unknown', 'test_unknown_flag'],
    [...args, '--valid-to'],
    args.map((arg) => arg === '{"test":true,"units":2}' ? '{bad json}' : arg),
    args.map((arg) => arg === 'https://example.invalid/test-source' ? 'file:///test-source' : arg),
  ]) {
    expect(() => parseSetLegalParameterArgs(invalid)).toThrow('invalid_input');
  }
});
