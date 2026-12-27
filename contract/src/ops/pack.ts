// The construction pack (0175): one company switch for Chantiers, Pointage, site stores / site requests
// and Marchés. Off hides, never deletes: me.permissions leaves the pack's codes out, and the API
// refuses every op of the pack with 403 pack_off (api/src/executor.ts), before its SQL runs.
import { z } from 'zod';
import { defineOp } from '../op.js';

/**
 * The pack's permission codes: me.permissions leaves them out while the pack is off (the same list as
 * app.construction_pack_codes() in 0175; api/test/construction-pack.test.ts keeps them equal).
 */
export const CONSTRUCTION_PACK_CODES: readonly string[] = Object.freeze([
  'sites.view',
  'sites.view_all',
  'sites.manage',
  'site_requests.draft',
  'attendance.draft',
  'attendance.approve',
  'tenders.view',
  'tenders.manage',
  'tenders.submit',
  // Marchés MP3 (0130-0134; in app.construction_pack_codes() since 0176)
  'contracts.view',
  'contracts.manage',
  'contracts.post',
]);

/**
 * Ops of the construction pack, by name prefix (`tenders.` = every tenders.* op). A NEW op of the pack
 * whose prefix is not here is not gated: add its prefix (api/test/construction-pack.test.ts lists the
 * ops each prefix catches).
 */
export const CONSTRUCTION_PACK_PREFIXES: readonly string[] = Object.freeze([
  // Chantiers (0079 …)
  'chantiers.',
  'project_lots.',
  'site_requests.',
  // site stores
  'site_stock.',
  // Pointage (0105 …)
  'attendance.',
  // Marchés (0068 …)
  'tenders.',
  'tender_lots.',
  'tender_lines.',
  'tender_requirements.',
  'tender_templates.',
  'tender_history.',
  'public_buyers.',
  'guarantees.',
  'company_qualifications.',
  // Marchés MP3: contracts and décomptes (0130-0134)
  'contracts.',
  'contract_lines.',
  'contract_term_sets.',
  'contract_guarantees.',
  'service_orders.',
  'amendments.',
  'receptions.',
  'attachements.',
  'decomptes.',
  'holdbacks.',
  'payment_clocks.',
  'public_payments.',
  // public tender notices (0135) and the Marchés AI proposals (0140 / 0141: tasks tender_read / tender_go only)
  'tender_notices.',
  'ai_proposals.',
  // Marchés recommendations (0180 …)
  'marches_reco.',
  // Marchés > Dossiers (1627)
  'marche_folders.',
  // tender agent V1 (0696-0699): the AI reading of a notice and its reports
  'notice_ai.',
]);

/**
 * Single ops of the pack outside those prefixes. workers.list / save / identity_check /
 * delete_id_number stay outside: the Employés app (every company) reads and edits day workers with
 * them; only the site proposal flow of Pointage is in the pack.
 */
export const CONSTRUCTION_PACK_OPS: readonly string[] = Object.freeze([
  'vault.expiring',
  // the bordereau PDF's read (internal op, run by the PDF route through runOp)
  'documents.tender_bordereau',
  // the Marchés AI runs (internal, POST /v1/ai/tender-read and /v1/ai/tender-go): no AI spend while off.
  // ai.finish stays open so a run already started can close; ai.budget / ai.usage_summary are general.
  'ai.tender_read_begin',
  'ai.tender_go_begin',
  'workers.propose',
  'workers.proposals',
  'workers.accept',
  'workers.reject',
]);

/** True when this op belongs to the construction pack (refused with pack_off while it is off). */
export function isConstructionPackOp(opName: string): boolean {
  return CONSTRUCTION_PACK_OPS.includes(opName) || CONSTRUCTION_PACK_PREFIXES.some((p) => opName.startsWith(p));
}

/**
 * Checker subjects of the pack (0100): while it is off, checks.waiting leaves them out (SQL) and
 * checks.get / checks.decide on one of them answer 403 pack_off (the gate looks the check up by id).
 */
export const CONSTRUCTION_PACK_CHECK_SUBJECTS: readonly string[] = Object.freeze([
  'tender_bid',
  'guarantee',
  'company_qualification',
  // MP3 (0176, branch claude/mp3-decomptes): public contract terms and approved décomptes
  'contract_terms',
  'decompte_approved',
]);
/** Ops that name a Checker check by `checkId` (the gate reads its subject type when the pack is off). */
export const CHECK_BY_ID_OPS: readonly string[] = Object.freeze(['checks.get', 'checks.decide']);

/** Record types of the pack: any call naming one (`recordType` or `linked.recordType`) is refused while the pack is off. */
export const CONSTRUCTION_PACK_RECORD_TYPES: readonly string[] = Object.freeze(['tender', 'guarantee', 'public_contract', 'decompte', 'marche_folder']);

/**
 * Import targets of the pack (0195, plan 2026-11-19 D7): an imports.* call whose input names one of
 * them (`target`) is refused while the pack is off; the database hides their jobs (app.import_pack_targets(),
 * api/test/construction-pack.test.ts keeps the two lists equal).
 */
export const CONSTRUCTION_PACK_IMPORT_TARGETS: readonly string[] = Object.freeze(['tender_lines', 'site_opening_stock']);

/**
 * The gate's rule for one call (input already validated): a pack op, an imports.* op whose input names a
 * pack import target (`target`), or any op whose input carries a pack record type (`recordType` or
 * `linked.recordType` in `CONSTRUCTION_PACK_RECORD_TYPES`, covering chatter.*, notes.post, activities.*,
 * followers.*, drive.record_documents, drive_documents.link / create / list). Chatter calls by message /
 * activity id alone are not caught (the id comes from a thread read, which the gate refuses); imports.*
 * calls by job id alone are not caught either (the database hides a pack job while the pack is off: not_found).
 */
export function isConstructionPackCall(opName: string, input: unknown): boolean {
  if (isConstructionPackOp(opName)) return true;
  if (typeof input !== 'object' || input === null) return false;
  if (opName.startsWith('imports.')) {
    const target = (input as { target?: unknown }).target;
    return typeof target === 'string' && CONSTRUCTION_PACK_IMPORT_TARGETS.includes(target);
  }
  const obj = input as { recordType?: unknown; linked?: unknown };
  if (typeof obj.recordType === 'string' && CONSTRUCTION_PACK_RECORD_TYPES.includes(obj.recordType)) return true;
  if (typeof obj.linked === 'object' && obj.linked !== null) {
    const lt = (obj.linked as { recordType?: unknown }).recordType;
    if (typeof lt === 'string' && CONSTRUCTION_PACK_RECORD_TYPES.includes(lt)) return true;
  }
  return false;
}

/**
 * OWNER ONLY (the database refuses anyone else: forbidden_role), no PIN since the 2026-12-04 PIN reduction. Turns the construction
 * pack on or off for the company. Off never deletes anything; on again shows it all as it was.
 * Answers the value now in force.
 */
export const companySetConstructionPack = defineOp({
  name: 'company.set_construction_pack',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean() }),
});

export const PACK_OPS = [companySetConstructionPack] as const;
