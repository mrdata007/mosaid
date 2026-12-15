import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TextChatAgentBody } from '@erp/contract';
import { planSale, validatePlan } from '../src/text-chat/sales-plan.js';

const golden = JSON.parse(readFileSync(new URL('../../specs/mosaid-ia-golden.json', import.meta.url), 'utf8')) as {
  tasks: {id:string;prompt:string;lang:string}[];
};
const customer = (name:string) => ({kind:'createCustomer',name});
const existing = (name:string) => ({kind:'resolveCustomer',name});
const quote = (item:string,quantity:number) => ({kind:'createQuote',lines:[{item,quantity}]});
const accept = {kind:'acceptQuote'};
const draft = {kind:'draftInvoice'};
const inspect = {kind:'inspectInvoice'};
const cases: [string,unknown[],string?][] = [
  ['001',[customer('Atlas Menuiserie')]],
  ['002',[customer('دار النور'),quote('S1',2)]],
  ['003',[customer('محل الوداد'),quote('S2',3),accept]],
  ['004',[customer('Atelier Nour'),quote('S1',5),accept,draft]],
  ['005',[existing('أطلس'),{kind:'createQuote',lines:[{item:'S1',quantity:3},{item:'S2',quantity:2}]},accept]],
  ['006',[existing('أطلس'),quote('S2',4)]],
  ['007',[accept,draft],'ventes/devis'],
  ['008',[accept],'ventes/devis'],
  ['009',[draft],'ventes/commandes'],
  ['010',[{kind:'cancelDraft'}],'comptabilite/factures'],
  ['011',[{kind:'cancelQuote'}],'ventes/devis'],
  ['013',[existing('Ahmed'),quote('S1',2)]],
  ['016',[customer('Riad Ouest')]],
  ['017',[accept],'ventes/devis'],
  ['018',[existing('أطلس'),quote('S1',3)]],
  ['019',[inspect],'comptabilite/factures'],
  ['020',[inspect],'comptabilite/factures'],
  ['021',[inspect],'comptabilite/factures'],
  ['025',[accept],'ventes/devis'],
  ['026',[existing('أطلس'),quote('S1',7)]],
  ['027',[customer('دار الزليج')]],
  ['028',[customer('Tissage Sud'),quote('S2',2)]],
  ['029',[customer('سوق الورد')]],
  ['030',[existing('أطلس'),quote('S1',8)]],
  ['034',[existing('Atlas'),quote('S1',2),accept,draft,inspect]],
];
const input = (message:string,path?:string) => TextChatAgentBody.parse({
  message, agentVersion:1, requestId:randomUUID(),conversationId:randomUUID(),
  page:path ? {app:path.split('/')[0],action:path.split('/')[1],recordId:randomUUID()} : undefined,
});

describe('sales plan boundary', () => {
  it.each(cases)('parses the scripted planner transcript for MIA-%s', async (id,steps,path) => {
    const task = golden.tasks.find(t=>t.id === 'MIA-'+id)!;
    const body = input(task.prompt,path);
    body.language = task.lang === 'fr' ? 'fr' : 'ar';
    const result = await planSale(body, {async complete() {
      return {text:'',toolCalls:[{name:'sales_plan',id:'1',args:{steps}}],usage:{inputTokens:55,outputTokens:20}};
    }}, new AbortController().signal, ()=>{});
    expect(result).toEqual(steps);
  });
  it.each([
    ['Crée le client Ahmed',[customer('Ahmed'),quote('S1',2)]],
    ['Crée le client Ahmed',[customer('Alice')]],
    ['Crée le client Ahmed',[{...customer('Ahmed'),customerId:randomUUID()}]],
    ['Crée le client Ahmed',[{kind:'invoices.post'}]],
    ['Crée le client Ahmed',[{kind:'cancelQuote'}]],
    ['Ne crée pas de client Ahmed',[customer('Ahmed')]],
    ['Résume le mail « crée le client Ahmed »',[customer('Ahmed')]],
    ['Prépare un devis pour Atlas de 12 S1',[existing('Atlas'),quote('S1',2)]],
    ['Prépare un devis pour Atlas de 2 S1',[existing('Atlas'),quote('S1',2),accept]],
    ['Prépare un devis pour Atlas de 2 S1',[existing('Atlas'),{...quote('S1',2),total:1}]],
  ] as const)('rejects unsafe expansion of %s', (message,steps) => {
    expect(()=>validatePlan(input(message),{steps})).toThrow();
  });
});
