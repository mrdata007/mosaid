// "No code path stores a token" (plan W3, W-D3): the session lives in an httpOnly cookie the script
// cannot read. No file under src/ (tests aside) may touch browser storage or document.cookie, except
// lib/prefs.ts, which keeps screen preferences (optional columns, favourites, the day the trial strip was
// hidden) — never a token or a PIN; checked below. FW3 adds ONE narrow exception to "no business data": the Pointage outbox
// (`pointage.outbox`): a roll call saved with no network (employee ids, present / absent, minutes: no name, CIN or rate)
// waits there to be sent again with its first event id (MOS-UX-017).
// 2026-12-24 (work without internet, docs/offline.md): offline/store.ts, the second file, holds IndexedDB `mosaid-offline`:
// names and quantities (Boss's rule: no money) and work not sent yet. What enters is checked in offline/__tests__/engine.test.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : sources(p);
    return /\.(ts|tsx)$/.test(n) && !/\.test\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe('no token storage', () => {
  it('no source but lib/prefs.ts and offline/store.ts touches localStorage, sessionStorage, indexedDB or document.cookie', () => {
    const banned = /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/;
    const files = sources(join(process.cwd(), 'src'));
    expect(files.length).toBeGreaterThan(5);
    const allowed = join(process.cwd(), 'src', 'lib', 'prefs.ts');
    const drawer = join(process.cwd(), 'src', 'offline', 'store.ts');
    expect(files.filter((f) => f !== allowed && f !== drawer && banned.test(readFileSync(f, 'utf8')))).toEqual([]);
    expect(readFileSync(drawer, 'utf8')).not.toMatch(/\b(localStorage|sessionStorage|document\.cookie)\b/);
  });

  it('lib/prefs.ts is only called with screen-preference keys', () => {
    const callers = sources(join(process.cwd(), 'src')).filter((f) => /\b(readPref|writePref)\(/.test(readFileSync(f, 'utf8')) && !f.endsWith('prefs.ts'));
    expect(callers.length).toBeGreaterThan(0);
    for (const f of callers) {
      const text = readFileSync(f, 'utf8');
      const keys = [...text.matchAll(/(?:readPref|writePref)\(\s*`([^`]*)`/g)].map((m) => m[1]);
      expect(keys.length).toBeGreaterThan(0);
      // home.recent: ids of the apps last opened from Home (this exact key, nothing else under home.);
      // alerts.for: the id of the person who said yes to the alerts of Messages on this phone (docs/messages.md);
      // assistant.alerts: which alerts of the assistant each person asked for on this phone, per company: ids and yes / no (docs/assistant-alerts.md);
      // recover.reloads: how many times a page that could not load was opened again (lib/recovery.ts), a number and a time
      for (const k of keys.filter((x) => x !== 'home.recent' && x !== 'alerts.for' && x !== 'assistant.alerts' && x !== 'recover.reloads')) expect(k).toMatch(/\.(columns|favorites|hiddenOn|start|noticeSeen|lang|theme|outbox)$/);
      expect(text).not.toMatch(/(?:readPref|writePref)\([^)]*\b(pin|token|secret|session)/i);
    }
  });
});
