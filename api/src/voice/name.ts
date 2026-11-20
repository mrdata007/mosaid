// The name clip's key (voice slice 6): sha256 hex of '<voice>|<lang>|<pack>|<normalised name>'.
// The database computes the same (app._voice_name_hash, 0111); the route checks both agree.
import { createHash } from 'node:crypto';

export const voiceNameHash = (voice: string, lang: string, pack: string, name: string): string =>
  createHash('sha256').update(`${voice}|${lang}|${pack}|${name}`, 'utf8').digest('hex');
