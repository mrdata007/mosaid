// Alerts of Messages (database 1629): a colleague writes, the phone rings. Web Push with node:crypto only.
//
// - A few seconds after the message the database says which phones to alert (team_chat.alerts): people of the chat who have
//   not read it by then. Somebody with the conversation open is never disturbed.
// - The alert says who wrote, never what. It is encrypted for that one phone (RFC 8291): Google or Apple carry it unread.
// - Fire-and-forget: the message is saved and answered already; a failure is a short log code, never an address or a name.
//   A restart in those seconds loses the alert, not the message.
// - An address the phone's service calls dead (404 / 410) is forgotten.
// - The server's own key pair (VAPID, RFC 8292) is drawn from FILES_MASTER_KEY, so there is no secret more to install and it
//   is the same after a restart. No master key: no alerts. A new master key: the phones say yes again by themselves
//   (web/src/apps/messages/alerts.ts compares the public key).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isPushAddress } from '@erp/contract';
import type { ExecDeps } from '../executor.js';
import { runOp } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';

export type PushFetch = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: Uint8Array<ArrayBuffer>; redirect: 'error'; signal: AbortSignal }) => Promise<{ status: number }>;
export interface AlertKeys {
  /** Base64url of the uncompressed point: what the phone is given. */
  publicKey: string;
  privateKey: KeyObject;
}
type About = { chatId: string; title: string | null } | { recordId: string; named: boolean };
type Target = { id: string; endpoint: string; p256dh: string; auth: string; lang: 'fr' | 'ar'; authorName: string } & About;

const DELAY_MS = 5_000;
const TIMEOUT_MS = 10_000;
/** A phone off for longer than a day finds the messages in the app. */
const TTL_S = 86_400;
const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function alertKeys(master: MasterKey | null): AlertKeys | null {
  if (!master) return null;
  // 48 bytes reduced to 1 … n-1: no visible bias
  const wide = BigInt(`0x${Buffer.from(hkdfSync('sha256', master.key, Buffer.alloc(0), 'mosaid-web-push-v1', 48)).toString('hex')}`);
  const d = Buffer.from(((wide % (P256_ORDER - 1n)) + 1n).toString(16).padStart(64, '0'), 'hex');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const point = ecdh.getPublicKey();
  const privateKey = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: b64(d), x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) }, format: 'jwk' });
  return { publicKey: b64(point), privateKey };
}

/** RFC 8291 (aes128gcm, one record). `own` is for the RFC's example in the tests. */
export function encryptAlert(text: string, to: { p256dh: string; auth: string }, own?: { privateKey: Buffer; salt: Buffer }): Buffer<ArrayBuffer> {
  const phone = Buffer.from(to.p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (own) ecdh.setPrivateKey(own.privateKey);
  else ecdh.generateKeys();
  const mine = ecdh.getPublicKey();
  const salt = own?.salt ?? randomBytes(16);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(phone), Buffer.from(to.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), phone, mine]), 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const c = createCipheriv('aes-128-gcm', key, nonce);
  const sealed = Buffer.concat([c.update(text, 'utf8'), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(4096);
  head[4] = mine.length;
  return Buffer.concat([salt, head, mine, sealed]);
}

export function vapidHeader(keys: AlertKeys, endpoint: string, contact: string, now: Date): string {
  const part = (o: object) => b64(JSON.stringify(o));
  const claims = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: contact })}`;
  return `vapid t=${claims}.${b64(sign('sha256', Buffer.from(claims), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }))}, k=${keys.publicKey}`;
}

/** One alert to one phone, sealed for it. 'gone' = its service says that the address is dead; a refusal throws push_<status>. */
export async function pushTo(
  how: { keys: AlertKeys; contact: string; send: PushFetch },
  to: { endpoint: string; p256dh: string; auth: string },
  alert: { text: object; topic: string; ttl: number; urgency: 'normal' | 'high' },
): Promise<'sent' | 'gone'> {
  const { status } = await how.send(to.endpoint, {
    method: 'POST',
    headers: {
      authorization: vapidHeader(how.keys, to.endpoint, how.contact, new Date()),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(alert.ttl),
      urgency: alert.urgency,
      topic: alert.topic,
    },
    body: encryptAlert(JSON.stringify(alert.text), to),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (status === 404 || status === 410) return 'gone';
  if (status >= 300) throw new Error(`push_${status}`);
  return 'sent';
}

/** The code of a failed alert for the log: never an address or a name. */
export function alertErrorCode(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown; message?: unknown };
  return typeof e?.code === 'string' ? e.code : typeof e?.message === 'string' && /^push_\d+$/.test(e.message) ? e.message : String(e?.name ?? 'unknown');
}

/** What the phone shows. web/public/alerts-sw.js only displays it. */
export function alertText(t: Pick<Target, 'lang' | 'authorName'> & About): { title: string; body: string; chat?: string; work?: string; lang: string } {
  const ar = t.lang === 'ar';
  // a note under a record: neither its text nor which record
  if ('recordId' in t) {
    const body = t.named ? (ar ? 'أشار إليك في ملاحظة' : 'Vous a cité dans une note') : ar ? 'ملاحظة جديدة' : 'Nouvelle note';
    return { title: t.authorName, body, work: t.recordId, lang: t.lang };
  }
  const fresh = ar ? 'رسالة جديدة' : 'Nouveau message';
  return {
    title: t.title ?? t.authorName,
    body: t.title === null ? fresh : `${fresh} ${ar ? 'من' : 'de'} ${t.authorName}`,
    chat: t.chatId,
    lang: t.lang,
  };
}

/** what: 'message' = team_chat.send, 'note' = notes.post (1631). */
export type ChatAlerts = (token: string, what: 'message' | 'note', id: string, log: { warn: (o: object, msg: string) => void }) => void;

export function makeChatAlerts(
  deps: ExecDeps & { keys: AlertKeys | null; contact: string; fetch?: PushFetch | undefined; delayMs?: number | undefined },
): ChatAlerts {
  const { keys, contact, fetch: send = fetch as unknown as PushFetch, delayMs = DELAY_MS, ...exec } = deps;
  const alerts = INTERNAL_REGISTRY.get('team_chat.alerts');
  const workAlerts = INTERNAL_REGISTRY.get('team_chat.work_alerts');
  const gone = INTERNAL_REGISTRY.get('team_chat.push_gone');
  if (!alerts || !workAlerts || !gone) throw new Error('team_chat alert ops missing');
  if (!keys) return () => {};

  async function ring(token: string, to: Target): Promise<void> {
    if (!isPushAddress(to.endpoint)) return;
    // a phone that was off receives one alert per chat or record, the last one
    const topic = ('chatId' in to ? to.chatId : to.recordId).replaceAll('-', '');
    const answer = await pushTo({ keys: keys!, contact, send }, to, { text: alertText(to), topic, ttl: TTL_S, urgency: 'high' });
    if (answer === 'gone') await runOp(exec, gone!, token, { id: to.id, endpoint: to.endpoint });
  }

  return (token, what, id, log) => {
    const warn = (err: unknown) => log.warn({ code: alertErrorCode(err) }, 'team_chat_alert_failed');
    setTimeout(() => {
      void (async () => {
        const to = (await (what === 'message' ? runOp(exec, alerts, token, { messageId: id }) : runOp(exec, workAlerts, token, { noteId: id }))) as Target[];
        for (const r of await Promise.allSettled(to.map((x) => ring(token, x)))) if (r.status === 'rejected') warn(r.reason);
      })().catch(warn);
    }, delayMs).unref();
  };
}
