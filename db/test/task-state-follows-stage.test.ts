// 0940 (G12): one status for a Projet task, its board column. The rows the old "État" field left out of step are
// aligned as a drag to their own column would: open state in a closing column -> done; done in an open column ->
// in_progress. Cancelled tasks, open tasks in open columns and done tasks in a closing column are left as they are;
// no row is deleted and no task changes column or position. Running it again changes nothing.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let project = '';
const stage: Record<string, string> = {};

const owner = (): UserCtx => ({ userId: A.userIds.owner, companyId: A.companyId });
const migration = () => readFileSync(join(import.meta.dirname, '..', 'migrations', '0940_task_state_follows_stage.sql'), 'utf8');

async function task(title: string, column: string): Promise<string> {
  const rows = await t.asUser(owner(), (q) =>
    q<{ id: string }>(`SELECT app.task_create_once($1, $2, $3, $4, '{}'::jsonb)::text AS id`, [randomUUID(), project, title, stage[column]]),
  );
  return rows[0]!.id;
}

/** What the old "État" field could leave: any state, whatever the column (closed_at as its CHECK requires). */
const forceState = (id: string, state: string) =>
  t.asAdmin((q) =>
    q(`UPDATE project_tasks SET state = $2, closed_at = CASE WHEN $2 IN ('done', 'cancelled') THEN coalesce(closed_at, now()) END WHERE id = $1`, [id, state]),
  );

type Row = { title: string; column: string; state: string; closed: boolean; position: number };
const rows = () =>
  t.asAdmin((q) =>
    q<Row>(
      `SELECT t.title, s.name AS column, t.state, t.closed_at IS NOT NULL AS closed, t.position
         FROM project_tasks t JOIN project_task_stages s ON s.id = t.stage_id
        WHERE t.project_id = $1 ORDER BY t.title`,
      [project],
    ),
  );

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier G12');
  project = (
    await t.asUser(owner(), (q) => q<{ id: string }>(`SELECT app.project_create_once($1, 'Cuisine', 'placeholder:web', '{}'::jsonb)::text AS id`, [randomUUID()]))
  )[0]!.id;
  for (const s of await t.asAdmin((q) => q<{ id: string; name: string }>('SELECT id::text, name FROM project_task_stages WHERE project_id = $1', [project]))) {
    stage[s.name] = s.id;
  }
});

afterAll(async () => {
  await t.db.close();
});

describe('0940: a task state follows its board column', () => {
  it('aligns only the rows out of step, like a drag to their own column; nothing deleted or moved; idempotent', async () => {
    const ids = {
      todoDone: await task('a À faire marquée Terminé', 'À faire'),
      todoOpen: await task('b À faire en cours', 'À faire'),
      todoApproved: await task('c À faire approuvée', 'À faire'),
      todoCancelled: await task('d À faire annulée', 'À faire'),
      doneOpen: await task('e Terminé marquée En cours', 'Terminé'),
      doneChanges: await task('f Terminé changements demandés', 'Terminé'),
      doneDone: await task('g Terminé terminée', 'Terminé'),
      doneCancelled: await task('h Terminé annulée', 'Terminé'),
    };
    await forceState(ids.todoDone, 'done');
    await forceState(ids.todoApproved, 'approved');
    await forceState(ids.todoCancelled, 'cancelled');
    await forceState(ids.doneOpen, 'in_progress');
    await forceState(ids.doneChanges, 'changes_requested');
    await forceState(ids.doneCancelled, 'cancelled');
    const before = await rows();

    await t.db.exec(migration());
    const after = await rows();

    expect(after.map((r) => [r.title, r.column, r.state, r.closed])).toEqual([
      ['a À faire marquée Terminé', 'À faire', 'in_progress', false],
      ['b À faire en cours', 'À faire', 'in_progress', false],
      ['c À faire approuvée', 'À faire', 'approved', false],
      ['d À faire annulée', 'À faire', 'cancelled', true],
      ['e Terminé marquée En cours', 'Terminé', 'done', true],
      ['f Terminé changements demandés', 'Terminé', 'done', true],
      ['g Terminé terminée', 'Terminé', 'done', true],
      ['h Terminé annulée', 'Terminé', 'cancelled', true],
    ]);
    // same rows, same columns, same positions
    expect(after.map((r) => [r.title, r.column, r.position])).toEqual(before.map((r) => [r.title, r.column, r.position]));

    await t.db.exec(migration());
    expect(await rows()).toEqual(after);
  });
});
