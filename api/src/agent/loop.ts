import { AiCreditStatus, AgentPreview, AgentThreadDetail, planNoReadWhenLocked, planTierAllows, TextChatPage, TEXT_CHAT_MAX_MESSAGE, z, type PlanTierValue } from '@erp/contract';
import { ApiError, mapDbError } from '../errors.js';
import { runBatch, runOp, type BatchTx, type ExecDeps } from '../executor.js';
import { fingerprint } from '../mcp/audit.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { planTurn, type Ask } from './supervisor.js';
import { AGENT_BUDGETS, deriveOpEventId, type RunState, type ToolContext, type ToolDef } from './types.js';

export const AgentMessage = z.strictObject({
  agentVersion: z.literal(1),
  messageId: z.uuid(),
  message: z.string().trim().min(1).max(TEXT_CHAT_MAX_MESSAGE),
  language: z.enum(['fr','ar']),
  page: TextChatPage.optional(),
});
type Input = z.output<typeof AgentMessage>;
type Thread = z.output<typeof AgentThreadDetail>;
export type Tools = ReadonlyMap<string, ToolDef<any>>;
export type Emit = (event: 'status' | 'citation' | 'proposal' | 'result', data: Record<string,unknown>) => void;
const open = INTERNAL_REGISTRY.get('agent._thread_open')!;
const get = REGISTRY.get('agent.thread_get')!;
const append = INTERNAL_REGISTRY.get('agent._step_append')!;
const propose = INTERNAL_REGISTRY.get('agent._action_propose')!;
const publish = INTERNAL_REGISTRY.get('agent._action_publish')!;
const credits = REGISTRY.get('ai.credits_status')!;
export class TurnExhausted extends ApiError {
  constructor(readonly balance: AiCreditStatus) { super(402, 'AI_CREDITS_EXHAUSTED'); }
}
const allow = new Set([credits,open,get,append,propose,publish]);

function batch<T>(exec: ExecDeps, token: string, work: (tx: BatchTx)=>Promise<T>) {
  return runBatch({...exec,aiChannel:true},token,{name:'agent.message',shop:false,stepUp:false},{},work,{
    requireFullPlan:true,commit:true,allowEntry:entry=>allow.has(entry),
  });
}

// _thread_open takes the company/event advisory lock, held until this transaction
// commits. No model can run before the message claim and its digest are durable.
// Each message gets one thread and one ordinal namespace, even on parallel retries.
export async function claimTurn(exec:ExecDeps,token:string,input:Input) {
  return batch(exec,token,async tx=>{
    const {userId,companyId}=tx.session;
    const hex=fingerprint('agent.message',{userId,companyId,messageId:input.messageId});
    const key=[hex.slice(0,8),hex.slice(8,12),'8'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-');
    const digest=fingerprint('agent.request',input);
    const {id}=z.object({id:z.uuid()}).parse(await tx.run(open,{clientEventId:key}));
    const thread=AgentThreadDetail.parse(await tx.run(get,{id}));
    // 2026-12-18: the tier decides which tools a turn has, a replay included (a company may have moved down since).
    const planTier:PlanTierValue=await tx.planTier();
    if (thread.steps.length) {
      if (thread.steps[0]?.argsSha256!==digest) throw new ApiError(409,'invalid_event');
      return {id,key,replay:thread,planTier};
    }
    // Roll back a fresh thread on refusal. An authenticated digest match above needs no model.
    const balance=AiCreditStatus.parse(await tx.run(credits,{}));
    if (balance.throttleState==='exhausted') throw new TurnExhausted(balance);
    await tx.run(append,{threadId:id,clientEventId:deriveOpEventId(key,0),argsSha256:digest,
      kind:'route',outcome:'received',runState:'received'});
    return {id,key,replay:null,balance,planTier};
  });
}

/**
 * 2026-12-18: the tools a lower plan may not even read (the cash forecast: contract plan.ts PLAN_NO_READ_WHEN_LOCKED_OPS)
 * are left out of the turn below Pro, so Mosaid IA neither routes to them nor points to their screens. An unknown tier
 * fails closed: filtered like Atelier.
 */
export function toolsForPlan(tools:Tools,tier:PlanTierValue|undefined):Tools {
  if (tier && planTierAllows(tier,'pro')) return tools;
  return new Map([...tools].filter(([,tool])=>!tool.ops.some(planNoReadWhenLocked)));
}

// B2 keeps the planning trace separate from decisions. Derive the current
// state even when a different approver cannot append to this private thread.
export function currentThread(raw:unknown):Thread {
  const thread=AgentThreadDetail.parse(raw);
  const actions=thread.actions;
  if (!actions.length) return thread;
  const state=actions.some(a=>a.state==='committing'||a.state==='approved')?'committing':
    thread.waitingActions?'awaiting_approval':
    actions.some(a=>a.expired)?'expired':
    actions.some(a=>a.state==='failed')?'failed':
    actions.some(a=>a.state==='stale')?'blocked':'done';
  return {...thread,runState:state};
}

const financeHandoffs = new Map([
  ['finance.draft_follow_up', 'follow_up_handoff'],
  ['finance.receivables', 'receivables_handoff'],
  ['finance.weekly', 'weekly_handoff'],
  ['finance.cash_forecast', 'forecast_handoff'],
  ['finance.thirteen_weeks', 'treasury_handoff'],
]);
const handoffCodes = new Set(['bank_handoff', 'payment_handoff', 'instrument_required', 'manual_only', 'document_unavailable', 'supplier_not_found', ...financeHandoffs.values()]);

/**
 * Replays a saved turn. `hidden`: the tools out of this company's plan now (toolsForPlan): their citations are not
 * re-emitted and their handoff reads as the neutral op_not_allowed (no forecast link for a company now on Atelier).
 */
export function replayTurn(saved:Thread,emit:Emit,hidden:ReadonlySet<string>=new Set()) {
  const thread=currentThread(saved);
  const hiddenCodes=new Set([...hidden].flatMap(name=>financeHandoffs.get(name) ?? []));
  for (const step of thread.steps) if (step.kind==='tool_read' && !hidden.has(step.tool ?? ''))
    emit('citation',{tool:step.tool,recordRefs:step.recordRefs});
  for (const action of thread.actions) if (action.state==='awaiting_user_approval' && !action.expired)
    emit('proposal',{id:action.id,preview:action.preview});
  const last=thread.steps.at(-1);
  const savedCode=thread.runState==='blocked' && last?.kind==='error' &&
    handoffCodes.has(last.outcome ?? '') ? last.outcome : undefined;
  const code=savedCode && hiddenCodes.has(savedCode) ? 'op_not_allowed' : savedCode;
  emit('result',{threadId:thread.id,state:thread.runState,replay:true,...(code ? {code} : {})});
}

const safeErrors = new Set([...handoffCodes,'model_limit','model_timeout','tool_limit','instruction','customer','quantity','order_required',
  'item','record','op_not_allowed','invalid_input','not_found','ambiguous_customer','customer_exists','supplier_exists','customer_not_found',
  'invalid_amount','invalid_date','invalid_rate','prices_mode_changed','invalid_location','invalid_item','invalid_unit','invalid_quantity','invalid_value','ambiguous_item','item_not_found','price_required','delivery_required','over_invoiced','preview_too_large',
  'invalid_transition','denied','credit_hold','pin_required','ai_budget_exceeded','ai_data_not_accepted',
  'ai_disabled','text_chat_off','agent_disabled','forbidden_role','rate_limited','missing_mentions','not_live','invalid_model_output']);

export async function runTurn(exec:ExecDeps,token:string,input:Input,claim:Awaited<ReturnType<typeof claimTurn>>,
  tools:Tools,ask:Ask,signal:AbortSignal,emit:Emit,takeMetrics:()=>Record<string,unknown>=()=>({})) {
  const allowed=toolsForPlan(tools,claim.planTier);
  if (claim.replay) return replayTurn(claim.replay,emit,new Set([...tools.keys()].filter(name=>!allowed.has(name))));
  const {id:threadId,key}=claim;
  tools=allowed;
  const ctx:ToolContext={token,threadId,aiChannel:true,lang:input.language,signal,now:exec.now};
  let ordinal=1;
  let proposals=0;
  const trace=async (state:RunState,kind:'route'|'model'|'tool_read'|'proposal'|'error',fields:Record<string,unknown>={})=>{
    await runOp({...exec,aiChannel:true},append,token,{threadId,clientEventId:deriveOpEventId(key,ordinal++),
      kind,outcome:state,runState:state,...takeMetrics(),...fields});
    emit('status',{threadId,state});
  };
  try {
    emit('status',{threadId,state:'received'});
    signal.throwIfAborted();
    const plan=await planTurn(ask,input.message,input.page,tools,async agent=>{
      await trace('routed','route',{outcome:agent});
      emit('status',{threadId,state:'planning'});
    });
    await trace('planning','model',{outcome:'planned'});
    if (!plan.steps.length) throw new Error('instruction');
    if (plan.steps.length>AGENT_BUDGETS.maxToolCalls) throw new Error('tool_limit');
    let customerId:string|undefined;
    const outcomes:string[]=[];
    for (const [index,step] of plan.steps.entries()) {
      signal.throwIfAborted();
      const tool=tools.get(step.tool);
      if (!tool || tool.agent!==plan.agent) throw new Error('op_not_allowed');
      const args={...step.input};
      if (args.customerId==='$customer') {
        if (!customerId) throw new Error('customer');
        args.customerId=customerId;
      }
      const parsed=tool.input.safeParse(args);
      if (!parsed.success) throw new Error('invalid_input');
      if (tool.verify && (await tool.verify(ctx,parsed.data)).length) throw new Error('invalid_input');
      const fields={tool:tool.name,argsSha256:fingerprint(tool.name,parsed.data)};
      if (tool.kind==='read') {
        if (!tool.run) throw new Error('op_not_allowed');
        const answer=await tool.run(ctx,parsed.data);
        // Finance reads deliberately return a manual screen in the AI channel.
        if (plan.agent==='treasury_forecast') throw new Error(financeHandoffs.get(tool.name) ?? 'manual_only');
        if (tool.name==='erp.resolve_customer') customerId=answer.resultRefs.find(r=>r.type==='customer')?.id;
        await trace('tool_read','tool_read',{...fields,recordRefs:answer.resultRefs});
        emit('citation',{tool:tool.name,rows:answer.rows,recordRefs:answer.resultRefs});
        outcomes.push('read');
        continue;
      }
      await trace('proposing','proposal',fields);
      const result=await tool.propose(ctx,parsed.data).catch(error=>{
        if (tool.name==='finance.draft_follow_up' && error instanceof Error && error.message==='manual_only')
          throw new Error('follow_up_handoff');
        throw error;
      });
      const preview=AgentPreview.parse(result.preview);
      if (preview.needsPin!==tool.needsPin || !result.sourceDigest) throw new Error('invalid_input');
      signal.throwIfAborted();
      const action=await batch(exec,token,async tx=>{
        const stepId=z.object({id:z.uuid()}).parse(await tx.run(append,{...fields,threadId,kind:'proposal',
          clientEventId:deriveOpEventId(key,50+index),outcome:'prepared',runState:'awaiting_approval'})).id;
        const {id}=z.object({id:z.uuid()}).parse(await tx.run(propose,{threadId,stepId,tool:tool.name,
          clientEventId:deriveOpEventId(key,70+index),ops:tool.ops,requiredPermission:tool.requiredPermission,
          needsPin:tool.needsPin,preview,input:{logicalInput:parsed.data,sourceDigest:result.sourceDigest,lang:ctx.lang}}));
        await tx.run(publish,{id});
        return {id,preview};
      });
      proposals++;
      outcomes.push('proposed');
      emit('proposal',action);
    }
    const state=proposals?'awaiting_approval':'done';
    // Keep source text, amounts and preview data out of the model summary.
    // Only a validated outcome code reaches the client. The UI renders localized facts.
    const code=proposals?'approval_required':'read_complete';
    try {
      await ask('agent_summary','Classify completed reads or pending proposals. Return only the matching outcome.',
        JSON.stringify(outcomes),z.strictObject({outcome:z.literal(code)}));
    } catch { /* deterministic receipt remains available on summary failure */ }
    await trace(state,'model',{outcome:code});
    emit('result',{threadId,state,code});
  } catch (e) {
    const reason=mapDbError(e)?.code ?? (e instanceof Error ? e.message : '');
    const code=signal.aborted?'turn_timeout':safeErrors.has(reason)?reason:'unavailable';
    const state=proposals?'awaiting_approval':code==='unavailable'?'failed':'blocked';
    try { await trace(state,'error',{outcome:code}); } catch { /* permission or session may have expired */ }
    emit('result',{threadId,state,code});
  }
}
