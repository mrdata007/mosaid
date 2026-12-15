// Mosaid IA agent: the shared types of the tools, previews and the run (docs/AGENTIC_AI_ARCHITECTURE.md sections 4, 5).
// Principle P1: the session is the only authority. A tool's input never carries a company, a user, a tenant or a role:
// assertNoTenantFields refuses such a schema, and ToolContext has no field a model could fill with one.
// The state lists and the preview schema live in @erp/contract (ops/agent.ts, the database's own lists); this file
// re-exports them as TypeScript types and adds what only the API needs.
import { createHash } from 'node:crypto';
import {
  ALL_OPS,
  AGENT_NAMES,
  PIN_OPS_FROZEN,
  AGENT_RUN_STATES,
  AGENT_STEP_KINDS,
  PENDING_ACTION_STATES,
  type AgentAmount,
  type AgentDiffEntry,
  type AgentPreview,
  type AgentRecordRef,
  type AgentRecordTouched,
  type z,
} from '@erp/contract';
import type { BatchTx } from '../executor.js';
import type { DbConn } from '../db.js';

export { AGENT_NAMES, AGENT_RUN_STATES, AGENT_STEP_KINDS, PENDING_ACTION_STATES };

export type AgentName = (typeof AGENT_NAMES)[number];
export type RunState = (typeof AGENT_RUN_STATES)[number];
export type StepKind = (typeof AGENT_STEP_KINDS)[number];
export type PendingActionState = (typeof PENDING_ACTION_STATES)[number];
export const TERMINAL_ACTION_STATES: readonly PendingActionState[] = ['executed', 'rejected', 'expired', 'stale', 'failed'];
/** Run states a turn ends in. */
export const TERMINAL_RUN_STATES: readonly RunState[] = ['done', 'blocked', 'failed', 'expired'];

export type Preview = z.infer<typeof AgentPreview>;
export type DiffEntry = z.infer<typeof AgentDiffEntry>;
export type Amount = z.infer<typeof AgentAmount>;
export type RecordTouched = z.infer<typeof AgentRecordTouched>;
export type RecordRef = z.infer<typeof AgentRecordRef>;

/** Budgets of one turn (section 5). Over budget the turn ends 'blocked' with a clear message. */
export const AGENT_BUDGETS = Object.freeze({
  maxToolCalls: 8,
  maxModelCalls: 4,
  modelCallTimeoutMs: 25_000,
  turnTimeoutMs: 60_000,
  /** Proposed actions one plan may hold (shown as one ordered list). */
  maxActionsPerPlan: 8,
  /** A pending action expires 24 hours after it was proposed (the database default). */
  actionTtlMs: 24 * 60 * 60 * 1000,
});

/**
 * What a tool runs with. Built by the API from the authenticated session only: there is no company id, user id, role or
 * permission list a model could fill. The database applies the session (RLS, app.current_company_id()) to every op.
 */
export interface ToolContext {
  /** The caller's bearer token: the registry ops run through runOp as this session, nothing else. */
  readonly token: string;
  /** True on a model path: the executor sets app.ai_channel (payroll and PIN-gated functions refuse). */
  readonly aiChannel: boolean;
  /** The thread this turn belongs to (a server-created id, never from the model). */
  readonly threadId: string;
  /** The person's language for the preview wording. */
  readonly lang: 'fr' | 'ar';
  /** Stops a tool when the turn's time budget is spent. */
  readonly signal: AbortSignal;
  readonly now: () => Date;
}

/** Context of a commit: runs in the approving person's own request (never a model path). */
export interface CommitContext extends Omit<ToolContext, 'aiChannel'> {
  readonly aiChannel: false;
  /** One connection inside runBatch when several actions commit in order. */
  readonly conn?: DbConn;
  /** Set exclusively by the commit route after _commit_begin inside the caller transaction. */
  readonly approved?: {
    readonly actionId: string;
    readonly tool: string;
    readonly clientEventId: string;
    readonly stored: { readonly logicalInput: unknown; readonly sourceDigest: string; readonly lang: 'fr' | 'ar' };
    readonly preview: Preview;
    readonly tx: BatchTx;
    readonly eventIdFor: (index: number) => string;
  };
}

export interface ProposeResult {
  readonly sourceDigest?: string;
  /** Built by server code from the typed input (never by the model). */
  readonly preview: Preview;
}

export interface CommitResult {
  readonly resultRefs: readonly RecordRef[];
}

/** One verifier finding (arithmetic, legal ids, journal balance...): a code, never free text from a document. */
export interface VerifyIssue {
  readonly code: string;
  readonly path?: readonly (string | number)[];
}

/**
 * API-LAYER OBLIGATIONS the database cannot enforce (also written at the top of app.agent_action_propose_once, 1535).
 * Every builder of tools, the loop or the commit route must keep all of them.
 */
export const AGENT_API_OBLIGATIONS = Object.freeze([
  'ops, requiredPermission and needsPin are fixed per tool on the SERVER (ToolDef static fields, defineTool) and are never taken from model output.',
  'The preview is built by server code (the tool\'s propose) from the stored typed input and SQL reads, never written by the model.',
  'Commit runs each op through the normal executor (runOp / runBatch) in the approving person\'s own session, never a model path, so the step-up PIN and the SQL PIN gates apply as for a person.',
  'One clientEventId per op: deriveOpEventId(action clientEventId, op index), so a resumed commit replays each op instead of running it twice.',
  'Only replay-safe (*_once) ops may be committed.',
] as const);

interface ToolBase<I extends z.ZodType> {
  readonly name: string;
  readonly agent: AgentName;
  readonly input: I;
  /** Every registry op the tool may run (classified in specs/mosaid-ia-catalogue.md). Static, never from the model. */
  readonly ops: readonly string[];
  readonly verify?: (ctx: ToolContext, input: z.output<I>) => Promise<readonly VerifyIssue[]>;
}

export interface ReadToolDef<I extends z.ZodType = z.ZodType> extends ToolBase<I> {
  readonly kind: 'read';
  readonly run?: (ctx: ToolContext, input: z.output<I>) => Promise<{ rows: readonly Record<string, unknown>[]; resultRefs: readonly RecordRef[] }>;
}

/**
 * A write tool: propose writes nothing but the pending action; commit runs the same registry ops a person uses, each
 * with deriveOpEventId(clientEventId, index). requiredPermission and needsPin are static fields of the tool (never from
 * model output); needsPin is derived from the ops by defineTool.
 */
export interface WriteToolDef<I extends z.ZodType = z.ZodType> extends ToolBase<I> {
  readonly kind: 'write';
  /** The registry permission a person needs to approve (the underlying op's right). */
  readonly requiredPermission: string;
  /** True when any op asks a PIN (PIN_OPS_FROZEN, stepUp or a SQL pinGate). Derived, never set by hand. */
  readonly needsPin: boolean;
  readonly propose: (ctx: ToolContext, input: z.output<I>) => Promise<ProposeResult>;
  readonly commit: (ctx: CommitContext, input: z.output<I>, clientEventId: string) => Promise<CommitResult>;
}

/** A tool: a typed wrapper around existing registry ops (section 4). */
export type ToolDef<I extends z.ZodType = z.ZodType> = ReadToolDef<I> | WriteToolDef<I>;

/** Does any of these ops ask a PIN (the frozen list, or a public op declared stepUp / pinGate)? */
export function opsNeedPin(ops: readonly string[]): boolean {
  return ops.some((name) => {
    if (PIN_OPS_FROZEN.has(name)) return true;
    const op = ALL_OPS.find((o) => o.name === name);
    return op !== undefined && (op.stepUp || op.pinGate !== undefined);
  });
}

/**
 * Builds a tool and checks it: the input has no tenant field (P1), the ops exist as public ops, and a write tool's
 * needsPin is derived from its ops (the caller cannot pass it).
 */
export function defineTool<I extends z.ZodType>(d: ReadToolDef<I>): ReadToolDef<I>;
export function defineTool<I extends z.ZodType>(d: Omit<WriteToolDef<I>, 'needsPin'>): WriteToolDef<I>;
export function defineTool<I extends z.ZodType>(d: ReadToolDef<I> | Omit<WriteToolDef<I>, 'needsPin'>): ToolDef<I> {
  assertNoTenantFields(d.input, d.name);
  if (d.ops.length === 0) throw new Error(`tool_without_ops: ${d.name}`);
  const unknown = d.ops.filter((n) => !ALL_OPS.some((o) => o.name === n));
  if (unknown.length > 0) throw new Error(`tool_unknown_ops: ${d.name}: ${unknown.join(', ')}`);
  if (d.kind === 'read') return Object.freeze({ ...d });
  if ('needsPin' in d) throw new Error(`tool_needs_pin_is_derived: ${d.name}`);
  return Object.freeze({ ...d, needsPin: opsNeedPin(d.ops) });
}

/**
 * The clientEventId of the op at `index` of an action's commit: a version-8 UUID (RFC 9562) from sha256 of the action's
 * stored clientEventId and the index. Pure and deterministic: a resumed commit passes the same id to each op.
 */
export function deriveOpEventId(actionEventId: string, index: number): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actionEventId)) throw new Error('invalid_event');
  if (!Number.isInteger(index) || index < 0 || index > 99) throw new Error('invalid_index');
  const x = createHash('sha256').update(`mosaid-agent-op|${actionEventId.toLowerCase()}|${index}`, 'utf8').digest('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-8${x.slice(13, 16)}-a${x.slice(17, 20)}-${x.slice(20, 32)}`;
}

// ---- P1: no tenant field in a tool schema --------------------------------------------------------------------------

/** Keys a tool input may never hold, compared without case, '_' or '-' (companyId = company_id = Company-ID). */
export const FORBIDDEN_INPUT_KEYS: readonly string[] = [
  'company', 'companyid', 'companyids', 'user', 'userid', 'userids', 'tenant', 'tenantid', 'role', 'roleid', 'roles',
  'permission', 'permissions', 'owner', 'ownerid', 'membership', 'membershipid', 'deviceid', 'sessionid',
];
const norm = (k: string) => k.toLowerCase().replace(/[_-]/g, '');

/** Every key path of a zod schema (objects, arrays, optionals, unions, records' values, pipes, lazies). */
function keyPaths(schema: z.ZodType, path: string, out: string[], seen: Set<z.ZodType>): void {
  if (seen.has(schema)) return;
  seen.add(schema);
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
  const walk = (s: unknown, p: string) => {
    if (s && typeof s === 'object' && '_zod' in (s as object)) keyPaths(s as z.ZodType, p, out, seen);
  };
  switch (def.type) {
    case 'object': {
      const shape = def.shape as Record<string, z.ZodType>;
      for (const [k, v] of Object.entries(shape)) {
        const p = path ? `${path}.${k}` : k;
        out.push(p);
        walk(v, p);
      }
      walk(def.catchall, `${path}.*`);
      break;
    }
    case 'array':
      walk(def.element, `${path}[]`);
      break;
    case 'union':
      for (const o of def.options as unknown[]) walk(o, path);
      break;
    case 'intersection':
      walk(def.left, path);
      walk(def.right, path);
      break;
    case 'record':
      walk(def.valueType, `${path}.*`);
      break;
    case 'tuple':
      for (const it of (def.items as unknown[]) ?? []) walk(it, `${path}[]`);
      walk(def.rest, `${path}[]`);
      break;
    case 'pipe':
      walk(def.in, path);
      walk(def.out, path);
      break;
    case 'lazy':
      walk((def.getter as () => unknown)(), path);
      break;
    default:
      // optional, nullable, default, readonly, catch, nonoptional, prefault, promise: one inner type
      walk(def.innerType, path);
  }
}

/** The key paths of a schema whose last key is a tenant, user or role field. */
export function tenantFields(schema: z.ZodType): string[] {
  const paths: string[] = [];
  keyPaths(schema, '', paths, new Set());
  return paths.filter((p) => {
    const last = p.split('.').pop()!.replace(/\[\]$/, '');
    return FORBIDDEN_INPUT_KEYS.includes(norm(last));
  });
}

/** Throws when a tool input schema holds a company, user, tenant or role field (P1, invariant 1). */
export function assertNoTenantFields(schema: z.ZodType, toolName = 'tool'): void {
  const bad = tenantFields(schema);
  if (bad.length > 0) throw new Error(`tenant_field_in_tool_schema: ${toolName}: ${bad.join(', ')}`);
}
