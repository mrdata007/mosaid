#!/usr/bin/env node
// Uploads the Mosaid e-mail HTML templates (FR + AR, folder erp-data/ops/email-templates) to Brevo and prints
// the id map the API reads as MAIL_TEMPLATE_IDS (see api/src/mail/brevo.ts, deploy/mosaid.env.example).
//
//   node tools/brevo-upload-templates.mjs [--dir <folder>]                 DRY RUN (default): reads the files,
//                                                                          checks them, prints the plan, calls nothing
//   BREVO_API_KEY=... node tools/brevo-upload-templates.mjs --apply        creates / updates the templates in Brevo
//
// Dry run never touches the network and needs no key. --apply needs BREVO_API_KEY in the environment (never
// as an argument, never printed) and is started by Ali only, once, after the release. A template whose Brevo
// name already exists is UPDATED (same id), not duplicated, so a second run is safe.
// Options: --dir <folder>  (default ../erp-data/ops/email-templates next to this repo)
//          --sender-email  (default contact@mosaid.ma)   --sender-name (default Mosaid)   --reply-to (default = sender)
// Not uploaded: demo-reply (already live in Brevo as template #1, sent by hand).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const API = 'https://api.brevo.com/v3';
export const SKIP = new Set(['demo-reply']);
export const EXPECTED_FILES = 54; // 27 templates x FR + AR
const FILE = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(fr|ar)\.html$/;
const ALLOWED_LINKS = /^https:\/\/(app\.mosaid\.ma|mosaid\.ma|wa\.me\/212660904166)(?=[/?#"'\s]|$)/;

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const decode = (s) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m]);

/** The <title> of an HTML file (it is the subject of the template), entities decoded. */
export function parseTitle(html) {
  const m = /<title>([^<]*)<\/title>/i.exec(html);
  return m ? decode(m[1]).trim() : '';
}

/** Names used as {{ params.NAME }} anywhere in the file. */
export function paramsOf(html) {
  return [...new Set([...html.matchAll(/params\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))].sort();
}

/** Notes that do not stop an upload: Brevo's own {{ unsubscribe }} only touches Brevo's blocklist, not the app's opt-out. */
export function warningsOf(html) {
  return /\{\{\s*unsubscribe\s*\}\}/i.test(html) ? ['uses Brevo {{ unsubscribe }} (fine for e-mails Mosaid sends itself; the app opt-out is params.UNSUB_URL)'] : [];
}

/** Problems that would make a send wrong; --apply refuses to upload while there are any. */
export function problemsOf(html) {
  const out = [];
  if (!parseTitle(html)) out.push('no <title> (the subject)');
  if (/<script/i.test(html)) out.push('contains <script>');
  for (const m of html.matchAll(/(?:href|src)\s*=\s*"([^"]*)"/gi)) {
    const u = m[1];
    if (u === '' || u.startsWith('{{') || u.startsWith('mailto:') || u.startsWith('#')) continue;
    if (!ALLOWED_LINKS.test(u)) out.push(`link outside the allowed hosts: ${u}`);
  }
  return out;
}

/** Every <area>-<lang>.html of the folder: [{ key, base, lang, file, html, subject, params, problems, warnings }] sorted by key. */
export function collectTemplates(dir) {
  const out = [];
  for (const file of readdirSync(dir).sort()) {
    const m = FILE.exec(file);
    if (!m || SKIP.has(m[1])) continue;
    const html = readFileSync(join(dir, file), 'utf8');
    out.push({ key: `${m[1]}-${m[2]}`, base: m[1], lang: m[2], file, html, subject: parseTitle(html), params: paramsOf(html), problems: problemsOf(html), warnings: warningsOf(html) });
  }
  return out;
}

/** Templates with only one language, or a count that is not 54. */
export function coverage(list) {
  const warnings = [];
  const by = new Map();
  for (const t of list) by.set(t.base, (by.get(t.base) ?? new Set()).add(t.lang));
  for (const [base, langs] of by) if (langs.size !== 2) warnings.push(`${base}: only ${[...langs].join('')}`);
  if (list.length !== EXPECTED_FILES) warnings.push(`found ${list.length} files, expected ${EXPECTED_FILES}`);
  return warnings;
}

const brevoName = (t) => `mosaid-${t.key}`;

function parseArgs(argv) {
  const o = { apply: false, dir: null, senderEmail: 'contact@mosaid.ma', senderName: 'Mosaid', replyTo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a === '--dir') o.dir = argv[++i];
    else if (a === '--sender-email') o.senderEmail = argv[++i];
    else if (a === '--sender-name') o.senderName = argv[++i];
    else if (a === '--reply-to') o.replyTo = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

async function call(fetchImpl, key, method, path, body) {
  const res = await fetchImpl(`${API}${path}`, {
    method,
    headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`Brevo ${method} ${path.split('?')[0]} answered ${res.status}`);
  return res.status === 204 ? null : res.json();
}

/**
 * @param argv    command line options (without node and the script)
 * @param env     process.env (BREVO_API_KEY)
 * @param io      { fetch, log } (tests inject their own; the default is the real fetch and console.log)
 * @returns       { idMap } with the Brevo ids after --apply, {} in a dry run
 */
export async function main(argv, env, io = {}) {
  const log = io.log ?? ((s) => console.log(s));
  const fetchImpl = io.fetch ?? fetch;
  const o = parseArgs(argv);
  const dir = resolve(o.dir ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'erp-data', 'ops', 'email-templates'));
  const list = collectTemplates(dir);
  const warnings = coverage(list);
  const bad = list.filter((t) => t.problems.length > 0);

  log(`${o.apply ? 'APPLY' : 'DRY RUN (nothing is sent to Brevo)'} - folder ${dir}`);
  for (const t of list) {
    log(`  ${t.key.padEnd(38)} ${t.lang}  "${t.subject}"  params: ${t.params.join(', ') || '-'}`);
    for (const p of t.problems) log(`      PROBLEM: ${p}`);
    for (const w of t.warnings) log(`      note: ${w}`);
  }
  for (const w of warnings) log(`WARNING: ${w}`);
  log(`${list.length} templates, ${bad.length} with problems, sender ${o.senderName} <${o.senderEmail}>`);

  if (!o.apply) {
    log('Dry run only. Nothing was uploaded. The id map is printed by --apply.');
    return { idMap: {}, list };
  }
  const key = (env.BREVO_API_KEY ?? '').trim();
  if (!key) throw new Error('BREVO_API_KEY is not set (environment only)');
  if (bad.length > 0) throw new Error('fix the PROBLEM lines first, nothing was uploaded');
  if (list.length === 0) throw new Error('no template files found');

  // Existing templates by name: update instead of duplicating.
  const existing = new Map();
  for (let offset = 0; ; offset += 1000) {
    const page = await call(fetchImpl, key, 'GET', `/smtp/templates?limit=1000&offset=${offset}&sort=asc`);
    for (const t of page.templates ?? []) existing.set(t.name, t.id);
    if ((page.templates ?? []).length < 1000) break;
  }
  const idMap = {};
  for (const t of list) {
    const body = {
      templateName: brevoName(t),
      subject: t.subject,
      htmlContent: t.html,
      sender: { name: o.senderName, email: o.senderEmail },
      replyTo: o.replyTo ?? o.senderEmail,
      isActive: true,
    };
    const have = existing.get(brevoName(t));
    if (have) {
      await call(fetchImpl, key, 'PUT', `/smtp/templates/${have}`, body);
      idMap[t.key] = have;
    } else {
      const made = await call(fetchImpl, key, 'POST', '/smtp/templates', body);
      idMap[t.key] = made.id;
    }
    log(`  ${have ? 'updated' : 'created'} ${t.key} -> ${idMap[t.key]}`);
  }
  log('MAIL_TEMPLATE_IDS (put this in the server env file):');
  log(JSON.stringify(idMap));
  return { idMap, list };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2), process.env).catch((e) => {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  });
}
