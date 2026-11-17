// Planted mistake: a second Zod import. Lint must fail (use z from @erp/contract).
import { z } from 'zod';
export const s = z.string();
