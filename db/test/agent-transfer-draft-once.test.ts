import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

it('replays a transfer proposal across migration reapplication without moving stock', async () => {
  const db = await createTestDb();
  try {
    const c = await seedInvoicing(db, 'Transfer draft replay');
    const [target] = await db.asUser(c.as('owner'), q => q<{ id: string }>(
      'SELECT app.save_location($1::jsonb) AS id', [JSON.stringify({ kind: 'warehouse', name: 'Nord' })]));
    const event = randomUUID();
    const draft = (qty = 2, role: 'rep' | 'owner' = 'owner') => db.asUser(c.as(role), q => q<{ id: string }>(
      'SELECT app.ai_draft_transfer_create_once($1,$2,$3,$4::jsonb,NULL) AS id',
      [event, c.cat.warehouse, target!.id, JSON.stringify([{ item_id: c.cat.wood, batch_id: null, qty_base: qty }])]));
    const movements = () => db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1 ORDER BY seq', [c.co.companyId]));
    const before = await movements();
    const first = await draft();
    await db.db.exec(readFileSync(new URL('../migrations/1552_ai_draft_transfer_create_once.sql', import.meta.url), 'utf8'));
    expect(await draft()).toEqual(first);
    await expect(draft(3)).rejects.toThrow('invalid_event');
    await expect(draft(2, 'rep')).rejects.toThrow('forbidden_role');
    expect(await db.asAdmin(q => q("SELECT id, status FROM ai_drafts WHERE company_id=$1 AND kind='transfer'", [c.co.companyId])))
      .toEqual([{ id: first[0]!.id, status: 'proposed' }]);
    expect(await movements()).toEqual(before);
  } finally {
    await db.db.close();
  }
}, 600_000);
