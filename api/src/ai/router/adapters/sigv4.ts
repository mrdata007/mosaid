// AWS Signature Version 4 for one request, with node:crypto only (no AWS SDK, no new package).
// https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
//
// The path is given exactly as it is sent (already URI-encoded, e.g. "/model/x%3Ay/converse"). For every
// service except S3 the canonical URI encodes each segment once more ("%3A" -> "%253A"), as botocore does.
// The secret key is used only inside the HMACs here; it never leaves this function (not in a header, a
// log or an error).
import { createHash, createHmac } from 'node:crypto';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Temporary credentials only (AWS_SESSION_TOKEN). */
  sessionToken?: string;
}

export interface SignInput {
  method: string;
  host: string;
  /** As sent on the wire (already encoded). */
  path: string;
  /** Already-encoded query pairs; '' = none. */
  query?: string;
  /** Headers to send and sign (besides host / x-amz-date / x-amz-security-token, added here). */
  headers: Record<string, string>;
  body: string;
  region: string;
  service: string;
  credentials: AwsCredentials;
  now: Date;
}

const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key: Buffer | string, s: string): Buffer => createHmac('sha256', key).update(s, 'utf8').digest();

/** RFC 3986 encoding (encodeURIComponent leaves !'()* alone; SigV4 does not). */
export const uriEncode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The canonical URI of a non-S3 request: each segment of the sent path encoded again. */
export const canonicalUri = (path: string): string => (path === '' ? '/' : path.split('/').map(uriEncode).join('/'));

function canonicalQuery(q: string): string {
  if (q === '') return '';
  return q
    .split('&')
    .map((p) => {
      const i = p.indexOf('=');
      const k = decodeURIComponent(i < 0 ? p : p.slice(0, i));
      const v = i < 0 ? '' : decodeURIComponent(p.slice(i + 1));
      return [uriEncode(k), uriEncode(v)] as const;
    })
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** "20261202T134500Z" */
export const amzDate = (d: Date): string => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Returns the headers to SEND (without host: fetch sets it from the URL): the given ones plus
 * X-Amz-Date, X-Amz-Security-Token (temporary credentials) and Authorization.
 */
export function signV4(r: SignInput): Record<string, string> {
  const date = amzDate(r.now);
  const day = date.slice(0, 8);
  const send: Record<string, string> = { ...r.headers, 'X-Amz-Date': date };
  if (r.credentials.sessionToken) send['X-Amz-Security-Token'] = r.credentials.sessionToken;
  const all: [string, string][] = [['host', r.host], ...Object.entries(send).map(([k, v]): [string, string] => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')])];
  all.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const signedHeaders = all.map(([k]) => k).join(';');
  const canonical = [r.method.toUpperCase(), canonicalUri(r.path), canonicalQuery(r.query ?? ''), all.map(([k, v]) => `${k}:${v}\n`).join(''), signedHeaders, sha256Hex(r.body)].join('\n');
  const scope = `${day}/${r.region}/${r.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256Hex(canonical)].join('\n');
  const kDate = hmac(`AWS4${r.credentials.secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, r.region), r.service), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign, 'utf8').digest('hex');
  send.Authorization = `AWS4-HMAC-SHA256 Credential=${r.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return send;
}
