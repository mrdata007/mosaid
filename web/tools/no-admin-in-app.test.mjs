import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { main, scan, ADMIN_MARKERS } from './no-admin-in-app.mjs';

function dist(files) {
  const d = mkdtempSync(join(tmpdir(), 'noadmin-'));
  mkdirSync(join(d, 'assets'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), body);
  return d;
}

describe('no admin code in the customer bundle (plan D4)', () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  it('finds the admin route, header and cookie in any built file, any case', () => {
    const d = dist({ 'index.html': '<p></p>', 'assets/a.js': 'fetch("/ADMIN/V1/login")', 'assets/b.css': '.x{}', 'assets/c.js': 'h["X-Mosaid-Admin"]="1"' });
    const r = scan(d, ADMIN_MARKERS);
    expect(r.scanned).toBe(4);
    expect(r.hits).toEqual([
      { file: 'assets/a.js', marker: '/admin/v1' },
      { file: 'assets/c.js', marker: 'x-mosaid-admin' },
    ]);
    expect(main([d])).toBe(1);
  });

  it('passes a clean bundle; fails an empty or missing folder', () => {
    expect(main([dist({ 'index.html': '<p></p>', 'assets/a.js': 'fetch("/v1/op/x")' })])).toBe(0);
    expect(main([dist({})])).toBe(1);
    expect(main([join(tmpdir(), 'noadmin-missing-' + Date.now())])).toBe(1);
  });

  it('--admin: the admin bundle makes no customer API call', () => {
    expect(main(['--admin', dist({ 'index.html': '<p></p>', 'assets/a.js': 'fetch("/v1/op/x")' })])).toBe(1);
    expect(main(['--admin', dist({ 'index.html': '<p></p>', 'assets/a.js': 'fetch("/admin/v1/x")' })])).toBe(0);
  });

  // The real bundles, when built (npm run build / build:admin run this check too).
  const app = resolve(import.meta.dirname, '..', 'dist');
  it.skipIf(!existsSync(app))('the built app (dist/) holds no admin string', () => {
    expect(scan(app, ADMIN_MARKERS).hits).toEqual([]);
  });
});
