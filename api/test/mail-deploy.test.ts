// QA finding 1 (2026-11-20): the job (ops service) signs the unsubscribe links and the API checks them, so
// BOTH services must receive MAIL_UNSUBSCRIBE_SECRET, or every link answers 503 in production.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const compose = readFileSync(new URL('../../deploy/docker-compose.prod.yml', import.meta.url), 'utf8');

/** The text of one top-level service block of the compose file. */
function service(name: string): string {
  const lines = compose.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l) || /^[a-z]/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}

describe('deploy: mail configuration', () => {
  it('keeps Monday mail off by default and shares only the switch with the API', () => {
    for (const name of ['api', 'ops']) {
      expect(service(name)).toContain('WEEKLY_MONEY_EMAIL: ${WEEKLY_MONEY_EMAIL:-off}');
    }
    for (const key of ['N8N_LIFECYCLE_URL', 'N8N_LIFECYCLE_KEY']) {
      expect(service('api')).not.toContain(`${key}:`);
      expect(service('ops')).toContain(`${key}: \${${key}:-}`);
    }
  });
  it('api (checks the links) and ops (signs them)', () => {
    expect(service('api')).toContain('MAIL_UNSUBSCRIBE_SECRET: ${MAIL_UNSUBSCRIBE_SECRET:-}');
    expect(service('ops')).toContain('MAIL_UNSUBSCRIBE_SECRET: ${MAIL_UNSUBSCRIBE_SECRET:-}');
  });
  it('ops also has what the job needs to send', () => {
    const ops = service('ops');
    for (const v of ['DATABASE_MAILER_URL', 'MAIL_PUBLIC_URL', 'RECOVERY_EMAIL_URL', 'RECOVERY_EMAIL_KEY', 'RECOVERY_EMAIL_BODY', 'RECOVERY_EMAIL_FROM']) expect(ops, v).toContain(`${v}:`);
  });
});
