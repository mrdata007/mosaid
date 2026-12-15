import type { OpDef, OpOutput, z } from '@erp/contract';
import type { Preview } from '../../types.js';
import type { erpSales, SalesTool } from './catalogue.js';

export type Lang = 'fr' | 'ar';
export type ReadOp = <T extends OpDef>(op: T, input: z.input<T['input']>) => Promise<OpOutput<T>>;
export type Command<K extends SalesTool = SalesTool> = K extends SalesTool
  ? { kind: K; input: z.output<(typeof erpSales)[K]['input']> }
  : never;

export class ToolStop extends Error {
  constructor(readonly code: string) { super(code); }
}

// ERP preparation only. The payload stays in the server closure, never in the
// user preview or the model's logical input. Rebuild it for each approval.
export interface Prepared {
  requiredPermission: string;
  payload: Record<string, unknown>;
  preview: Preview;
}
