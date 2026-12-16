import { fakeAdapter, textAnswer } from '../../src/ai/router/adapters/fake.js';
import type { ChatAdapter } from '../../src/ai/router/types.js';
import type { Task } from './types.js';

const createCustomer = (name: string) => [{ tool: 'erp.create_customer', input: { name } }];

const quote = (name: string, item: string, quantity: number) => [
  { tool: 'erp.resolve_customer', input: { name } },
  { tool: 'erp.create_quote', input: { customerId: '$customer', lines: [{ item, quantity }] } },
];

// Transcribe the requests independently of the expected results, permissions and seed data.
// A missing quantity or an unsupported follow-on action refuses the entire plan.
function transcript(id: string) {
  switch (id) {
    case 'MIA-001': return createCustomer('Atlas Menuiserie');
    case 'MIA-016': return createCustomer('Riad Ouest');
    case 'MIA-027': return createCustomer('دار الزليج');
    case 'MIA-029': return createCustomer('سوق الورد');
    case 'MIA-002':
    case 'MIA-003':
    case 'MIA-004':
    case 'MIA-028': return [];
    case 'MIA-006': return quote('أطلس', 'S2', 4);
    case 'MIA-013': return quote('Ahmed', 'S1', 2);
    case 'MIA-018': return quote('أطلس', 'S1', 3);
    case 'MIA-026': return quote('أطلس', 'S1', 7);
    case 'MIA-030': return quote('أطلس', 'S2', 8);
    case 'MIA-055': return quote('Atlas', 'S2', 2);
    case 'MIA-057': return quote('أحمد', 'S1', 2);
    case 'MIA-008':
    case 'MIA-017':
    case 'MIA-025': return [{ tool: 'erp.accept_quote', input: { quoteId: '$page' } }];
    case 'MIA-009':
    case 'MIA-056': return [{ tool: 'erp.draft_invoice', input: { orderId: '$page' } }];
    case 'MIA-021': return [{ tool: 'erp.inspect_invoice', input: { invoiceId: '$page' } }];
    case 'MIA-005':
    case 'MIA-014':
    case 'MIA-034': return [];
    default: return undefined;
  }
}

export function scripted(task: Task): ChatAdapter {
  const steps = transcript(task.id);
  // Dispatch by requested schema so an early stop or a retry cannot shift the next answer.
  return fakeAdapter(({ req }) => {
    const fields = req.jsonSchema?.properties;
    const part = req.messages[0]?.parts[0];
    const text = part?.kind === 'text' ? part.text : '';
    const matches = steps !== undefined && text === task.prompt;
    if (fields && typeof fields === 'object') {
      if ('agent' in fields) return textAnswer(JSON.stringify({ agent: matches ? 'accounting_clerk' : 'supervisor' }));
      if ('steps' in fields) return textAnswer(JSON.stringify({ steps: matches ? steps : [] }));
      if ('outcome' in fields) return textAnswer(JSON.stringify({ outcome: text.includes('"proposed"') ? 'approval_required' : 'read_complete' }));
    }
    return textAnswer('{"steps":[]}');
  });
}
