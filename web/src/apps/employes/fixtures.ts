// Invented Employés data for tests and Playwright (no real person: names are made up and every face is a drawn
// avatar, an SVG made here). One in-memory set of workers answers workers.list and workers.save with the server's
// rules that the screens depend on: wages null without wages.view, the pay keys refused without wages.edit, a new
// employee needs a name and a face (a photo or PHOTO_PLACEHOLDER_FACE, the silhouette), a CIN / CNSS change puts the identity check back to "waiting".
import { PHOTO_PLACEHOLDER_FACE, workersList, workersSave, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';

type Worker = OpOutput<typeof workersList>[number];

export const workerId = (n: number) => `00000000-0000-4000-8000-${String(7000 + n).padStart(12, '0')}`;
export const faceFile = (n: number) => `00000000-0000-4000-9000-${String(7000 + n).padStart(12, '0')}`;

const NAMES = [
  'Brahim Démo', 'Youssef Exemple', 'Hassan Fictif', 'Said Modèle', 'Mustapha Essai', 'Rachid Test', 'Khalid Inventé',
  'Abdellah Démo', 'Omar Exemple', 'Hamid Fictif', 'Aziz Modèle', 'Driss Essai',
];
const TRADES = ['Maçon', 'Coffreur', 'Ferrailleur', 'Manœuvre', 'Électricien', 'Plombier', 'Carreleur', 'Peintre', 'Menuisier', "Chef d'équipe", 'Manœuvre', 'Maçon'];
const KINDS: Worker['workerKind'][] = ['permanent', 'journalier', 'tacheron'];
/** Invented chantiers (0106 workers.list siteId / siteName). */
export const SITES = [
  { id: '00000000-0000-4000-8000-000000007501', name: 'Chantier Démo Nord' },
  { id: '00000000-0000-4000-8000-000000007502', name: 'Chantier Exemple Sud' },
] as const;

/** Invented workers: every third one archived from the 10th on, every fourth without CNSS. */
export function demoWorkers(n = 12): Worker[] {
  return Array.from({ length: n }, (_, i) => ({
    id: workerId(i + 1),
    displayName: NAMES[i % NAMES.length]! + (i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ''),
    facePhotoPath: `file:${faceFile(i + 1)}`,
    active: !(i >= 9 && i % 3 === 0),
    workerKind: KINDS[i % 3]!,
    trade: TRADES[i % TRADES.length]!,
    idNumber: i % 4 === 3 ? null : `AB${100000 + i}`,
    cnssNumber: i % 4 === 3 ? null : `${120000000 + i}`,
    cnssState: i % 4 === 3 ? 'a_immatriculer' : 'immatricule',
    hiredOn: `2025-${String((i % 12) + 1).padStart(2, '0')}-0${(i % 9) + 1}`,
    leftOn: null,
    idDocumentId: null,
    identityStatus: i === 1 ? 'waiting' : i === 2 ? 'rejected' : 'approved',
    payBasis: KINDS[i % 3] === 'permanent' ? 'mois' : KINDS[i % 3] === 'tacheron' ? 'tache' : 'jour',
    dayRateCentimes: 20_000 + i * 1_000,
    // 0106: the chantier of the latest roll call (every fifth one never counted on a visible site)
    ...(i % 5 === 4 ? { siteId: null, siteName: null, siteLastDay: null } : { siteId: SITES[i % 2]!.id, siteName: SITES[i % 2]!.name, siteLastDay: `2026-11-${String(10 + (i % 7)).padStart(2, '0')}` }),
  }));
}

export interface WorkersOptions {
  workers?: Worker[];
  /** The caller's codes the server checks (default: employees.edit + wages.view + wages.edit). */
  permissions?: string[];
}

/** workers.list / workers.save over one in-memory set. */
/** The company's silhouette file in these fixtures (the server makes it on first use, 0198). */
export const SILHOUETTE_PATH = 'file:00000000-0000-4000-8000-00000000f00d';

export function workersServer(opts: WorkersOptions = {}) {
  const workers = (opts.workers ?? demoWorkers()).map((w) => ({ ...w }));
  const has = (c: string) => (opts.permissions ?? ['employees.view', 'employees.edit', 'wages.view', 'wages.edit']).includes(c);
  const fail = (status: number, code: string) => ({ status, body: { code } });
  const ok = (data: unknown) => ({ status: 200, body: { data } });
  let made = 0;
  const entries: FixtureEntry[] = [
    fixture(workersList, () => workers.map((w) => (has('wages.view') ? w : { ...w, payBasis: null, dayRateCentimes: null }))),
    {
      op: workersSave,
      answer: (raw) => {
        const i = raw as Partial<Worker> & { id: string | null };
        if (!has('employees.edit')) return fail(403, 'forbidden_role');
        if (('dayRateCentimes' in i || 'payBasis' in i) && !has('wages.edit')) return fail(403, 'forbidden_role');
        if (i.id === null || i.id === undefined) {
          if (!i.displayName || !i.facePhotoPath) return fail(400, 'invalid_event');
          made += 1;
          const id = `00000000-0000-4000-8000-${String(7900 + made).padStart(12, '0')}`;
          // 0198: PHOTO_PLACEHOLDER_FACE = the company's silhouette file ("photo à prendre")
          const silhouette = i.facePhotoPath === PHOTO_PLACEHOLDER_FACE;
          workers.push({ ...demoWorkers(1)[0]!, id, displayName: i.displayName, facePhotoPath: silhouette ? SILHOUETTE_PATH : i.facePhotoPath, photoMissing: silhouette, trade: i.trade ?? '', workerKind: i.workerKind ?? 'journalier', idNumber: null, cnssNumber: null, cnssState: 'a_immatriculer', identityStatus: 'none', payBasis: null, dayRateCentimes: null, hiredOn: null });
          return ok({ id });
        }
        const w = workers.find((x) => x.id === i.id);
        if (!w) return fail(404, 'not_found');
        // 0198: a face is never put back to the silhouette on an update
        if (i.facePhotoPath === PHOTO_PLACEHOLDER_FACE || i.facePhotoPath === SILHOUETTE_PATH) return fail(400, 'invalid_event');
        const { id: _id, ...fields } = i;
        Object.assign(w, fields);
        if ('idNumber' in i || 'cnssNumber' in i) w.identityStatus = 'waiting';
        if ('cnssNumber' in i) w.cnssState = i.cnssNumber ? 'immatricule' : 'a_immatriculer';
        // 0198: a real face replaces the silhouette ("photo à prendre" gone)
        if ('facePhotoPath' in i) w.photoMissing = false;
        return ok({ id: w.id });
      },
    },
  ];
  return { entries, workers };
}

const HUES = ['#5b8def', '#e67e22', '#16a085', '#8e44ad', '#c0392b', '#2c3e50'];

/** A drawn face (no photo of anybody): a coloured disc, a head, shoulders, the initials. */
export function drawnAvatarSvg(name: string, n: number): string {
  const initials = name
    .split(/\s+/)
    .map((p) => p[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const hue = HUES[n % HUES.length]!;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${hue}"/><circle cx="48" cy="38" r="18" fill="#f3d9c4"/><path d="M14 96c4-22 18-32 34-32s30 10 34 32z" fill="#ffffff" opacity="0.85"/><text x="48" y="90" font-family="sans-serif" font-size="14" text-anchor="middle" fill="${hue}">${initials}</text></svg>`;
}
