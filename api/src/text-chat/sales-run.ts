import { TextChatAgentAnswer } from '@erp/contract';
import { ApiError, mapDbError } from '../errors.js';
import { runBatch, type ExecDeps } from '../executor.js';
import { fingerprint } from '../mcp/audit.js';
import type { TextChatModelClient, TextChatModelUsage } from './client.js';
import { applySale, verifySaleRefs } from './sales-adapters.js';
import { SaleStop, pageRefs, planSale, type SaleAnswer, type SaleInput } from './sales-plan.js';
import { salesEntryAllowed, salesRecipes } from './sales-recipes.js';
import { claimSale, finishSale, receiptEntryAllowed } from './sales-receipts.js';
import type { textToolAudit } from './routes.js';

function stop(e: unknown, steps: SaleAnswer['steps']): SaleAnswer {
  const code = e instanceof SaleStop || e instanceof ApiError ? e.code : mapDbError(e)?.code;
  if (code === 'check_required') return {state:'handoff',code:'approval',steps};
  if (code === 'customer_exists' || code === 'ambiguous_customer' || code === 'customer_not_found')
    return {state:'clarify',code:'customer',steps};
  if (code === 'ambiguous_item' || code === 'item_not_found') return {state:'clarify',code:'item',steps};
  if (code && ['instruction','quantity','item','customer','record'].includes(code)) return {state:'clarify',code,steps};
  if (code === 'over_invoiced') return {state:'blocked',code:'no_remaining',steps};
  if (code === 'forbidden_role' || code === 'not_found') return {state:'blocked',code:'denied',steps};
  const publicCodes = ['denied','limit','delivery_required','credit_hold','not_live','pin_required','missing_mentions','price_required','invalid_transition'];
  return {state:'blocked',code: code && publicCodes.includes(code) ? code : 'unavailable',steps};
}

export async function runSalesTurn(exec: ExecDeps, token: string, input: SaleInput, client: TextChatModelClient,
  signal: AbortSignal, audit: ReturnType<typeof textToolAudit>, usage: (tokens: TextChatModelUsage) => void): Promise<SaleAnswer> {
  const steps: SaleAnswer['steps'] = [];
  try {
    const plan = await planSale(input, client, signal, usage);
    let refs = pageRefs(input);
    const {conversationId, requestId} = input;
    const digest = fingerprint('sales_plan', {message:input.message, refs, plan});
    for (const [index, step] of plan.entries()) {
      signal.throwIfAborted();
      const key = {conversationId, requestId, digest, ordinal:index + 1, kind:step.kind};
      const tool = 'sales_' + step.kind.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
      const started = Date.now();
      const begin = await audit.begin(exec.pool, undefined, token, tool, salesRecipes[step.kind], key, null);
      if (!begin || begin.limited) throw new SaleStop(begin?.limited ? 'limit' : 'denied');
      const used: string[] = [];
      let ok = false;
      let verifying = false;
      try {
        refs = await runBatch({...exec, aiChannel:true}, token, {name:tool, stepUp:false, shop:false}, {}, async tx => {
          const replay = await claimSale(tx, key);
          if (replay) {
            verifying = true;
            return verifySaleRefs(tx, replay);
          }
          signal.throwIfAborted();
          // Stable v4-shaped event IDs, including the tenant and actor to avoid native key collisions.
          const hex = fingerprint('sales_event', {...key, company:tx.session.companyId, actor:tx.session.userId});
          const eventId = [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-');
          const result = await applySale(tx, step, refs, eventId);
          signal.throwIfAborted();
          await finishSale(tx, key, result);
          return result;
        }, {commit:true, requireFullPlan:true, allowEntry(entry) {
          if (receiptEntryAllowed(entry)) return true;
          if (!salesEntryAllowed(verifying ? 'verifyRefs' : step.kind, entry)) return false;
          used.push(entry.op.name);
          return true;
        }});
        steps.push({kind:step.kind,refs});
        ok = true;
      } finally {
        const logged = await audit.end(exec.pool, token, begin.callId, {
          result:ok ? 'ok' : 'error', ops:used, rows:null, bytes:null, ms:Date.now()-started,
        });
        if (!logged) throw new SaleStop('unavailable');
      }
    }
    return TextChatAgentAnswer.parse(steps.at(-1)?.kind === 'inspectInvoice'
      ? {state:'handoff',code:'invoice_post',steps} : {state:'done',code:'ok',steps});
  } catch (error) {
    return stop(error, steps);
  }
}
