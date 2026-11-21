// VOICE_CHAT and its caps in the server configuration (plan §3.3). Same rules as INBOX_READER: the
// fake is refused on a production server; the paid one needs its key; an error names the variable,
// never a key.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const KEY = 'AIzaFAKE-config-key-never-in-an-error';
const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), WEB_ORIGINS: 'https://app.mosaid.ma' };
const dev = { ...base, COOKIE_SECURE: 'false', HOST: '127.0.0.1', WEB_ORIGINS: 'http://localhost:5173' };

const errorOf = (env: Record<string, string>): string => {
  try {
    loadConfig(env);
  } catch (e) {
    return String((e as Error).message);
  }
  return '';
};

describe('VOICE_CHAT', () => {
  it('off by default, with the default caps', () => {
    expect(loadConfig(base)).toMatchObject({ voiceChat: 'off', voiceChatSessionSeconds: 300, voiceChatDayMinutes: 20, voiceChatMonthMinutes: 60, voiceChatMaxLive: 20 });
  });

  it('fake: refused in production and with Secure cookies; allowed in local dev', () => {
    expect(errorOf({ ...base, VOICE_CHAT: 'fake' })).toMatch(/VOICE_CHAT/);
    expect(errorOf({ ...base, VOICE_CHAT: 'fake', NODE_ENV: 'production' })).toMatch(/VOICE_CHAT/);
    expect(loadConfig({ ...dev, VOICE_CHAT: 'fake' }).voiceChat).toBe('fake');
  });

  it('gemini: needs GEMINI_API_KEY; the error names the variable, never the key', () => {
    expect(errorOf({ ...base, VOICE_CHAT: 'gemini' })).toMatch(/GEMINI_API_KEY/);
    expect(errorOf({ ...base, VOICE_CHAT: 'gemini', GEMINI_API_KEY: '  ' })).toMatch(/GEMINI_API_KEY/);
    const err = errorOf({ ...base, VOICE_CHAT: 'gemini', GEMINI_API_KEY: KEY, VOICE_CHAT_SESSION_SECONDS: '9999' });
    expect(err).toMatch(/VOICE_CHAT_SESSION_SECONDS/);
    expect(err).not.toContain(KEY);
    expect(loadConfig({ ...base, VOICE_CHAT: 'gemini', GEMINI_API_KEY: ` ${KEY} ` })).toMatchObject({ voiceChat: 'gemini', geminiApiKey: KEY });
  });

  it('caps: within the database bounds (seconds 10..540, day 1..1440, month 1..44640), unknown mode refused', () => {
    expect(loadConfig({ ...base, VOICE_CHAT_SESSION_SECONDS: '120', VOICE_CHAT_DAY_MINUTES: '5', VOICE_CHAT_MONTH_MINUTES: '30', VOICE_CHAT_MAX_LIVE: '3' })).toMatchObject({
      voiceChatSessionSeconds: 120,
      voiceChatDayMinutes: 5,
      voiceChatMonthMinutes: 30,
      voiceChatMaxLive: 3,
    });
    expect(errorOf({ ...base, VOICE_CHAT_SESSION_SECONDS: '541' })).toMatch(/VOICE_CHAT_SESSION_SECONDS/);
    expect(errorOf({ ...base, VOICE_CHAT_SESSION_SECONDS: '9' })).toMatch(/VOICE_CHAT_SESSION_SECONDS/);
    expect(errorOf({ ...base, VOICE_CHAT_DAY_MINUTES: '0' })).toMatch(/VOICE_CHAT_DAY_MINUTES/);
    expect(errorOf({ ...base, VOICE_CHAT_MONTH_MINUTES: '44641' })).toMatch(/VOICE_CHAT_MONTH_MINUTES/);
    expect(errorOf({ ...base, VOICE_CHAT_MAX_LIVE: '0' })).toMatch(/VOICE_CHAT_MAX_LIVE/);
    expect(errorOf({ ...base, VOICE_CHAT: 'openai' })).toMatch(/VOICE_CHAT/);
  });
});
