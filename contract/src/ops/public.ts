import { z } from 'zod';

/** Public support contact details served by GET /v1/public/support (never an authenticated op). */
export const SupportContactAnswer = z
  .object({
    email: z.string(),
    phone: z.string().nullable(),
    whatsapp: z.string().nullable(),
    hours: z.string().nullable(),
  })
  .strict();

export type SupportContact = z.infer<typeof SupportContactAnswer>;
