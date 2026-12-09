// Disable Zod v4's runtime `new Function("")` JIT probe before any schema is constructed so
// strict CSP (`script-src 'self'`) emits zero `eval` securitypolicyviolation events.
import { z } from '@erp/contract';

z.config({ jitless: true });
