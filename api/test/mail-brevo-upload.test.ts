// tools/brevo-upload-templates.mjs: a dry run reads and checks the files and calls nothing; --apply needs
// the key from the environment, creates or updates (never duplicates) and prints the MAIL_TEMPLATE_IDS map.
// Fake files and a fake fetch only: no Brevo, no network, no key.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseTemplateIds } from '../src/mail/brevo.js';

type Io = { fetch?: (u: string, i: RequestInit) => Promise<Response>; log?: (s: string) => void };
interface Script {
  main(argv: string[], env: Record<string, string | undefined>, io?: Io): Promise<{ idMap: Record<string, number> }>;
  parseTitle(html: string): string;
  paramsOf(html: string): string[];
  problemsOf(html: string): string[];
}
const SCRIPT = pathToFileURL(join(__dirname, '..', '..', 'tools', 'brevo-upload-templates.mjs')).href;
let script: Script;
let dir: string;

const page = (title: string, body = '<p>{{ params.CODE }}</p>') =>
  `<!doctype html><html><head><title>${title}</title></head><body><a href="https://app.mosaid.ma/x?a=1&amp;b=2">go</a>${body}</body></html>`;

beforeAll(async () => {
  script = (await import(/* @vite-ignore */ SCRIPT)) as Script;
  dir = mkdtempSync(join(tmpdir(), 'brevo-tpl-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'recovery-code-fr.html'), page('Mosaid : votre code &amp; plus'));
  writeFileSync(join(dir, 'recovery-code-ar.html'), page('Mosaid : رمز الاسترداد'));
  writeFileSync(join(dir, 'demo-reply-fr.html'), page('Already live in Brevo'));
  writeFileSync(join(dir, 'README.md'), 'not a template');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('brevo-upload-templates', () => {
  it('reads the title as the subject (entities decoded) and the params of a file', () => {
    expect(script.parseTitle('<title>A &amp; B</title>')).toBe('A & B');
    expect(script.paramsOf('{{ params.CODE }} {{ params.CODE }} {{ params.X_URL }}')).toEqual(['CODE', 'X_URL']);
  });

  it('flags scripts, a missing subject and links outside the allowed hosts', () => {
    expect(script.problemsOf(page('ok'))).toEqual([]);
    expect(script.problemsOf('<html><head></head><body>x</body></html>')).toEqual(['no <title> (the subject)']);
    expect(script.problemsOf(page('t', '<script>1</script>'))).toContain('contains <script>');
    expect(script.problemsOf(page('t', '<a href="https://evil.example/x">x</a>')).join()).toContain('https://evil.example/x');
    expect(script.problemsOf(page('t', '<a href="{{ params.UNSUB_URL }}">x</a><a href="https://wa.me/212660904166">w</a>'))).toEqual([]);
  });

  it('dry run (default): prints the plan, skips demo-reply, never calls fetch, needs no key', async () => {
    let calls = 0;
    const lines: string[] = [];
    const r = await script.main(['--dir', dir], {}, {
      fetch: async () => {
        calls += 1;
        throw new Error('network must not be touched');
      },
      log: (s) => lines.push(s),
    });
    expect(calls).toBe(0);
    expect(r.idMap).toEqual({});
    const out = lines.join('\n');
    expect(out).toContain('DRY RUN');
    expect(out).toContain('recovery-code-fr');
    expect(out).toContain('"Mosaid : votre code & plus"');
    expect(out).not.toContain('demo-reply');
    expect(out).toContain('found 2 files, expected 54');
  });

  it('--apply without BREVO_API_KEY refuses before any call', async () => {
    let calls = 0;
    await expect(
      script.main(['--dir', dir, '--apply'], {}, {
        fetch: async () => {
          calls += 1;
          throw new Error('x');
        },
        log: () => undefined,
      }),
    ).rejects.toThrow(/BREVO_API_KEY/);
    expect(calls).toBe(0);
  });

  it('--apply (fake Brevo): creates new, updates an existing name, prints a map the API accepts', async () => {
    const seen: { method: string; path: string; body?: Record<string, unknown>; key?: string }[] = [];
    const fake = async (u: string, i: RequestInit) => {
      const path = u.replace('https://api.brevo.com/v3', '');
      const method = i.method ?? 'GET';
      seen.push({
        method,
        path: path.split('?')[0]!,
        ...(i.body ? { body: JSON.parse(String(i.body)) as Record<string, unknown> } : {}),
        key: (i.headers as Record<string, string>)['api-key'],
      });
      if (method === 'GET') return new Response(JSON.stringify({ templates: [{ id: 7, name: 'mosaid-recovery-code-ar' }] }), { status: 200 });
      if (method === 'PUT') return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ id: 100 }), { status: 201 });
    };
    const lines: string[] = [];
    const r = await script.main(['--dir', dir, '--apply'], { BREVO_API_KEY: 'fake-key' }, { fetch: fake as never, log: (s) => lines.push(s) });
    expect(r.idMap).toEqual({ 'recovery-code-ar': 7, 'recovery-code-fr': 100 });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /smtp/templates', 'PUT /smtp/templates/7', 'POST /smtp/templates']);
    expect(seen.every((s) => s.key === 'fake-key')).toBe(true);
    const created = seen[2]!.body!;
    expect(created).toMatchObject({
      templateName: 'mosaid-recovery-code-fr',
      subject: 'Mosaid : votre code & plus',
      sender: { name: 'Mosaid', email: 'contact@mosaid.ma' },
      replyTo: 'contact@mosaid.ma',
      isActive: true,
    });
    expect(String(created.htmlContent)).toContain('{{ params.CODE }}');
    const printed = lines[lines.length - 1]!;
    expect(parseTemplateIds(printed)).toEqual({ 'recovery-code-ar': 7, 'recovery-code-fr': 100 });
    expect(lines.join('\n')).not.toContain('fake-key');
  });

  it('--apply refuses while a file has a problem', async () => {
    const bad = mkdtempSync(join(tmpdir(), 'brevo-bad-'));
    try {
      writeFileSync(join(bad, 'x-fr.html'), page('t', '<script>1</script>'));
      let calls = 0;
      await expect(
        script.main(['--dir', bad, '--apply'], { BREVO_API_KEY: 'k' }, { fetch: (async () => { calls += 1; throw new Error('x'); }) as never, log: () => undefined }),
      ).rejects.toThrow(/PROBLEM/);
      expect(calls).toBe(0);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });
});
