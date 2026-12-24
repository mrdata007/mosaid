import { expect, it, vi } from 'vitest';
import type { AppDef } from '../../apps/registry';
import { screensOf } from '../app-screens';

it('a screen that cannot be fetched fails once, as a lost connection, and is asked again a moment later', async () => {
  vi.useFakeTimers();
  const loadScreens = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ a: {} });
  const app = { id: 'x', loadScreens } as unknown as AppDef;
  const first = screensOf(app, 'a');
  await expect(first).rejects.toMatchObject({ code: 'network' });
  // the same promise while React reads it again: no endless loading
  expect(screensOf(app, 'a')).toBe(first);
  vi.advanceTimersByTime(1000);
  await expect(screensOf(app, 'a')).resolves.toEqual({ a: {} });
  expect(loadScreens).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
