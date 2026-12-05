// The activation token in the outbox is SEALED (1380; lead decision on #382). The admin program has no outbound network:
// it writes the mail to auth.activation_outbox and the customer API sends it. The token must reach the sender without the
// admin program, a database dump or an operator being able to read it, so it is encrypted with RSA-OAEP (SHA-256) under a
// PUBLIC key (ACTIVATION_OUTBOX_PUBLIC_KEY, in the admin program) and opened only with the PRIVATE key
// (ACTIVATION_OUTBOX_PRIVATE_KEY, in the customer API). The admin program cannot decrypt what it wrote. The sealed text is
// erased from the row as soon as the mail is sent or given up. The sender also checks that the opened token hashes to the
// link's stored SHA-256, so a row swapped for another link's is refused.
// Keys: PEM text in the environment (the line breaks may be written as \n). RSA, 2048 bits or more. An error names the
// variable, never a value. Make a pair with:  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072
//   (private, in the API's env file only)    openssl pkey -pubout   (public, in the admin program's env file)
import { constants, createPrivateKey, createPublicKey, privateDecrypt, publicEncrypt, type KeyObject } from 'node:crypto';
import { ActivationToken } from '@erp/contract';

const pem = (s: string): string => s.trim().replace(/\\n/g, '\n');

function rsaOk(k: KeyObject): boolean {
  return k.asymmetricKeyType === 'rsa' && (k.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
}

/** The public key, or null when the text is not an RSA public key of 2048 bits or more. */
export function parseSealPublicKey(text: string): KeyObject | null {
  // node would derive a public key from a private PEM: the program that seals must never hold the opening key
  if (/PRIVATE KEY/.test(text)) return null;
  try {
    const k = createPublicKey(pem(text));
    return rsaOk(k) ? k : null;
  } catch {
    return null;
  }
}

/** The private key (a PRIVATE key only: a public one is refused), or null. */
export function parseSealPrivateKey(text: string): KeyObject | null {
  try {
    const k = createPrivateKey(pem(text));
    return rsaOk(k) ? k : null;
  } catch {
    return null;
  }
}

/** token -> base64 of RSA-OAEP(SHA-256). A different text each call (random padding). */
export function sealToken(publicKey: KeyObject, token: string): string {
  return publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(token, 'utf8')).toString('base64');
}

/** The token, or null when the text is not ours / not for this key / not a token. */
export function openToken(privateKey: KeyObject, sealed: string): string | null {
  try {
    const t = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(sealed, 'base64')).toString('utf8');
    return ActivationToken.safeParse(t).success ? t : null;
  } catch {
    return null;
  }
}
