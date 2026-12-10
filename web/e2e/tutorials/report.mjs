// Builds FINDINGS.md and README.md in the tutorials folder from the per-module JSON the recordings leave in raw/.
//   node e2e/tutorials/report.mjs            (OUT: C:\dev\mosaid-tutorials, override with TUTORIALS_OUT)
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const OUT = process.env.TUTORIALS_OUT ?? 'C:\\dev\\mosaid-tutorials';
const HOST = process.env.BASE_URL ?? 'http://127.0.0.1:4292 (local stack, invented company)';
const raw = join(OUT, 'raw');
const mods = readdirSync(raw).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(raw, f), 'utf8'))).sort((a, b) => a.nn.localeCompare(b.nn));

const dur = (f) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' });
  const s = Math.round(parseFloat(r.stdout));
  return Number.isFinite(s) ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : '?';
};

let n = 0;
const all = [];
// problems a person spotted on the recordings and wrote down in raw-manual.json (same shape as the automatic ones)
const manual = existsSync(join(OUT, 'raw-manual.json')) ? JSON.parse(readFileSync(join(OUT, 'raw-manual.json'), 'utf8')) : [];
for (const m of mods) for (const f of [...m.findings, ...manual.filter((x) => x.module === m.module)]) all.push({ ...f, id: `F${String(++n).padStart(3, '0')}` });
const count = (s) => all.filter((f) => f.severity === s).length;

let md = `# Findings of the tutorial walk-through\n\nHost: ${HOST}\n\nTotal: ${all.length} (S1 ${count('S1')}, S2 ${count('S2')}, S3 ${count('S3')}, S4 ${count('S4')}).\nS1 crash or server error, S2 a step cannot be done or an error is shown, S3 visible defect (clipped text, wrong format, console error), S4 wording or remark.\n\n`;
for (const m of mods) {
  const fs = all.filter((f) => f.module === m.module);
  md += `## ${m.nn} ${m.module}\n\n`;
  if (!fs.length) md += 'Nothing seen.\n\n';
  for (const f of fs) md += `- **${f.id} ${f.severity}** — step « ${f.step} » (${f.url ?? ''}): ${f.what}\n  screenshot: ${f.shot ?? '-'}\n`;
  md += '\n';
}
writeFileSync(join(OUT, 'FINDINGS.md'), md);

let rd = `# Mosaid tutorial videos\n\nHost recorded: ${HOST}. Format: MP4 H.264, 1280x720, light theme, French. Not committed to git.\n\n`;
for (const m of mods) {
  const f = join(OUT, `${m.nn}-${m.module}.mp4`);
  rd += `## ${m.nn}-${m.module}.mp4 — ${existsSync(f) ? dur(f) : 'no video'}\n\n${m.title}\n\n${m.steps.map((s) => `1. ${s}`).join('\n')}\n\n`;
}
rd += `## Re-run\n\nFrom \`web/\`, one command per module (the module name is the file name in \`web/e2e/tutorials/\`):\n\n\`\`\`\nnpx playwright test -c playwright.tutorials.config.ts ventes\n\`\`\`\n\nAll modules: drop the name. Then \`node e2e/tutorials/report.mjs\` rebuilds this README and FINDINGS.md.\n\n### Local stack (invented company)\n\nIn \`web/\`: \`npx vite build\`; start the API with the harness on its own ports and the preview:\n\n\`\`\`\nMOSAID_E2E_API_PORT=8291 MOSAID_E2E_CONTROL_PORT=8292 MOSAID_E2E_WEB_ORIGIN=http://127.0.0.1:4292 MOSAID_E2E_STATE=mosaid-tuto-e2e.json node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts\nMOSAID_API_TARGET=http://127.0.0.1:8291 npx vite preview --host 127.0.0.1 --port 4292 --strictPort\n\`\`\`\n\nThe first run enrols the seeded owner once (session kept in the temp folder).\n\n### Against the live app (test company)\n\n1. A human signs in once: \`npx tsx e2e/tutorials/sign-in-helper.ts\` (opens a visible Chrome on app.mosaid.ma; you type the PIN; the session is saved to C:\\dev\\mosaid-tutorials\\live-session.json).\n2. Run, per module or all:\n\n\`\`\`\nset BASE_URL=https://app.mosaid.ma\nset STORAGE_STATE=C:\\dev\\mosaid-tutorials\\live-session.json\nnpx playwright test -c playwright.tutorials.config.ts\nnode e2e/tutorials/report.mjs\n\`\`\`\n\nThe scripts never type a password or PIN on any host except the local stack. If the live app asks for the PIN, the module stops and says so in FINDINGS.md. Records are picked by position or created as « Tuto … ». \`TUTO_SLOW=0.3\` makes a quick dry run; the default is human pace.\n`;
writeFileSync(join(OUT, 'README.md'), rd);
console.log(`${mods.length} modules, ${all.length} findings`);
