// Poste de travail (plan 4 Block B, shop floor; Mosaid only, no Odoo reference): pure helpers of the worker's
// screen on the shared shop phone. The board (shopfloor.board) says which runs are open, their steps in order,
// who is on each step now and which steps are done; this file only picks and counts from it. No stock figure, no
// price, no cost is ever read here (the board does not send any).
import type { itemsList, shopfloorBoard, OpOutput } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { normalizeNumberText } from '../../views/form/parse';

export type Board = OpOutput<typeof shopfloorBoard>;
export type BoardRun = Board[number];
export type BoardStep = BoardRun['steps'][number];
export type Item = OpOutput<typeof itemsList>[number];

/** "2026/0007": the run's number as the Fabrication app shows it (copy of fabrication/ordres.tsx runRef, so this chunk stays small). */
export const runRef = (r: { number: number; year: number }) => `${r.year}/${String(r.number).padStart(4, '0')}`;

/** "12.500" -> "12,5" (copy of views/form/parse.ts qtyInput: the server's decimal laid out the French way). */
export function qtyText(decimal: string): string {
  const [i, f = ''] = decimal.split('.');
  const frac = f.replace(/0+$/, '');
  return frac ? `${i},${frac}` : (i ?? '0');
}

/** "2. Assemblage": a step with its place in the run. */
export const stepLabel = (s: { position: number; name: string }) => `${s.position}. ${s.name}`;

/** The steps in their order (position). */
export function stepsInOrder(run: BoardRun): BoardStep[] {
  return [...run.steps].sort((a, b) => a.position - b.position);
}

/** The runs oldest first (the board sends them so; kept here so the screen never depends on it). */
export function runsInOrder(board: Board): BoardRun[] {
  return [...board].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.year - b.year || a.number - b.number));
}

/** "2/4 étapes": done steps of a run and its step count. */
export function progress(run: BoardRun): { done: number; total: number } {
  return { done: run.steps.filter((s) => s.done).length, total: run.steps.length };
}

export type StepState = 'mine' | 'busy' | 'done' | 'todo';

/** What a step is for ME: I am on it / someone else is / done / to do. */
export function stepState(step: BoardStep, me: string): StepState {
  if (step.running.includes(me)) return 'mine';
  if (step.running.length > 0) return 'busy';
  return step.done ? 'done' : 'todo';
}

export interface Job {
  run: BoardRun;
  step: BoardStep;
}

/** The steps I am on now (oldest run first, then step order). */
export function myWork(board: Board, me: string): Job[] {
  return runsInOrder(board).flatMap((run) => stepsInOrder(run).filter((s) => s.running.includes(me)).map((step) => ({ run, step })));
}

/**
 * The next job: the oldest open run whose first not-done step nobody is on (a run whose next step is taken
 * already is somebody's work; a run with every step done waits for the office to close it).
 */
export function nextJob(board: Board): Job | null {
  for (const run of runsInOrder(board)) {
    const step = stepsInOrder(run).find((s) => !s.done);
    if (step && step.running.length === 0) return { run, step };
  }
  return null;
}

/** A step of the board by its run and step ids (null: closed, cancelled or removed since). */
export function findStep(board: Board | undefined, runId: string, stepId: string): BoardStep | null {
  return board?.find((r) => r.runId === runId)?.steps.find((s) => s.stepId === stepId) ?? null;
}

// ---- the number pad of a material line ----

export type PadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | ',' | 'back';
export const PAD_KEYS: readonly PadKey[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'back'];
/** At most 7 digits before the comma and 3 after (a workshop quantity, never more precise than a gram / mm). */
const INT_MAX = 7;
const FRAC_MAX = 3;

/** The text of the pad after one key ("" = nothing typed). Keys that would make a wrong number do nothing. */
export function pressKey(text: string, key: PadKey): string {
  if (key === 'back') return text.slice(0, -1);
  const [int = '', frac] = text.split(',');
  if (key === ',') return frac !== undefined ? text : `${int || '0'},`;
  if (frac !== undefined) return frac.length >= FRAC_MAX ? text : `${text}${key}`;
  if (int === '0') return key; // "0" then "5" -> "5"
  return int.length >= INT_MAX ? text : `${text}${key}`;
}

/** The pad's text as the number usages.propose takes (Qty), or null when it is not above zero. */
export function padQty(text: string): number | null {
  text = normalizeNumberText(text, ',');
  if (!/^[0-9]+(,[0-9]*)?$/.test(text)) return null;
  const n = Number(text.replace(',', '.').replace(/\.$/, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// ---- the item grid ----

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Active items whose name or code holds every word typed (accents and case ignored), by name. */
export function matchItems(items: readonly Item[], query: string): Item[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return items
    .filter((i) => i.active && words.every((w) => fold(`${i.name} ${i.code}`).includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

// ---- refusals said in plain French ----

export const REFUSALS = ['network', 'forbidden', 'not_found', 'run_closed', 'invalid_input', 'invalid_event', 'other'] as const;
export type Refusal = (typeof REFUSALS)[number];

export function refusalOf(e: unknown): Refusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  if (e.status === 404) return 'not_found';
  if (e.code === 'invalid_transition') return 'run_closed';
  return (REFUSALS as readonly string[]).includes(e.code) ? (e.code as Refusal) : 'other';
}

/**
 * Refusals certain to have written nothing: only these give the next attempt a new event id (rule of the
 * Pointage events.ts / Comptabilité money.tsx). network, invalid_event and unknown answers keep it.
 */
export const NOTHING_WRITTEN: readonly Refusal[] = ['forbidden', 'not_found', 'run_closed', 'invalid_input'];
