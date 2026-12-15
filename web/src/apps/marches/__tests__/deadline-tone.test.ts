import { it, expect } from 'vitest';
import { deadlineTone } from '../logic';

it('shows the current urgency while preserving the server’s closed and missing states', () => {
  expect(deadlineTone(1, 'green')).toBe('red');
  expect(deadlineTone(3, 'green')).toBe('orange');
  expect(deadlineTone(8, 'green')).toBe('neutral');
  expect(deadlineTone(15, 'neutral')).toBe('green');
  expect(deadlineTone(-1, 'green')).toBe('grey');
  expect(deadlineTone(0, 'grey')).toBe('grey');
  expect(deadlineTone(7, null)).toBeNull();
});
