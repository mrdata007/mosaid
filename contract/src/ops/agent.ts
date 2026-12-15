// Mosaid IA agent runtime (1535, docs/AGENTIC_AI_ARCHITECTURE.md sections 4, 5, 7).
// Every op refuses unless the company switch agent_actions, the text chat and the 'ai_data' wall are on
// (409 ai_disabled / text_chat_off / ai_data_not_accepted). A thread belongs to one user: another user never sees it.
// Public ops: the owner's reads (threads, one thread with its steps and actions, one action) and the human decision.
// Internal ops (AGENT_INTERNAL_OPS, INTERNAL_REGISTRY only): what the agent loop and the commit route need.
// The decision and the commit refuse under app.ai_channel (a model path never approves nor commits).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';

export const AGENT_NAMES = ['supervisor', 'document', 'accounting_clerk', 'treasury_forecast'] as const;
export const AgentNameSchema = z.enum(AGENT_NAMES);

/** The loop's run states (section 5): received -> routed -> planning -> (tool_read)* -> proposing -> awaiting_approval -> committing -> done. */
export const AGENT_RUN_STATES = [
  'received', 'routed', 'planning', 'tool_read', 'proposing', 'awaiting_approval', 'committing', 'done', 'blocked', 'failed', 'expired',
] as const;
export const AgentRunStateSchema = z.enum(AGENT_RUN_STATES);

export const AGENT_STEP_KINDS = ['route', 'model', 'tool_read', 'proposal', 'approval', 'commit', 'error'] as const;
export const AgentStepKindSchema = z.enum(AGENT_STEP_KINDS);

/**
 * The approval state machine (1535 trigger): draft_proposal -> awaiting_user_approval -> approved -> committing -> executed,
 * with rejected / expired / stale / failed. Terminal: executed, rejected, expired, stale, failed.
 */
export const PENDING_ACTION_STATES = [
  'draft_proposal', 'awaiting_user_approval', 'approved', 'committing', 'executed', 'rejected', 'expired', 'stale', 'failed',
] as const;
export const PendingActionStateSchema = z.enum(PENDING_ACTION_STATES);

/** A code token as the database checks it (tool, outcome, op, model / provider / endpoint names, error codes). */
export const AgentToken = z.string().min(1).max(100).regex(/^[a-z][a-z0-9_.:-]*$/);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
/** A record the agent read or wrote: its type code and id, never its content. */
export const AgentRecordRef = z.strictObject({ type: z.string().regex(/^[a-z][a-z_]{0,39}$/), id: Id });

// ---- the preview of one proposed write (section 4) -------------------------------------------------------------

/** One field the action changes, as the person reads it. */
export const AgentDiffEntry = z.strictObject({
  field: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  before: z.string().max(200).nullable(),
  after: z.string().max(200).nullable(),
});
/** An amount computed by code (never by the model): integer centimes and its currency. */
export const AgentAmount = z.strictObject({
  label: z.string().min(1).max(80),
  centimes: z.number().int().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
/** A record the action creates or changes, with the app route that opens it (id null for a record not created yet). */
export const AgentRecordTouched = z.strictObject({
  type: z.string().regex(/^[a-z][a-z_]{0,39}$/),
  id: Id.nullable(),
  label: z.string().min(1).max(120),
  route: z.string().max(200).regex(/^\/[A-Za-z0-9/_\-?=&.:%]*$/),
  change: z.enum(['create', 'update']),
});
export const AgentPreview = z.strictObject({
  title: z.string().min(1).max(120),
  summary: z.array(z.string().min(1).max(200)).max(10),
  diff: z.array(AgentDiffEntry).max(40),
  amounts: z.array(AgentAmount).max(20),
  records: z.array(AgentRecordTouched).max(20),
  needsPin: z.boolean(),
  reversible: z.boolean(),
});

// ---- rows ---------------------------------------------------------------------------------------------------------

export const AgentThreadRow = z.strictObject({
  id: Id,
  title: z.string().nullable(),
  agent: AgentNameSchema,
  runState: AgentRunStateSchema,
  createdAt: z.string(),
  lastActivityAt: z.string(),
  lastActivityAtLocal: z.string(),
  /** Actions awaiting this user's decision, not expired. */
  waitingActions: z.number().int().nonnegative(),
});

export const AgentStepRow = z.strictObject({
  id: Id,
  ordinal: z.number().int().positive(),
  kind: AgentStepKindSchema,
  tool: z.string().nullable(),
  argsSha256: z.string().nullable(),
  outcome: z.string(),
  recordRefs: z.array(AgentRecordRef),
  tokensIn: z.number().int().nullable(),
  tokensOut: z.number().int().nullable(),
  ms: z.number().int().nullable(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  endpoint: z.string().nullable(),
  at: z.string(),
});

/** The stored preview is shown as written by the tool's propose (validated before it was stored). */
export const AgentActionRow = z.strictObject({
  id: Id,
  /** Only for the thread's own user (another holder of the permission sees the action, not the thread). */
  threadId: Id.nullable(),
  tool: z.string(),
  state: PendingActionStateSchema,
  preview: z.record(z.string(), z.unknown()),
  ops: z.array(z.string()),
  needsPin: z.boolean(),
  requiredPermission: z.string(),
  proposedByName: z.string().nullable(),
  proposedAt: z.string(),
  proposedAtLocal: z.string(),
  expiresAt: z.string(),
  expired: z.boolean(),
  decidedByName: z.string().nullable(),
  decidedAtLocal: z.string().nullable(),
  decisionNote: z.string().nullable(),
  canDecide: z.boolean(),
  resultRefs: z.array(AgentRecordRef),
  errorCode: z.string().nullable(),
});

export const AgentThreadDetail = AgentThreadRow.extend({
  steps: z.array(AgentStepRow),
  actions: z.array(AgentActionRow),
});

// ---- public ops ---------------------------------------------------------------------------------------------------

/** The caller's own threads, latest activity first (at most `limit`, default 50, max 200). */
export const agentThreadsList = defineOp({
  name: 'agent.threads_list',
  input: z.strictObject({ limit: z.number().int().min(1).max(200).default(50) }),
  output: z.array(AgentThreadRow),
});

/** One of the caller's own threads with its steps and actions; another user's thread -> null. */
export const agentThreadGet = defineOp({
  name: 'agent.thread_get',
  input: z.strictObject({ id: Id }),
  output: AgentThreadDetail.nullable(),
});

/** One action: the thread's user, the person who decided it, or a holder of its permission; else null. */
export const agentActionGet = defineOp({
  name: 'agent.action_get',
  input: z.strictObject({ id: Id }),
  output: AgentActionRow.nullable(),
});

/**
 * A person decides (never under app.ai_channel: 403 forbidden_role). approve: the action's permission (+ the PIN when
 * needsPin: pin_required). reject: the thread's user or a holder of the permission. Not awaiting -> 409 already_decided,
 * past its 24 hours -> 409 deadline_passed. Replay-safe on clientEventId.
 */
export const agentActionDecide = defineOp({
  name: 'agent.action_decide',
  input: z.strictObject({
    clientEventId: Id,
    id: Id,
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(500).nullable().default(null),
  }),
  output: z.strictObject({ state: PendingActionStateSchema }),
});

export const AGENT_OPS = [agentThreadsList, agentThreadGet, agentActionGet, agentActionDecide] as const;

// ---- internal ops (the loop and the commit route; never public) ---------------------------------------------------

export const agentThreadOpen = defineOp({
  name: 'agent._thread_open',
  input: z.strictObject({
    clientEventId: Id,
    agent: AgentNameSchema.default('supervisor'),
    title: z.string().trim().min(1).max(120).nullable().default(null),
  }),
  output: z.strictObject({ id: Id }),
});

/** One trace step: names, a fingerprint, an outcome code, record refs and counters only (no text). */
export const agentStepAppend = defineOp({
  name: 'agent._step_append',
  input: z.strictObject({
    clientEventId: Id,
    threadId: Id,
    kind: z.enum(['route', 'model', 'tool_read', 'proposal', 'error']),
    tool: AgentToken.max(80).nullable().default(null),
    argsSha256: Sha256.nullable().default(null),
    outcome: AgentToken.max(64),
    recordRefs: z.array(AgentRecordRef).max(50).default([]),
    tokensIn: z.number().int().min(0).max(10_000_000).nullable().default(null),
    tokensOut: z.number().int().min(0).max(10_000_000).nullable().default(null),
    ms: z.number().int().min(0).max(600_000).nullable().default(null),
    model: AgentToken.nullable().default(null),
    provider: AgentToken.max(40).nullable().default(null),
    endpoint: AgentToken.max(60).nullable().default(null),
    runState: AgentRunStateSchema.nullable().default(null),
  }),
  output: z.strictObject({ id: Id }),
});

/** The pending action of a write tool's propose: typed input, verified preview, the registry ops it will run. */
export const agentActionPropose = defineOp({
  name: 'agent._action_propose',
  input: z.strictObject({
    clientEventId: Id,
    threadId: Id,
    stepId: Id.nullable().default(null),
    tool: AgentToken.max(80),
    input: z.record(z.string(), z.unknown()),
    preview: AgentPreview,
    ops: z.array(AgentToken.max(80)).min(1).max(20),
    requiredPermission: z.string().min(1).max(80),
    needsPin: z.boolean(),
  }),
  output: z.strictObject({ id: Id }),
});

export const agentActionPublish = defineOp({
  name: 'agent._action_publish',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({ state: PendingActionStateSchema }),
});

export const agentActionMarkStale = defineOp({
  name: 'agent._action_mark_stale',
  input: z.strictObject({ id: Id, reason: AgentToken.max(64).nullable().default(null) }),
  output: z.strictObject({ state: PendingActionStateSchema }),
});

/** run: execute `ops` with `clientEventId` then finish; done: already executed (resultRefs); busy: another run is on it. */
export const agentCommitBegin = defineOp({
  name: 'agent._commit_begin',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    outcome: z.enum(['run', 'done', 'busy']),
    id: Id,
    tool: z.string(),
    input: z.record(z.string(), z.unknown()),
    ops: z.array(z.string()),
    clientEventId: Id,
    resultRefs: z.array(AgentRecordRef),
  }),
});

/** executed (result refs) | failed (error, final) | retry (nothing ran: back to approved) | stale (data changed, final). */
export const agentCommitFinish = defineOp({
  name: 'agent._commit_finish',
  input: z.strictObject({
    id: Id,
    outcome: z.enum(['executed', 'failed', 'retry', 'stale']),
    resultRefs: z.array(AgentRecordRef).max(50).default([]),
    errorCode: AgentToken.max(64).nullable().default(null),
  }),
  output: z.strictObject({ state: PendingActionStateSchema }),
});

/** Built switched off: answers false and writes nothing until the platform switch and an 'ai_training' text exist. */
export const agentTrainingCapture = defineOp({
  name: 'agent._training_capture',
  input: z.strictObject({
    agent: AgentNameSchema,
    outcome: z.enum(['approved', 'edited', 'rejected']),
    trace: z.record(z.string(), z.unknown()),
  }),
  output: z.strictObject({ captured: z.boolean() }),
});

export const AGENT_INTERNAL_OPS = [
  agentThreadOpen,
  agentStepAppend,
  agentActionPropose,
  agentActionPublish,
  agentActionMarkStale,
  agentCommitBegin,
  agentCommitFinish,
  agentTrainingCapture,
] as const;
