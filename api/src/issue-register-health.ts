import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

type RegisterHealth = 'healthy' | 'stale' | 'timer_stopped' | 'unverified' | 'held';

/** Only the public state leaves the dedicated status volume. A register outage permits local issuance. */
export async function issueRegisterHealth(directory: string, now: Date): Promise<RegisterHealth> {
  try {
    await access(join(directory, 'held'));
    return 'held';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'unverified';
  }

  try {
    const timer = (await readFile(join(directory, 'timer-state'), 'utf8')).trim();
    if (timer === 'stopped') return 'timer_stopped';
    if (timer !== 'active') return 'unverified';
    const timestamp = (await readFile(join(directory, 'last-ok'), 'utf8')).trim();
    if (!/^[1-9]\d{0,11}$/.test(timestamp)) return 'unverified';
    const age = Math.floor(now.getTime() / 1000) - Number(timestamp);
    if (age < 0) return 'unverified';
    return age > 15 * 60 ? 'stale' : 'healthy';
  } catch {
    return 'unverified';
  }
}
