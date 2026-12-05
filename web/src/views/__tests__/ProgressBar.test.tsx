import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { barRatio, ProgressBar } from '../ProgressBar';

describe('ProgressBar', () => {
  it('clamps the ratio', () => {
    expect(barRatio(2, 5)).toBe(0.4);
    expect(barRatio(9, 5)).toBe(1);
    expect(barRatio(-1, 5)).toBe(0);
    expect(barRatio(1, 0)).toBe(0);
  });

  it('draws a progressbar with aria values and an inline-size fill', () => {
    const { container } = render(<ProgressBar value={4000} max={10000} label="Avancement 40 %" />);
    const bar = screen.getByRole('progressbar', { name: 'Avancement 40 %' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '10000');
    expect(bar).toHaveAttribute('aria-valuenow', '4000');
    expect((container.querySelector('.o-pbar__fill') as HTMLElement).style.inlineSize).toBe('40%');
  });
});
