// Poste de travail pure helpers: the next job, my work, a step's state for me, progress, the number pad, the item
// search, refusals and the event-id rule.
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { posteServer, PS_ITEMS, PS_RUNS, PS_STEPS, PS_WORKERS } from '../fixtures';
import { findStep, matchItems, myWork, nextJob, padQty, pressKey, progress, qtyText, refusalOf, runRef, stepState, type Board, type PadKey } from '../logic';
import { resetPending, withEvent } from '../events';

const board = (): Board => posteServer().board();
const typed = (keys: PadKey[]) => keys.reduce((t, k) => pressKey(t, k), '');

describe('next job', () => {
  it('skips a run whose next step is taken and picks the oldest run whose first open step is free', () => {
    // tente 3x3: Découpe done, Soudure taken by Hamid -> the tente 6x3's Découpe
    const j = nextJob(board());
    expect(j?.run.runId).toBe(PS_RUNS.tente6);
    expect(j?.step.stepId).toBe(PS_STEPS.tente6Decoupe);
  });

  it('a run with every step done is skipped; none left -> null', () => {
    const b = board().map((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, running: [], done: true })) }));
    expect(nextJob(b)).toBeNull();
    expect(nextJob([])).toBeNull();
  });

  it('runs are taken oldest first whatever the order sent', () => {
    const b = board().reverse();
    expect(nextJob(b)?.run.runId).toBe(PS_RUNS.tente6);
  });
});

describe('my work, states, progress', () => {
  it('the steps I am on now', () => {
    expect(myWork(board(), PS_WORKERS.hamid.id).map((j) => j.step.stepId)).toEqual([PS_STEPS.tente3Soudure]);
    expect(myWork(board(), PS_WORKERS.youssef.id)).toEqual([]);
  });

  it('a step for me: mine / busy / done / todo', () => {
    const b = board();
    const me = PS_WORKERS.youssef.id;
    expect(stepState(findStep(b, PS_RUNS.tente3, PS_STEPS.tente3Soudure)!, PS_WORKERS.hamid.id)).toBe('mine');
    expect(stepState(findStep(b, PS_RUNS.tente3, PS_STEPS.tente3Soudure)!, me)).toBe('busy');
    expect(stepState(findStep(b, PS_RUNS.tente3, PS_STEPS.tente3Decoupe)!, me)).toBe('done');
    expect(stepState(findStep(b, PS_RUNS.tente3, PS_STEPS.tente3Peinture)!, me)).toBe('todo');
    expect(findStep(b, PS_RUNS.tente3, PS_STEPS.tente6Decoupe)).toBeNull();
  });

  it('progress counts done steps; the run number and quantity as Fabrication shows them', () => {
    const t = board().find((r) => r.runId === PS_RUNS.tente3)!;
    expect(progress(t)).toEqual({ done: 1, total: 5 });
    expect(runRef(t)).toBe('2026/0007');
    expect(qtyText('12.500')).toBe('12,5');
    expect(qtyText('3')).toBe('3');
  });
});

describe('number pad', () => {
  it('digits, one comma, 3 decimals at most, erase', () => {
    expect(typed(['1', '2', ',', '5'])).toBe('12,5');
    expect(typed([',', '5'])).toBe('0,5');
    expect(typed(['0', '0', '7'])).toBe('7');
    expect(typed(['1', ',', ',', '2'])).toBe('1,2');
    expect(typed(['1', ',', '2', '3', '4', '5'])).toBe('1,234');
    expect(typed(['1', '2', 'back'])).toBe('1');
    expect(typed(['back'])).toBe('');
    expect(typed(['9', '9', '9', '9', '9', '9', '9', '9'])).toBe('9999999');
  });

  it('the quantity sent: above zero only', () => {
    expect(padQty('12,5')).toBe(12.5);
    expect(padQty('3,')).toBe(3);
    expect(padQty('0')).toBeNull();
    expect(padQty('0,')).toBeNull();
    expect(padQty('')).toBeNull();
  });
});

describe('items', () => {
  it('active items only, by name; the search ignores accents and case and reads the code', () => {
    expect(matchItems(PS_ITEMS, '').map((i) => i.name)).toEqual(['Bâche PVC 3 m × 3 m', 'Peinture antirouille grise', 'Tôle acier 2 mm', 'Tube acier 40 × 40 mm', 'Vis autoperceuse 4,8 × 19']);
    expect(matchItems(PS_ITEMS, 'ACIER').map((i) => i.name)).toEqual(['Tôle acier 2 mm', 'Tube acier 40 × 40 mm']);
    expect(matchItems(PS_ITEMS, 'bache 3 m').map((i) => i.name)).toEqual(['Bâche PVC 3 m × 3 m']);
    expect(matchItems(PS_ITEMS, 'it-0202').map((i) => i.name)).toEqual(['Vis autoperceuse 4,8 × 19']);
    expect(matchItems(PS_ITEMS, 'ancienne')).toEqual([]);
  });
});

describe('refusals and event ids', () => {
  it('codes in plain categories', () => {
    expect(refusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(refusalOf(new ApiFailure(503, 'other' as never))).toBe('network');
    expect(refusalOf(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(refusalOf(new ApiFailure(409, 'run_closed' as never))).toBe('run_closed');
    expect(refusalOf(new Error('x'))).toBe('other');
  });

  it('same key: the same id and phone clock after a network failure, a new one after a sure refusal or a success', async () => {
    resetPending();
    const ids: string[] = [];
    const stamps: string[] = [];
    const record = (fail?: ApiFailure) => (id: string, stamp: string) => {
      ids.push(id);
      stamps.push(stamp);
      return fail ? Promise.reject(fail) : Promise.resolve(id);
    };
    await expect(withEvent('k', record(new ApiFailure(0, 'network')))).rejects.toBeInstanceOf(ApiFailure);
    await withEvent('k', record());
    expect(ids[1]).toBe(ids[0]);
    expect(stamps[1]).toBe(stamps[0]);
    await expect(withEvent('k', record(new ApiFailure(409, 'run_closed' as never)))).rejects.toBeInstanceOf(ApiFailure);
    await withEvent('k', record());
    expect(new Set(ids).size).toBe(3);
  });
});
