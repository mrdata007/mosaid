// SigV4 signer (node:crypto only) against the published AWS Signature V4 test suite vectors
// (credentials AKIDEXAMPLE / ...EXAMPLEKEY, 2015-08-30T12:36:00Z, us-east-1, service "service"), plus the
// Bedrock path rule: the ':' of a model id is sent as %3A and encoded again in the canonical URI.
import { describe, expect, it } from 'vitest';
import { amzDate, canonicalUri, signV4, uriEncode } from '../src/ai/router/adapters/sigv4.js';

const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const now = new Date('2015-08-30T12:36:00Z');
const base = { host: 'example.amazonaws.com', path: '/', headers: {}, body: '', region: 'us-east-1', service: 'service', credentials, now };
const sigOf = (h: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(h.Authorization!)![1];

describe('SigV4', () => {
  it('get-vanilla', () => {
    const h = signV4({ ...base, method: 'GET' });
    expect(h.Authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
    expect(h['X-Amz-Date']).toBe('20150830T123600Z');
    expect(h).not.toHaveProperty('host');
  });

  it('post-vanilla and get-vanilla-query', () => {
    expect(sigOf(signV4({ ...base, method: 'POST' }))).toBe('5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b');
    expect(sigOf(signV4({ ...base, method: 'GET', query: 'Param1=value1' }))).toBe('a67d582fa61cc504c4bae71f336f98b97f1ea3c7a6bfe1b6e45aec72011b9aeb');
  });

  it('encoding helpers: RFC 3986, a sent %3A encoded again (non-S3), the date format', () => {
    expect(uriEncode("a:b!'()*")).toBe('a%3Ab%21%27%28%29%2A');
    expect(canonicalUri('/model/global.amazon.ergo-1.0/converse')).toBe('/model/global.amazon.ergo-1.0/converse');
    expect(canonicalUri('/model/x%3A0/converse')).toBe('/model/x%253A0/converse');
    expect(amzDate(new Date('2026-12-02T13:45:07.123Z'))).toBe('20261202T134507Z');
  });

  it('temporary credentials: the session token is sent and signed', () => {
    const h = signV4({ ...base, method: 'GET', credentials: { ...credentials, sessionToken: 'TOKEN' } });
    expect(h['X-Amz-Security-Token']).toBe('TOKEN');
    expect(h.Authorization).toContain('SignedHeaders=host;x-amz-date;x-amz-security-token,');
  });
});
