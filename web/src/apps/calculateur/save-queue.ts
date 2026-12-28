// Calculateur — the saves of one calculation go one after the other. Each field saves itself when left (blur), so a
// person who types a quantity and then a price quickly sends two saves before the screen has read the first answer.
// Both would carry the same starting revision and the second would come back « stale » (« Quelqu'un a modifié ce
// calcul ») although nobody else touched it. Here the second save waits for the first answer and starts from the
// revision that answer gave, but only when the screen started from a revision this same browser produced: a change
// made by someone else meanwhile is never skipped and still answers « stale ».
import type { CalcLinePatch } from '@erp/contract';

type Pending = { change: Partial<CalcLinePatch>; after: number | null; token: number };
type Queue = {
  tail: Promise<unknown>;
  /** Our own saves: revision sent -> revision answered. */
  next: Map<number, number>;
  /** Line changes sent by this screen that the screen has not read back yet (by line id). */
  lines: Map<string, Pending>;
  /** Saves that were refused or lost, counted. */
  failures: number;
};

const queues = new Map<string, Queue>();
let tokens = 0;

function queueOf(id: string): Queue {
  let q = queues.get(id);
  if (!q) {
    q = { tail: Promise.resolve(), next: new Map(), lines: new Map(), failures: 0 };
    queues.set(id, q);
  }
  return q;
}

/** How many saves of this calculation have failed: who must not act on older figures compares two readings. */
export const failedSaves = (id: string): number => queues.get(id)?.failures ?? 0;

/** The revision to send: the screen's, moved forward through our own saves only. */
export function ownRevision(id: string, screenRevision: number): number {
  const q = queues.get(id);
  let r = screenRevision;
  for (let i = 0; q && q.next.has(r) && i < 1000; i++) r = q.next.get(r)!;
  return r;
}

/**
 * Runs one save after the previous saves of the same calculation have answered (a failed one does not block the
 * next). `send` gets the revision to use and gives back the revision the server answered.
 */
export function queueSave(id: string, screenRevision: number, send: (revision: number) => Promise<number>): Promise<number> {
  const q = queueOf(id);
  const job = q.tail.then(async () => {
    const from = ownRevision(id, screenRevision);
    let to: number;
    try {
      to = await send(from);
    } catch (e) {
      q.failures += 1;
      throw e;
    }
    if (to !== from) q.next.set(from, to);
    if (q.next.size > 500) for (const k of [...q.next.keys()].slice(0, 250)) q.next.delete(k);
    return to;
  });
  q.tail = job.catch(() => undefined);
  return job;
}

const sameInputs = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * A line is saved whole (calc.save upserts the full row), built from what the screen shows. When an earlier change of
 * the same line is still on its way (or answered but not read back), the screen's row is old: put that change back
 * in, so the second edit never undoes the first. Inputs are merged key by key (only the keys this edit changed).
 */
export function lineWithPending(id: string, screenRevision: number, base: CalcLinePatch, change: Partial<CalcLinePatch>): { patch: CalcLinePatch; done: (to: number | null) => void } {
  const q = queueOf(id);
  const old = q.lines.get(base.id);
  const live = old && (old.after === null || old.after > screenRevision) ? old.change : {};
  const changedInputs = change.inputs
    ? Object.fromEntries(Object.entries(change.inputs).filter(([k, v]) => !sameInputs(v, base.inputs[k])))
    : undefined;
  const inputs = live.inputs || changedInputs ? { ...base.inputs, ...live.inputs, ...changedInputs } : undefined;
  const merged: Partial<CalcLinePatch> = { ...live, ...change, ...(inputs ? { inputs } : {}) };
  const token = ++tokens;
  q.lines.set(base.id, { change: merged, after: null, token });
  return {
    patch: { ...base, ...merged },
    done: (to) => {
      const cur = q.lines.get(base.id);
      if (!cur || cur.token !== token) return;
      if (to === null) q.lines.delete(base.id);
      else cur.after = to;
    },
  };
}

/** Tests only: forget every queue. */
export function resetSaveQueues() {
  queues.clear();
}
