import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ALL_OPS, z } from '@erp/contract';

function OpsCount() {
  return <p data-ops={ALL_OPS.length} />;
}

describe('contract link', () => {
  it('renders a component that reads ALL_OPS (the built App does the same)', () => {
    const { container } = render(<OpsCount />);
    expect(Number(container.querySelector('p')?.getAttribute('data-ops'))).toBe(ALL_OPS.length);
    expect(ALL_OPS.length).toBeGreaterThan(0);
  });

  it('uses the contract Zod instance (no second copy in web/)', () => {
    for (const op of ALL_OPS) {
      expect(op.input).toBeInstanceOf(z.ZodType);
      expect(op.output).toBeInstanceOf(z.ZodType);
    }
    const ownZod = join(process.cwd(), 'node_modules', 'zod');
    expect(existsSync(ownZod)).toBe(false);
  });
});
