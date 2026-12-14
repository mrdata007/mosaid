// @vitest-environment node
import { describe, expect, it } from 'vitest';
import config from '../vite.config.ts';

describe.each(['server', 'preview'])('%s procurement routes', (server) => {
  const rules = config({ command: 'serve', mode: 'development' })[server].proxy;
  const match = (url) => Object.entries(rules).find(([prefix]) =>
    prefix.startsWith('^') ? new RegExp(prefix).test(url) : url.startsWith(prefix),
  )?.[1];

  it.each([
    '/tenders/ingest-pv-file?noticeId=test&lot=1',
    '/api/v1/pmmp/ingest-pv',
    '/api/v1/pmmp/priors?category=TRAVAUX',
    '/api/v1/tenders/auto-cost-cps',
    '/api/v1/tenders/optimize-bid',
  ])('forwards %s to the same API as regular operations', (url) => {
    expect(match(url)).toEqual(expect.objectContaining({ target: rules['/v1'].target, changeOrigin: false }));
  });

  it('leaves unrelated pages and near matches alone', () => {
    for (const url of ['/a/marches/avis', '/tenders/ingest-pv-file-other', '/api/v1/pmmp/priors/archive', '/api/v1/tenders/new']) {
      expect(match(url)).toBeUndefined();
    }
  });
});
