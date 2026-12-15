// Mosaid IA agent: the shared types of the tools, previews and the run (docs/AGENTIC_AI_ARCHITECTURE.md sections 4, 5).
// Principle P1: the session is the only authority. A tool's input never carries a company, a user, a tenant or a role:
// assertNoTenantFields refuses such a schema, and ToolContext has no field a model could fill with one.
// The state lists and the preview schema live in @erp/contract (ops/agent.ts, the database's own lists); this file
// re-exports them as TypeScript types and adds what only the API needs.
import {
  AGENT_NAMES,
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
}

export interface ProposeResult {
  readonly preview: Preview;
  /** The registry permission a person needs to approve (the underlying op's right). */
  readonly requiredPermission: string;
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
 * A tool: a typed wrapper around existing registry ops (section 4). A read tool has no propose / commit. A write tool's
 * propose writes nothing but the pending action; its commit runs the same registry ops a person uses, with the stored
 * clientEventId.
 */
export interface ToolDef<I extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly agent: AgentName;
  readonly kind: 'read' | 'write';
  readonly input: I;
  /** Every registry op the tool may run (classified in specs/mosaid-ia-catalogue.md). */
  readonly ops: readonly string[];
  readonly propose?: (ctx: ToolContext, input: z.output<I>) => Promise<ProposeResult>;
  readonly commit?: (ctx: CommitContext, input: z.output<I>, clientEventId: string) => Promise<CommitResult>;
  readonly verify?: (ctx: ToolContext, input: z.output<I>) => Promise<readonly VerifyIssue[]>;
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
