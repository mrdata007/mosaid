// Minimal first-load op definition for gating the Capture app tile and nav entry.
// Kept separate from ops.ts so the shell chunk stays strictly under the 252 kB gzip budget.
// Will be swapped to re-export from @erp/contract when S1B rebases onto S1A.
import { defineOp, z } from '@erp/contract';

export const CaptureStatusOutput = z.object({
  on: z.boolean(),
  isOwner: z.boolean(),
  canSubmit: z.boolean(),
  canProcess: z.boolean(),
});

export const captureStatus = defineOp({
  name: 'capture.status',
  input: z.object({}).strict(),
  output: CaptureStatusOutput,
});

export type CaptureStatusData = z.output<typeof CaptureStatusOutput>;
