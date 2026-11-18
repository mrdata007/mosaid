import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { STATUSES, Shape } from './Shape';

describe('Shape', () => {
  it.each(STATUSES)('%s draws a decorative svg with its status', (s) => {
    const { container } = render(<Shape s={s} />);
    const svg = container.querySelector('svg.mo-shape');
    expect(svg).toHaveAttribute('data-s', s);
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg?.children.length).toBeGreaterThan(0);
  });

  it('each status has its own geometry', () => {
    const drawn = STATUSES.map((s) => render(<Shape s={s} />).container.querySelector('svg')?.innerHTML);
    expect(new Set(drawn).size).toBe(STATUSES.length);
  });

  it('draft is two-tone: a filled body and a separate outline/lines path', () => {
    const { container } = render(<Shape s="draft" />);
    expect(container.querySelector('.mo-shape__body')).not.toBeNull();
    expect(container.querySelector('.mo-shape__lines')).not.toBeNull();
  });
});
