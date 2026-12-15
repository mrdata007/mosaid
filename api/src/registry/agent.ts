// Mosaid IA agent runtime (1535): threads, steps and the approval queue. Every rule is in the database functions (the
// company switch, the text chat, the AI data wall, the user term, the action's permission, the PIN when needed, the
// state machine, exactly-once commit, the refusal under app.ai_channel for decide and commit).
// Public: the owner user's reads and the human decision. Internal (INTERNAL_REGISTRY): the loop and the commit route.
import {
  agentActionDecide,
  agentActionGet,
  agentActionMarkStale,
  agentActionPropose,
  agentActionPublish,
  agentCommitBegin,
  agentCommitFinish,
  agentStepAppend,
  agentThreadGet,
  agentThreadOpen,
  agentThreadsList,
  agentTrainingCapture,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { bool, idOf, str } from '../rows.js';

const stateOf = (rows: Record<string, unknown>[]) => ({ state: str(rows[0]?.state) }) as never;

export const AGENT_ENTRIES: readonly RegistryEntry[] = [
  registerOp(agentThreadsList, {
    sql: `SELECT app.agent_threads_list($1) AS list`,
    params: (i) => [i.limit],
    guard: 'member_no_shop',
    map: (rows) => (Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as never,
  }),
  registerOp(agentThreadGet, {
    sql: `SELECT app.agent_thread_get($1) AS thread`,
    params: (i) => [i.id],
    guard: 'member_no_shop',
    map: (rows) => (rows[0]?.thread ?? null) as never,
  }),
  registerOp(agentActionGet, {
    sql: `SELECT app.agent_action_get($1) AS action`,
    params: (i) => [i.id],
    guard: 'member_no_shop',
    map: (rows) => (rows[0]?.action ?? null) as never,
  }),
  registerOp(agentActionDecide, {
    sql: `SELECT app.agent_action_decide_once($1, $2, $3, $4) AS state`,
    params: (i) => [i.clientEventId, i.id, i.decision, i.note],
    guard: 'member_no_shop',
    map: stateOf,
  }),
];

export const AGENT_INTERNAL_ENTRIES: readonly RegistryEntry[] = [
  registerOp(agentThreadOpen, {
    sql: `SELECT app.agent_thread_open_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.agent, i.title],
    guard: 'member_no_shop',
    map: idOf,
  }),
  registerOp(agentStepAppend, {
    sql: `SELECT app.agent_step_append_once($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.threadId,
      i.kind,
      i.tool,
      i.argsSha256,
      i.outcome,
      JSON.stringify(i.recordRefs),
      i.tokensIn,
      i.tokensOut,
      i.ms,
      i.model,
      i.provider,
      i.endpoint,
      i.runState,
    ],
    guard: 'member_no_shop',
    map: idOf,
  }),
  registerOp(agentActionPropose, {
    sql: `SELECT app.agent_action_propose_once($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::text[], $8, $9)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.threadId,
      i.stepId,
      i.tool,
      JSON.stringify(i.input),
      JSON.stringify(i.preview),
      i.ops,
      i.requiredPermission,
      i.needsPin,
    ],
    guard: 'member_no_shop',
    map: idOf,
  }),
  registerOp(agentActionPublish, {
    sql: `SELECT app.agent_action_publish($1) AS state`,
    params: (i) => [i.id],
    guard: 'member_no_shop',
    map: stateOf,
  }),
  registerOp(agentActionMarkStale, {
    sql: `SELECT app.agent_action_mark_stale($1, $2) AS state`,
    params: (i) => [i.id, i.reason],
    guard: 'member_no_shop',
    map: stateOf,
  }),
  registerOp(agentCommitBegin, {
    sql: `SELECT app.agent_action_commit_begin($1) AS begin`,
    params: (i) => [i.id],
    guard: 'member_no_shop',
    map: (rows) => rows[0]?.begin as never,
  }),
  registerOp(agentCommitFinish, {
    sql: `SELECT app.agent_action_commit_finish($1, $2, $3::jsonb, $4) AS state`,
    params: (i) => [i.id, i.outcome, JSON.stringify(i.resultRefs), i.errorCode],
    guard: 'member_no_shop',
    map: stateOf,
  }),
  registerOp(agentTrainingCapture, {
    sql: `SELECT app.agent_training_capture($1, $2, $3::jsonb) AS captured`,
    params: (i) => [i.agent, i.outcome, JSON.stringify(i.trace)],
    guard: 'member_no_shop',
    map: (rows) => ({ captured: bool(rows[0]?.captured) }),
  }),
];
