// CI service containers start before checkout, so their literal PostgreSQL pins must track Compose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const compose = read('deploy/docker-compose.prod.yml');
const api = read('deploy/api.Dockerfile');
const web = read('deploy/web.Dockerfile');

function pin(name, tag) {
  const image = compose.match(new RegExp('^x-image-' + name + ': &image_' + name + ' (\\S+)$', 'm'))?.[1];
  assert.ok(image, 'missing Compose pin for ' + name);
  assert.match(image, new RegExp('^public\\.ecr\\.aws/docker/library/' + name + ':' + tag + '@sha256:[0-9a-f]{64}$'));
  return image;
}

test('CI and deploy use the same versioned ECR Public images', () => {
  const postgres = pin('postgres', '16\\.\\d+');
  const node = pin('node', '\\d+\\.\\d+\\.\\d+-bookworm-slim');
  const caddy = pin('caddy', '\\d+\\.\\d+\\.\\d+');
  assert.equal(api.match(/^ARG PG_IMAGE=(\S+)$/m)?.[1], postgres);
  assert.equal(api.match(/^ARG NODE_IMAGE=(\S+)$/m)?.[1], node);
  assert.equal(web.match(/^ARG NODE_IMAGE=(\S+)$/m)?.[1], node);
  assert.equal(web.match(/^ARG CADDY_IMAGE=(\S+)$/m)?.[1], caddy);
  assert.match(read('services/procurement-intelligence/Dockerfile'),
    /^FROM public\.ecr\.aws\/docker\/library\/python:3\.12-slim@sha256:[0-9a-f]{64}$/m);
  for (const [workflow, count] of [['ci', 2], ['ledger-fiscal', 1]]) {
    const yaml = read('.github/workflows/' + workflow + '.yml');
    const images = [...yaml.matchAll(/^\s+postgres:\s*\n\s+image:\s*(\S+)/gm)].map(m => m[1]);
    assert.deepEqual(images, Array(count).fill(postgres), workflow + ' PostgreSQL service pins');
  }
});
