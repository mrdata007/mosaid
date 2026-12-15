import type { OpDef, OpOutput, z } from '@erp/contract';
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
  preview: {
    title: string;
    summary: string[];
    diff: { field: string; label: string; before: string | null; after: string | null }[];
    amounts: { label: string; centimes: number; currency: string }[];
    records: { type: string; id: string | null; label: string; route: string; change: 'create' | 'update' }[];
    needsPin: boolean;
    reversible: boolean;
  };
}
