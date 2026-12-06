import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FacePhoto } from '../ui';

const PATH = 'file:3f2b8c1e-0000-4000-8000-000000000001';

describe('FacePhoto fallback', () => {
  it('no photo: initials, no image', () => {
    const { container } = render(<FacePhoto path={null} name="Omar Nouri" />);
    expect(screen.getByText('ON')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });
  it('photo not loaded yet: initials still drawn, image hidden', () => {
    const { container } = render(<FacePhoto path={PATH} name="Omar Nouri" />);
    expect(screen.getByText('ON')).toBeInTheDocument();
    expect(container.querySelector('img')?.getAttribute('data-loaded')).toBe('false');
  });
  it('photo fails to load: image removed, initials stay', () => {
    const { container } = render(<FacePhoto path={PATH} name="Omar Nouri" />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('ON')).toBeInTheDocument();
  });
});
