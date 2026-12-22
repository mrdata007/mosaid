// The API's day and hour of Morocco on a Node whose zone data is older than 2026-09-20 (24.13 still says UTC+1): from
// 23:00 to midnight it dated exports, payslips and mails tomorrow. They read @erp/contract (moroccoDay, moroccoFormat).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { oldMoroccoZoneData } from '../../contract/test/old-zone-data.js';

const LATE = '2026-11-30T23:30:00Z'; // still 30 November in Morocco
const late = new Date(LATE);

describe('a Node with the old data on 30 November 2026 at 23:30', () => {
  let restore = () => {};
  beforeAll(() => {
    restore = oldMoroccoZoneData();
  });
  afterAll(() => restore());

  // Each file is loaded here, once the data is old: some of them make their formatters on load.
  it.each<[string, () => Promise<unknown>, unknown]>([
    ['export cells', async () => (await import('../src/export/columns.js')).localDate(LATE, true), '30/11/2026 23:30:00'],
    ['a cell from before the change keeps its UTC+1', async () => (await import('../src/export/columns.js')).localDate('2026-07-01T23:30:00Z', true), '02/07/2026 00:30:00'],
    ['payslip delivery day', async () => (await import('../src/pdf/payslip.js')).casablancaDay(LATE), '30/11/2026'],
    ['notice importer: day', async () => (await import('../src/notices/config.js')).casablancaDay(late), '2026-11-30'],
    ['notice importer: hour', async () => (await import('../src/notices/config.js')).casablancaHour(late), 23],
    ['voice assistant: today', async () => (await import('../src/voice-chat/prompt.js')).casablancaDate(late), 'lundi 30 novembre 2026'],
    ['activation mail: last day', async () => (await import('../src/auth/activation-mail.js')).expiryDay(late), '30/11/2026'],
    ['demo requests file', async () => (await import('../src/admin/demo-routes.js')).exportFileName(late), 'demandes-demo-2026-11-30.csv'],
    ['mails may leave at 20:30', async () => (await import('../src/admin/activation-job.js')).inSendingHours(new Date('2026-11-30T20:30:00Z')), true],
    ['mails wait at 07:30', async () => (await import('../src/admin/activation-job.js')).inSendingHours(new Date('2026-11-30T07:30:00Z')), false],
  ])('%s', async (_name, read, value) => {
    expect(await read()).toEqual(value);
  });

  it('access sheet: valid until', async () => {
    const { sheetLines } = await import('../src/cli/onboarding.js');
    const text = sheetLines({ login: '+212600000000', temporaryPassword: 'x', expiresAt: LATE }, 'https://app.example.com').join('\n');
    expect(text).toContain('30 novembre 2026 à 23:30');
  });
});

it("no other file asks this Node for Morocco: moroccoDay or moroccoFormat instead (PostgreSQL's AT TIME ZONE is fine)", () => {
  const api = fileURLToPath(new URL('../', import.meta.url));
  // The one probe left on purpose: the notice reader and the finance worker refuse to start on old data.
  const PROBE = join('src', 'notice-reader', 'tz.ts');
  const files = ['src', 'tools'].flatMap((dir) => (readdirSync(join(api, dir), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)));
  expect(files.length).toBeGreaterThan(100);
  const asking = files.filter((f) => /['"`]Africa\/Casablanca['"`]/.test(readFileSync(join(api, f), 'utf8').replaceAll("AT TIME ZONE 'Africa/Casablanca'", '')));
  expect(asking).toEqual([PROBE]);
});
