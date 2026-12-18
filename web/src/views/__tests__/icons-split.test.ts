// First-load icons (bundle budget, W10b-8): the shell's static modules import icons-nav.tsx / icons-shell.tsx, never
// icons.tsx, so icons.tsx (every view icon) stays a lazy module; icons.tsx re-exports them, same components.
// Likewise the shell context loads checks.page through checks-op.ts (the checks ops pull the partners and sales schemas).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as icons from '../icons';
import * as nav from '../icons-nav';

const SRC = resolve(import.meta.dirname, '../..');
const read = (f: string) => readFileSync(resolve(SRC, f), 'utf8');

describe('first-load icons split', () => {
  it('icons.tsx re-exports every icons-nav icon as the same component', () => {
    const all = new Map<string, unknown>(Object.entries(icons));
    for (const [name, icon] of Object.entries(nav)) expect(all.get(name), name).toBe(icon);
  });

  it('first-load shell modules never import views/icons', () => {
    for (const f of ['shell/Navbar.tsx', 'shell/CustomerNav.tsx', 'shell/NotFound.tsx', 'plan/PlanShell.tsx']) {
      expect(read(f), f).not.toMatch(/from '\.\.\/views\/icons'/);
    }
  });

  it('the shell context imports checks.page only lazily', () => {
    const ctx = read('shell/context.tsx');
    expect(ctx).not.toMatch(/import \{[^}]*\bchecksPage\b[^}]*\} from '@erp\/contract'/);
    expect(ctx).toContain("import('./checks-op')");
  });
});
