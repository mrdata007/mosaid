// Run: node --test tools/shorts/upload.test.mjs  (fake fetch, no network)
import test from 'node:test';
import assert from 'node:assert/strict';
import { upload, buildTitle, buildMetadata } from './upload.mjs';

const env = { YT_CLIENT_ID: 'cid', YT_CLIENT_SECRET: 'sec', YT_REFRESH_TOKEN: 'ref', TITLE: 'TVA sans stress', CAPTION: 'Légende' };

test('title gets #Shorts and stays within 100 chars', () => {
  assert.equal(buildTitle('TVA sans stress'), 'TVA sans stress #Shorts');
  const t = buildTitle('x'.repeat(200));
  assert.ok(t.length <= 100 && t.endsWith(' #Shorts'));
});

test('metadata fields', () => {
  const m = buildMetadata('Hello', 'Cap');
  assert.equal(m.snippet.categoryId, '28');
  assert.equal(m.snippet.defaultLanguage, 'fr');
  assert.equal(m.snippet.description, 'Cap\n\nEssai gratuit : https://mosaid.ma');
  assert.deepEqual(m.status, { privacyStatus: 'public', selfDeclaredMadeForKids: false });
});

test('upload builds the 3 requests and returns the id only', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return { ok: true, status: 200, json: async () => ({ access_token: 'AT' }) };
    if (calls.length === 2) return { ok: true, status: 200, headers: new Map([['location', 'https://up.example/session']]) };
    return { ok: true, status: 200, json: async () => ({ id: 'VID123' }) };
  };
  const id = await upload({ env, video: Buffer.from('abc'), fetchFn });
  assert.equal(id, 'VID123');
  assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token');
  assert.match(calls[0].init.body, /grant_type=refresh_token/);
  assert.match(calls[1].url, /uploadType=resumable&part=snippet,status/);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer AT');
  assert.equal(calls[1].init.headers['X-Upload-Content-Length'], '3');
  assert.equal(JSON.parse(calls[1].init.body).snippet.title, 'TVA sans stress #Shorts');
  assert.equal(calls[2].url, 'https://up.example/session');
  assert.equal(calls[2].init.method, 'PUT');
});

test('errors do not leak tokens', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(upload({ env, video: Buffer.from('a'), fetchFn }), (e) => !/ref|sec|AT/.test(e.message.replace('token exchange failed', '')));
});

test('missing env is rejected', async () => {
  await assert.rejects(upload({ env: { ...env, YT_REFRESH_TOKEN: '' }, video: Buffer.from('a'), fetchFn: async () => {} }), /missing env/);
});
