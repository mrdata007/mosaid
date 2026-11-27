// Invented Poste de travail "server" for tests and Playwright (no company data, no real person's photo): a small
// metal workshop with four open runs (made-up products in the style of real ones: long names with their sizes),
// four workers (no face photo: the screen draws their initial), a few items and units. The answers follow the
// database (0150): a start puts the worker on the step and opens a done step again; a pause takes him off; Terminé
// takes him off and marks the step done once nobody is on it; a tap that changes nothing (start while on it, pause
// while off) still answers an id. Same clientEventId + same content = the first answer; other content =
// invalid_event. A closed run refuses every write (run_closed). Material lines are only PROPOSED (kept in
// `proposals`, no stock moves). Photos are `file:<id>` the e2e answers with drawn placeholder SVGs.
import {
  employeesFaces,
  itemsList,
  shopfloorBoard,
  stepsDone,
  stepsRecord,
  unitsList,
  usagesPropose,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const psRunId = (n: number) => id('8090', n);
export const psStepId = (n: number) => id('8091', n);
export const psWorkerId = (n: number) => id('8092', n);
export const psItemId = (n: number) => id('8093', n);
export const psUnitId = (n: number) => id('8094', n);
/** Photo file ids (product 1-9, step 11-99, item 101-199): the e2e draws a plain coloured SVG for each. */
export const psPhotoId = (n: number) => id('8095', n);
const photo = (n: number) => `file:${psPhotoId(n)}`;

/** "Now" of the tests and the e2e clock: 19/11/2026 10:00 (Casablanca = UTC+1). */
export const POSTE_NOW = '2026-11-19T09:00:00Z';

export const PS_WORKERS = {
  youssef: { id: psWorkerId(1), displayName: 'Youssef Amrani', facePhotoPath: '' },
  hamid: { id: psWorkerId(2), displayName: 'Hamid Tazi', facePhotoPath: '' },
  rachid: { id: psWorkerId(3), displayName: 'Rachid Fassi', facePhotoPath: '' },
  khadija: { id: psWorkerId(4), displayName: 'Khadija Alami', facePhotoPath: '' },
} as const;

export const PS_RUNS = { tente3: psRunId(1), tente6: psRunId(2), estrade: psRunId(3), porte: psRunId(4) } as const;
export const PS_STEPS = {
  tente3Decoupe: psStepId(11),
  tente3Soudure: psStepId(12),
  tente3Peinture: psStepId(13),
  tente3Montage: psStepId(14),
  tente3Controle: psStepId(15),
  tente6Decoupe: psStepId(21),
  tente6Montage: psStepId(22),
  estradeDecoupe: psStepId(31),
  estradeSoudure: psStepId(32),
  estradePeinture: psStepId(33),
  porteDecoupe: psStepId(41),
  porteSoudure: psStepId(42),
  portePeinture: psStepId(43),
  porteControle: psStepId(44),
} as const;

export const PS_UNITS: OpOutput<typeof unitsList> = [
  { id: psUnitId(1), code: 'pièce', icon: null },
  { id: psUnitId(2), code: 'm', icon: null },
  { id: psUnitId(3), code: 'kg', icon: null },
  { id: psUnitId(4), code: 'L', icon: null },
];

const item = (n: number, code: string, name: string, unit: number, active = true): OpOutput<typeof itemsList>[number] => ({
  id: psItemId(n),
  code,
  name,
  photoPath: photo(100 + n),
  baseUnitId: psUnitId(unit),
  minQtyBase: null,
  tracksBatches: false,
  active,
  // the screen never shows these (no stock figure, no price on the shop floor)
  qtyBase: '120',
  salePriceCentimes: null,
  saleVatRateBp: null,
  invoicePolicy: 'order',
});

export const PS_ITEMS: OpOutput<typeof itemsList> = [
  item(1, 'IT-0201', 'Tube acier 40 × 40 mm', 2),
  item(2, 'IT-0202', 'Vis autoperceuse 4,8 × 19', 1),
  item(3, 'IT-0203', 'Peinture antirouille grise', 4),
  item(4, 'IT-0204', 'Tôle acier 2 mm', 3),
  item(5, 'IT-0205', 'Bâche PVC 3 m × 3 m', 1),
  item(6, 'IT-0206', 'Ancienne bâche bleue', 1, false),
];

interface Step {
  stepId: string;
  position: number;
  name: string;
  photoPath: string;
  running: string[];
  /** A done mark came after the last start (the step is done once nobody is on it). */
  doneMark: boolean;
}

interface Run {
  runId: string;
  number: number;
  year: number;
  quantity: string;
  createdAt: string;
  productId: string;
  productName: string;
  productPhotoPath: string;
  steps: Step[];
  open: boolean;
}

const step = (n: number, position: number, name: string, running: string[] = [], doneMark = false): Step => ({ stepId: psStepId(n), position, name, photoPath: photo(n), running, doneMark });

const run = (n: number, number: number, quantity: string, createdAt: string, productName: string, steps: Step[]): Run => ({
  runId: psRunId(n),
  number,
  year: 2026,
  quantity,
  createdAt,
  productId: id('8096', n),
  productName,
  productPhotoPath: photo(n),
  steps,
  open: true,
});

/** Made-up products in the style of a metal workshop's (long names with their sizes). */
function demoRuns(): Run[] {
  return [
    run(1, 7, '3', '2026-11-17T08:00:00Z', 'Tente pliante 3 m × 3 m', [step(11, 1, 'Découpe', [], true), step(12, 2, 'Soudure', [PS_WORKERS.hamid.id]), step(13, 3, 'Peinture'), step(14, 4, 'Montage'), step(15, 5, 'Contrôle')]),
    run(2, 8, '2', '2026-11-18T08:00:00Z', 'Tente structure 6 m × 3 m', [step(21, 1, 'Découpe'), step(22, 2, 'Montage')]),
    run(3, 9, '12.5', '2026-11-19T07:30:00Z', 'Estrade 200 × 100 cm', [step(31, 1, 'Découpe'), step(32, 2, 'Soudure'), step(33, 3, 'Peinture')]),
    run(4, 10, '1', '2026-11-19T08:15:00Z', 'Porte de sécurité 90 × 210 cm avec serrure 3 points', [step(41, 1, 'Découpe'), step(42, 2, 'Soudure'), step(43, 3, 'Peinture'), step(44, 4, 'Contrôle')]),
  ];
}

export interface PosteOptions {
  /** No open run at all (empty state). */
  empty?: boolean;
  /** No active employee (empty "Qui êtes-vous ?"). */
  noFaces?: boolean;
  /** W2-E: every run is made for this store (shopfloor.board locationId); default none (the default warehouse). */
  store?: string;
}

export type Proposal = Omit<OpInput<typeof usagesPropose>, 'clientEventId'> & { id: string };

export function posteServer(opts: PosteOptions = {}) {
  const runs: Run[] = opts.empty ? [] : demoRuns();
  const proposals: Proposal[] = [];
  const events = new Map<string, { hash: string; answer: Answer }>();
  let seq = 1;
  const nextId = () => id('8097', seq++);

  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  /** Same event id: same content -> the first answer; other content -> invalid_event. */
  const once = (eventId: string, content: unknown, run: () => Answer): Answer => {
    const hash = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.hash === hash ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    if (answer.status === 200) events.set(eventId, { hash, answer });
    return answer;
  };
  const worker = (eid: string) => Object.values(PS_WORKERS).some((w) => w.id === eid);
  const runOf = (rid: string) => runs.find((r) => r.runId === rid);

  /** The step tap of the database: start / finish, done = finish + done mark. */
  const tap = (rid: string, sid: string, eid: string, kind: 'start' | 'finish' | 'done'): Answer => {
    const r = runOf(rid);
    if (!r || !worker(eid)) return fail(404, 'not_found');
    if (!r.open) return fail(409, 'run_closed');
    const s = r.steps.find((x) => x.stepId === sid);
    if (!s) return fail(404, 'not_found');
    if (kind === 'start') {
      if (!s.running.includes(eid)) s.running.push(eid);
      s.doneMark = false;
    } else {
      s.running = s.running.filter((x) => x !== eid);
      if (kind === 'done') s.doneMark = true;
    }
    return ok({ id: nextId() });
  };

  const board = (): OpOutput<typeof shopfloorBoard> =>
    runs
      .filter((r) => r.open)
      .map((r) => ({
        runId: r.runId,
        number: r.number,
        year: r.year,
        quantity: r.quantity,
        createdAt: r.createdAt,
        locationId: opts.store ?? null,
        productId: r.productId,
        productName: r.productName,
        productPhotoPath: r.productPhotoPath,
        steps: r.steps.map((s) => ({ stepId: s.stepId, position: s.position, name: s.name, photoPath: s.photoPath, running: [...s.running], done: s.doneMark && s.running.length === 0 })),
      }));

  const entries: FixtureEntry[] = [
    fixture(shopfloorBoard, board),
    fixture(employeesFaces, () => (opts.noFaces ? [] : Object.values(PS_WORKERS).map((w) => ({ ...w })))),
    fixture(itemsList, () => PS_ITEMS),
    fixture(unitsList, () => PS_UNITS),
    {
      op: stepsRecord,
      answer: (raw) => {
        const i = raw as OpInput<typeof stepsRecord>;
        const { clientEventId, ...content } = i;
        return once(clientEventId, content, () => tap(i.runId, i.stepId, i.employeeId, i.kind));
      },
    },
    {
      op: stepsDone,
      answer: (raw) => {
        const i = raw as OpInput<typeof stepsDone>;
        const { clientEventId, ...content } = i;
        return once(clientEventId, { done: true, ...content }, () => tap(i.runId, i.stepId, i.employeeId, 'done'));
      },
    },
    {
      op: usagesPropose,
      answer: (raw) => {
        const i = raw as OpInput<typeof usagesPropose>;
        const { clientEventId, ...content } = i;
        return once(clientEventId, content, () => {
          const r = runOf(i.runId);
          if (!r || !worker(i.employeeId) || !PS_ITEMS.some((x) => x.id === i.itemId)) return fail(404, 'not_found');
          if (!r.open) return fail(409, 'run_closed');
          if (!(i.qty > 0)) return fail(400, 'invalid_input');
          const p = { id: nextId(), ...content };
          proposals.push(p);
          return ok({ id: p.id });
        });
      },
    },
  ];

  return {
    entries,
    proposals,
    /** What the board says now (tests). */
    board,
    /** Another phone's tap (tests: the board changes behind the screen). */
    tapElsewhere: (rid: string, sid: string, eid: string, kind: 'start' | 'finish' | 'done') => tap(rid, sid, eid, kind),
    /** The office closes a run. */
    closeRun: (rid: string) => {
      const r = runOf(rid);
      if (r) r.open = false;
    },
  };
}

/** A plain coloured SVG for a photo id (the e2e's /v1/files/<id> answer): no picture of anybody. */
export function photoSvg(fileId: string): string {
  const n = Number(fileId.slice(-4)) || 0;
  const hues = [205, 30, 140, 280, 10, 175, 55, 320];
  const hue = hues[n % hues.length]!;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue} 45% 82%)"/><rect x="14" y="22" width="36" height="24" rx="3" fill="hsl(${hue} 40% 52%)"/><rect x="18" y="16" width="28" height="6" rx="2" fill="hsl(${hue} 40% 40%)"/></svg>`;
}
