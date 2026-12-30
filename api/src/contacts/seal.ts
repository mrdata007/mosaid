// The Google key and the one-time secret of the trip to Google, sealed before they reach the database (1635).
// AES-256-GCM, key = HKDF(FILES_MASTER_KEY) under its own label, bound to its use and its owner (company and person; the trip's
// own state for the secret): a row copied to another person or company does not open. Format: '<master id>:' + base64(iv 12 | cipher text | tag 16).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { MasterKey } from '../files/crypto.js';

export type SealUse = 'google-refresh' | 'google-verifier';
const key = (m: MasterKey) => Buffer.from(hkdfSync('sha256', m.key, Buffer.alloc(0), 'mosaid-contact-sources-v1', 32));
const aad = (use: SealUse, owner: string) => Buffer.from(`${use}:${owner}`, 'utf8');
export const ownerOf = (companyId: string, userId: string): string => `${companyId}:${userId}`;

export function seal(m: MasterKey, use: SealUse, owner: string, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(m), iv);
  c.setAAD(aad(use, owner));
  return `${m.id}:${Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64')}`;
}

/** Throws Error('seal_broken') for another key, owner or use, or a changed value. */
export function unseal(m: MasterKey, use: SealUse, owner: string, sealed: string): string {
  try {
    const i = sealed.indexOf(':');
    if (sealed.slice(0, i) !== m.id) throw new Error();
    const raw = Buffer.from(sealed.slice(i + 1), 'base64');
    const d = createDecipheriv('aes-256-gcm', key(m), raw.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(aad(use, owner));
    d.setAuthTag(raw.subarray(-16));
    return Buffer.concat([d.update(raw.subarray(12, -16)), d.final()]).toString('utf8');
  } catch {
    throw new Error('seal_broken');
  }
}
