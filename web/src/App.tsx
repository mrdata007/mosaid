// Placeholder root until the shell (W6). It reads the contract so the build proves the
// `file:` link to @erp/contract resolves (TypeScript `.js` suffixes -> `.ts`, one Zod instance).
import { ALL_OPS } from '@erp/contract';

export function App() {
  return <main id="app" data-ops={ALL_OPS.length} />;
}
