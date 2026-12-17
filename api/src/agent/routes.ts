import { exhausted } from '../ai/credits.js';
import { PassThrough } from 'node:stream';
import { isPayrollOp, isPlanReadOp, WEB_HEADER, z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiChannel } from '../ai/channel.js';
import type { ModelRouter } from '../ai/router/index.js';
import type { Config } from '../config.js';
import { ApiError } from '../errors.js';
import { runBatch, runOp, type ExecDeps } from '../executor.js';
import { bearerToken, cookieValue, type WebCookies } from '../http.js';
import { REGISTRY } from '../registry/index.js';
import { decideAction } from './decide.js';
import { createAgentGateway } from './gateway.js';
import { AgentMessage, TurnExhausted, claimTurn, currentThread, runTurn, type Emit, type Tools } from './loop.js';
import { documentTools } from './tools/document/index.js';
import { financeTools } from './tools/finance/index.js';
import type { FinanceRuntime } from './tools/finance/runtime.js';
import { salesTools } from './tools/erp/index.js';
import { AGENT_BUDGETS, assertNoTenantFields, opsNeedPin, type ToolDef } from './types.js';

const decisionBody=z.strictObject({agentVersion:z.literal(1),clientEventId:z.uuid()});
const params=z.strictObject({id:z.uuid()});

export function agentTools(exec:ExecDeps,additional:readonly ToolDef<any>[]=[]):Tools {
  const runtime: FinanceRuntime = {
    read:(ctx,work)=>runBatch({...exec,aiChannel:true},ctx.token,{name:'agent.read',stepUp:false,shop:false},{},work,{
      commit:false,requireFullPlan:true,allowEntry:entry=>REGISTRY.get(entry.op.name)===entry && isPlanReadOp(entry.op.name)
        && !isPayrollOp(entry.op.name) && !opsNeedPin([entry.op.name]),
    }),
  };
  const tools=new Map<string,ToolDef<any>>();
  for(const tool of [...Object.values(salesTools(runtime)),...Object.values(documentTools(runtime)),...Object.values(financeTools(runtime)),...additional]){
    assertNoTenantFields(tool.input,tool.name);
    if(tools.has(tool.name) || !tool.ops.length || opsNeedPin(tool.ops)) throw new Error('agent_tool_policy');
    for(const name of tool.ops){
      const entry=REGISTRY.get(name);
      if(!entry || isPayrollOp(name) || /^(?:agent|employees|attendance|workers|people|roles|terms|timesheets|payroll|cnss)\.|delete/.test(name))
        throw new Error('agent_tool_policy');
      if(!isPlanReadOp(name) && (tool.kind==='read' || !/^\s*SELECT\s+app\.[a-z0-9_]+_once\(/i.test(entry.sql)))
        throw new Error('agent_tool_policy');
    }
    tools.set(tool.name,tool);
  }
  return tools;
}

export function registerAgentRoutes(app:FastifyInstance,exec:ExecDeps,config:Config,cookies:WebCookies,
  testRouter?:ModelRouter,additional?:readonly ToolDef<any>[]) {
  const tools=agentTools(exec,additional);
  const options={config:{rateLimit:{max:config.filesIpMax,timeWindow:60000}}};
  function session(req:FastifyRequest) {
    if(bearerToken(req.headers.authorization)!==null) throw new ApiError(401,'no_session');
    if(req.headers[WEB_HEADER]!=='1' || (req.method!=='GET' && !req.headers.origin) ||
        (req.headers.origin && !config.webOrigins.includes(req.headers.origin))) throw new ApiError(403,'bad_origin');
    const token=cookieValue(req,cookies.session);
    if(!token) throw new ApiError(401,'no_session');
    if(!config.textChat || config.textChat==='off') throw new ApiError(403,'text_chat_off');
    return token;
  }
  app.get('/v1/agent/threads/:id',options,async (req,reply)=>{
    const token=session(req);
    const path=params.safeParse(req.params);
    if(!path.success) throw new ApiError(400,'invalid_input');
    const thread=await runOp({...exec,aiChannel:true},REGISTRY.get('agent.thread_get')!,token,path.data);
    if(!thread) throw new ApiError(404,'not_found');
    return reply.header('cache-control','no-store').send(currentThread(thread));
  });
  for(const decision of ['approve','reject'] as const){
    app.post('/v1/agent/actions/:id/'+decision,options,async (req,reply)=>{
      const token=session(req);
      const body=decisionBody.safeParse(req.body);
      const path=params.safeParse(req.params);
      if(!body.success || !path.success) throw new ApiError(400,'invalid_input');
      const result=await decideAction(exec,token,tools,path.data.id,decision,body.data.clientEventId,
        AbortSignal.timeout(AGENT_BUDGETS.turnTimeoutMs));
      return reply.header('cache-control','no-store').send(result);
    });
  }
  app.post('/v1/agent/message',options,aiChannel(async (req:FastifyRequest,reply:FastifyReply)=>{
    const token=session(req);
    const parsed=AgentMessage.safeParse(req.body);
    if(!parsed.success) throw new ApiError(400,'invalid_input');
    const cancelled=new AbortController();
    const signal=AbortSignal.any([cancelled.signal,AbortSignal.timeout(AGENT_BUDGETS.turnTimeoutMs)]);
    let claim;
    try {
      claim=await claimTurn(exec,token,parsed.data);
    } catch (error) {
      if (error instanceof TurnExhausted) return exhausted(reply,error.balance);
      throw error;
    }
    const {ask,takeMetrics}=createAgentGateway(config,exec,token,signal,testRouter,claim.balance);
    const stream=new PassThrough();
    reply.raw.once('close',()=>cancelled.abort());
    const emit:Emit=(event,data)=>{
      if(!stream.destroyed) stream.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');
    };
    reply.header('cache-control','no-store').header('x-accel-buffering','no').type('text/event-stream; charset=utf-8');
    void runTurn(exec,token,parsed.data,claim,tools,ask,signal,emit,takeMetrics)
      .catch(()=>emit('result',{state:'failed',threadId:claim.id,code:'unavailable'}))
      .finally(()=>stream.end());
    return reply.send(stream);
  }));
}
