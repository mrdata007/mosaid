// One self-contained page for Ali: listen to every clip, tick ✓/✗, play the 15 test sentences stitched from pieces.
import type { SpeechLang } from '../../../../contract/src/index.js';

export interface ReviewPack {
  voice: string;
  lang: SpeechLang;
  clips: { id: string; text: string; file: string }[];
  sentences: { id: string; text: string; clips: string[] }[];
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);

export function renderReview(packs: ReviewPack[], version: string): string {
  const sections = packs.map((p) => {
    const key = `${p.voice}-${p.lang}`;
    const dir = p.lang === 'ary' ? 'rtl' : 'ltr';
    const sent = p.sentences.map((s) => {
      const files = esc(JSON.stringify(s.clips.map((c) => `${p.voice}/${p.lang}/${c}.mp3`)));
      return `<tr><td>${s.id}</td><td dir="${dir}">${esc(s.text)}</td><td><button data-seq="${files}">▶</button></td></tr>`;
    }).join('');
    const clips = p.clips.map((c) =>
      `<tr data-k="${esc(`${key}:${c.id}`)}"><td><code>${esc(c.id)}</code></td><td dir="${dir}">${esc(c.text)}</td>` +
      `<td><button data-play="${esc(`${p.voice}/${p.lang}/${c.file}`)}">▶</button></td>` +
      `<td><button data-mark="ok">✓</button><button data-mark="ko">✗</button></td></tr>`).join('');
    return `<section><h2>${esc(p.voice)} · ${p.lang === 'ary' ? 'Darija' : 'Français'}</h2>` +
      `<h3>Test sentences (pieces joined)</h3><table>${sent}</table>` +
      `<h3>All clips (${p.clips.length})</h3><table>${clips}</table></section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Voice pack ${version} review</title>
<style>body{font:15px system-ui;margin:16px;background:#fff;color:#111}table{border-collapse:collapse;width:100%}
td{border-bottom:1px solid #ddd;padding:4px 6px}tr.ok{background:#e7f8ea}tr.ko{background:#fde8e8}
button{font-size:16px;margin:0 2px}code{font-size:12px;color:#555}</style></head><body>
<h1>Voice pack ${version}: listening review</h1>
<p>▶ plays. ✓ = sounds right, ✗ = redo. Your marks stay in this browser. <button id="dl">Download my review</button></p>
${sections}
<script>
const K = 'voice-review-${version}';
let marks = {};
try { marks = JSON.parse(localStorage.getItem(K) || '{}'); } catch (e) {}
document.querySelectorAll('tr[data-k]').forEach((r) => { if (marks[r.dataset.k]) r.className = marks[r.dataset.k]; });
let a = new Audio();
async function playSeq(files) {
  a.pause();
  for (const f of files) { a = new Audio(f); await new Promise((done) => { a.onended = done; a.onerror = done; a.play(); }); }
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.dataset.play) playSeq([b.dataset.play]);
  else if (b.dataset.seq) playSeq(JSON.parse(b.dataset.seq));
  else if (b.dataset.mark) {
    const r = b.closest('tr'); marks[r.dataset.k] = b.dataset.mark; r.className = b.dataset.mark;
    try { localStorage.setItem(K, JSON.stringify(marks)); } catch (e) {}
  } else if (b.id === 'dl') {
    const u = URL.createObjectURL(new Blob([JSON.stringify(marks, null, 1)], { type: 'application/json' }));
    const l = document.createElement('a'); l.href = u; l.download = 'review.json'; l.click();
  }
});
</script></body></html>`;
}
