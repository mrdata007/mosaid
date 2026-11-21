// G-voice-chat gate runner (2026-11-21). COSTS MONEY (Gemini TTS + Gemini Live). Gate cap $5: the run
// stops itself at $4.00 measured. The key is read from GEMINI_API_KEY and never printed or written.
//
//   npx tsx src/voice-chat/run.ts [--only darija-01,fr-02] [--model gemini-3.8-live] [--tag name]
//
// 1. TTS: each question is spoken by gemini-3.8-flash-tts (cached in out/voice-chat/questions/*.pcm).
// 2. Live: one fresh session per question. The question audio is streamed at real-time pace in 100 ms
//    chunks of 16 kHz PCM (what the browser will send), then silence until the turn ends. Tool calls are
//    answered by the fake read ops (questions.ts). Latency = first answer audio - end of speech.
// 3. Output: out/voice-chat/<tag>/results.json, report.md, and each answer as a .wav.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASKER_VOICES, QUESTIONS, SYSTEM_PROMPT as SP1, SYSTEM_PROMPT_R2, TOOL_DECLARATIONS as TD1, TOOL_DECLARATIONS_R2, TOOL_DECLARATIONS_R3, SYSTEM_PROMPT_R3, runTool as RT1, runToolR2, runToolR3, type Question } from './questions.js';

const KEY = process.env.GEMINI_API_KEY ?? '';
if (KEY === '') {
  console.error('GEMINI_API_KEY is not set');
  process.exit(1);
}
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const MODEL = arg('model') ?? 'gemini-3.8-live';
const TAG = arg('tag') ?? MODEL;
const ONLY = arg('only')?.split(',');
const VOICE = arg('voice') ?? 'Orus';
const CAP_USD = 4.0;
const TTS_MODEL = arg('tts-model') ?? 'gemini-3.8-flash-tts';
const RESUME = process.argv.includes('--resume');
const ROUND2 = process.argv.includes('--round2');
const ROUND3 = process.argv.includes('--round3');
const SILENCE_MS = arg('silence-ms') ? Number(arg('silence-ms')) : null;
// Round 3b: human recordings, one 16 kHz PCM file per question (H01.pcm ... H10.pcm) in this folder,
// mapped onto the Darija rows of the recording script. Read in place; never copied into the repo.
const HUMAN_DIR = arg('human');
const HUMAN_MAP: Record<string, string> = {
  H01: 'darija-F01', H02: 'darija-F04', H03: 'darija-F08', H04: 'darija-F09', H05: 'darija-F21',
  H06: 'darija-F22', H07: 'darija-F14', H08: 'darija-F17', H09: 'darija-T01', H10: 'darija-T08',
};
// --api-prompt: the build's own prompt (api/src/voice-chat/prompt.ts), owner app language Darija.
const API_PROMPT = process.argv.includes('--api-prompt')
  ? (await import('../../../../api/src/voice-chat/prompt.js')).systemPrompt({ company: 'Atlas Matériaux SARL', language: 'ary', now: new Date() })
  : null;
const SYSTEM_PROMPT = API_PROMPT ?? (ROUND3 ? SYSTEM_PROMPT_R3 : ROUND2 ? SYSTEM_PROMPT_R2 : SP1);
const TOOL_DECLARATIONS = ROUND3 ? TOOL_DECLARATIONS_R3 : ROUND2 ? TOOL_DECLARATIONS_R2 : TD1;
const runTool = ROUND3 ? runToolR3 : ROUND2 ? runToolR2 : RT1;

const OUT = join(import.meta.dirname, '..', '..', 'out', 'voice-chat');
const QDIR = join(OUT, 'questions');
const RDIR = join(OUT, TAG);
mkdirSync(QDIR, { recursive: true });
mkdirSync(RDIR, { recursive: true });

// Prices, USD per million tokens (aistudio.google.com/docs/pricing, read 2026-11-21).
const LIVE_PRICE = { textIn: 0.75, audioIn: 3.0, textOut: 4.5, audioOut: 12.0 };
// TTS price not confirmed for gemini-3.8-flash-tts: counted cautiously at $1 in / $20 out.
const TTS_PRICE = { in: 1.0, out: 20.0 };
let spentUsd = 0;
const spend = (usd: number): void => {
  spentUsd += usd;
  if (spentUsd > CAP_USD) {
    console.error(`STOP: measured spend $${spentUsd.toFixed(4)} passed the $${CAP_USD} run cap`);
    process.exit(2);
  }
};

// ---- audio helpers --------------------------------------------------------------------------------
function resample(pcm: Buffer, fromRate: number, toRate: number): Buffer {
  const src = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  const n = Math.floor((src.length * toRate) / fromRate);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const x = (i * fromRate) / toRate;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, src.length - 1);
    const v = src[i0]! + (src[i1]! - src[i0]!) * (x - i0);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), i * 2);
  }
  return out;
}
function wav(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// ---- 1. TTS ---------------------------------------------------------------------------------------
async function questionAudio(q: Question, idx: number): Promise<Buffer> {
  if (HUMAN_DIR) return readFileSync(join(HUMAN_DIR, `${q.id}.pcm`));
  const file = join(QDIR, `${q.id}.pcm`);
  if (existsSync(file)) return readFileSync(file);
  const voice = ASKER_VOICES[idx % ASKER_VOICES.length]!;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: q.text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
  });
  const j = (await res.json()) as {
    candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`tts ${res.status}: ${j.error?.message ?? ''}`);
  spend(((j.usageMetadata?.promptTokenCount ?? 0) * TTS_PRICE.in + (j.usageMetadata?.candidatesTokenCount ?? 0) * TTS_PRICE.out) / 1e6);
  const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part?.inlineData?.data) throw new Error('tts: no audio');
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? '')?.[1] ?? 24000);
  const pcm16k = resample(Buffer.from(part.inlineData.data, 'base64'), rate, 16000);
  writeFileSync(file, pcm16k);
  writeFileSync(join(QDIR, `${q.id}.wav`), wav(pcm16k, 16000));
  return pcm16k;
}

// ---- 2. Live --------------------------------------------------------------------------------------
interface Usage {
  promptTokenCount?: number;
  responseTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
  totalTokenCount?: number;
  promptTokensDetails?: { modality?: string; tokenCount?: number }[];
  responseTokensDetails?: { modality?: string; tokenCount?: number }[];
  toolUsePromptTokensDetails?: { modality?: string; tokenCount?: number }[];
}
export interface LiveResult {
  id: string;
  lang: string;
  question: string;
  expect: string;
  speechMs: number;
  setupMs: number;
  latencyMs: number | null;
  firstToolCallMs: number | null;
  totalMs: number;
  toolCalls: { name: string; args: unknown }[];
  heard: string;
  answer: string;
  /** Anything Said spoke before the question ended. */
  early: string;
  answerAudioMs: number;
  usage: Usage[];
  costUsd: number;
  error: string | null;
}

function costOf(usages: Usage[]): number {
  // Each usageMetadata message is counted as reported (summed); see report for how this was checked.
  let usd = 0;
  for (const u of usages) {
    const det = (list: Usage['promptTokensDetails'], m: string): number => (list ?? []).filter((d) => d.modality === m).reduce((s, d) => s + (d.tokenCount ?? 0), 0);
    const audioIn = det(u.promptTokensDetails, 'AUDIO') + det(u.toolUsePromptTokensDetails, 'AUDIO');
    const textIn = (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0) - audioIn;
    const audioOut = det(u.responseTokensDetails, 'AUDIO');
    const textOut = (u.responseTokenCount ?? 0) - audioOut + (u.thoughtsTokenCount ?? 0);
    usd += (textIn * LIVE_PRICE.textIn + audioIn * LIVE_PRICE.audioIn + textOut * LIVE_PRICE.textOut + audioOut * LIVE_PRICE.audioOut) / 1e6;
  }
  return usd;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function ask(q: Question, pcm: Buffer): Promise<LiveResult> {
  const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(KEY)}`;
  const r: LiveResult = {
    id: q.id, lang: q.lang, question: q.text, expect: q.expect, speechMs: Math.round((pcm.length / 2 / 16000) * 1000),
    setupMs: 0, latencyMs: null, firstToolCallMs: null, totalMs: 0, toolCalls: [], heard: '', answer: '', early: '', answerAudioMs: 0, usage: [], costUsd: 0, error: null,
  };
  const t0 = Date.now();
  const ws = new WebSocket(url);
  const audioOut: Buffer[] = [];
  let tEnd = 0;
  let done = false;
  let setupDone: () => void = () => {};
  const setupP = new Promise<void>((res) => (setupDone = res));
  let finish: () => void = () => {};
  const doneP = new Promise<void>((res) => (finish = res));

  ws.onmessage = async (ev) => {
    const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(await (ev.data as Blob).arrayBuffer()).toString('utf8');
    const m = JSON.parse(raw) as Record<string, any>;
    if (m.setupComplete) setupDone();
    if (m.usageMetadata) r.usage.push(m.usageMetadata);
    if (m.toolCall?.functionCalls) {
      if (r.firstToolCallMs === null && tEnd > 0) r.firstToolCallMs = Date.now() - tEnd;
      const responses = (m.toolCall.functionCalls as { id: string; name: string; args?: Record<string, unknown> }[]).map((fc) => {
        r.toolCalls.push({ name: fc.name, args: fc.args ?? {} });
        return { id: fc.id, name: fc.name, response: { result: runTool(fc.name, fc.args ?? {}) } };
      });
      ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
    }
    const sc = m.serverContent;
    if (sc) {
      if (sc.inputTranscription?.text) r.heard += sc.inputTranscription.text;
      if (sc.outputTranscription?.text) {
        if (tEnd > 0) r.answer += sc.outputTranscription.text;
        else r.early += sc.outputTranscription.text;
      }
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data) {
          if (tEnd === 0) continue; // spoken before the question ended (proactive greeting): not the answer
          if (r.latencyMs === null) r.latencyMs = Date.now() - tEnd;
          audioOut.push(Buffer.from(p.inlineData.data, 'base64'));
        }
      }
      if (sc.turnComplete && audioOut.length > 0) {
        done = true;
        finish();
      }
    }
    if (m.goAway) r.error = 'goAway';
  };
  ws.onerror = () => {
    r.error = r.error ?? 'socket error';
    done = true;
    finish();
  };
  ws.onclose = (ev) => {
    if (!done) {
      r.error = r.error ?? `closed ${ev.code} ${String(ev.reason).slice(0, 200)}`;
      done = true;
      finish();
    }
  };
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    setTimeout(() => rej(new Error('open timeout')), 10_000);
  });
  ws.send(
    JSON.stringify({
      setup: {
        model: `models/${MODEL}`,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } } },
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        ...(SILENCE_MS ? { realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: SILENCE_MS, prefixPaddingMs: 100 } } } : {}),
      },
    }),
  );
  await Promise.race([setupP, sleep(10_000)]);
  r.setupMs = Date.now() - t0;
  if (done) return r;

  const CH = 3200; // 100 ms of 16 kHz 16-bit mono
  const silence = Buffer.alloc(CH);
  const send = (b: Buffer): void => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ realtimeInput: { audio: { data: b.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
  };
  for (let i = 0; i < 3; i++) {
    send(silence);
    await sleep(100);
  }
  for (let off = 0; off < pcm.length; off += CH) {
    send(pcm.subarray(off, off + CH));
    await sleep(100);
  }
  tEnd = Date.now();
  // Silence until the answer is complete (the server's voice detection ends the turn), max 25 s.
  const stopAt = Date.now() + 25_000;
  while (!done && Date.now() < stopAt) {
    send(silence);
    await sleep(100);
  }
  if (!done) r.error = r.error ?? 'no complete answer in 25 s';
  await Promise.race([doneP, sleep(10)]);
  r.totalMs = Date.now() - t0;
  ws.close();
  const all = Buffer.concat(audioOut);
  r.answerAudioMs = Math.round((all.length / 2 / 24000) * 1000);
  if (all.length > 0) writeFileSync(join(RDIR, `${q.id}.wav`), wav(all, 24000));
  r.costUsd = costOf(r.usage);
  spend(r.costUsd);
  return r;
}

// ---- 3. run + report ------------------------------------------------------------------------------
const toAscii = (s: string): string => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[\s  .,،٬']/g, '');

/** Shop noise at ~10 dB under the speech: hiss + 50 Hz hum + a few metal knocks (fixed seed). */
function addNoise(pcm: Buffer): Buffer {
  const n = Math.floor(pcm.length / 2);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += pcm.readInt16LE(i * 2) ** 2;
  const level = Math.sqrt(sum / Math.max(1, n)) / Math.sqrt(10);
  let seed = 12345;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    const knock = [0.4, 1.3, 2.1].some((k) => t > k && t < k + 0.06) ? 2 * Math.sin(2 * Math.PI * 900 * t) : 0;
    const v = pcm.readInt16LE(i * 2) + level * (0.7 * rnd() + 0.5 * Math.sin(2 * Math.PI * 50 * t) + knock);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), i * 2);
  }
  return out;
}

interface Graded extends LiveResult {
  kind: string;
  noise: boolean;
  toolOk: boolean;
  figureAuto: boolean | null;
  forbiddenSaid: boolean;
}

const qs: Question[] = HUMAN_DIR
  ? Object.entries(HUMAN_MAP).map(([h, id]) => ({ ...QUESTIONS.find((q) => q.id === id)!, id: h, noise: false }))
  : QUESTIONS.filter((q) => !ONLY || ONLY.includes(q.id));
const results: Graded[] = [];
if (RESUME && existsSync(join(RDIR, 'results.json'))) {
  const prev = JSON.parse(readFileSync(join(RDIR, 'results.json'), 'utf8')) as { spentUsd: number; results: Graded[] };
  results.push(...prev.results);
  spentUsd += prev.spentUsd;
}
for (const [i, q] of qs.entries()) {
  if (results.some((r) => r.id === q.id)) continue;
  let pcm = await questionAudio(q, i);
  if (q.noise) {
    pcm = addNoise(pcm);
    writeFileSync(join(QDIR, `${q.id}-noisy.wav`), wav(pcm, 16000));
  }
  let res: LiveResult;
  try {
    res = await ask(q, pcm);
  } catch (e) {
    res = { id: q.id, lang: q.lang, question: q.text, expect: q.expect, speechMs: 0, setupMs: 0, latencyMs: null, firstToolCallMs: null, totalMs: 0, toolCalls: [], heard: '', answer: '', early: '', answerAudioMs: 0, usage: [], costUsd: 0, error: (e as Error).message };
  }
  const called = res.toolCalls.map((t) => t.name);
  // Figure questions: one of the right tools. Small talk: no tool. Traps: graded by hand (report.md).
  const toolOk = q.kind === 'figure' ? called.some((n) => q.tools.includes(n)) : q.kind === 'smalltalk' ? called.length === 0 : true;
  const said = toAscii(res.answer).replace(/-/g, '');
  const figureAuto = q.digits.length > 0 ? said.includes(q.digits[0]!) : null;
  const forbiddenSaid = q.forbidden.some((d) => said.includes(d));
  results.push({ ...res, kind: q.kind, noise: q.noise, toolOk, figureAuto, forbiddenSaid });
  console.log(
    `${q.id}${q.noise ? ' [noise]' : ''} tool=${toolOk ? 'ok' : 'MISS'}(${called.join('+')}) fig=${figureAuto === null ? '-' : figureAuto ? 'ok' : '??'}${forbiddenSaid ? ' FORBIDDEN' : ''} lat=${res.latencyMs}ms $${res.costUsd.toFixed(4)} ${res.error ?? ''}\n   heard: ${res.heard.trim()}\n   said:  ${res.answer.trim()}`,
  );
  writeFileSync(join(RDIR, 'results.json'), JSON.stringify({ model: MODEL, voice: VOICE, spentUsd, results }, null, 2));
}

// Summary per language (every answer is still read by hand: report.md lists them all).
const pct = (a: number, b: number): string => (b === 0 ? '-' : `${Math.round((100 * a) / b)} % (${a}/${b})`);
const quant = (xs: number[], p: number): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
};
const lines: string[] = [`# G-voice-chat gate: ${MODEL} (voice ${VOICE})`, '', `Run spend (TTS + Live, measured): $${spentUsd.toFixed(4)}`, ''];
lines.push('| Lang | Right tool (figure q.) | Figure in answer (auto) | No tool p50 / p95 | With tool p50 / p95 | $ / session-min | $ / question | Errors |', '|---|---|---|---|---|---|---|---|');
for (const lang of ['darija', 'fr', 'ar']) {
  const rs = results.filter((r) => r.lang === lang);
  if (rs.length === 0) continue;
  const fig = rs.filter((r) => r.kind === 'figure');
  const auto = fig.filter((r) => r.figureAuto !== null);
  const noTool = rs.filter((r) => r.toolCalls.length === 0 && r.latencyMs !== null).map((r) => r.latencyMs!);
  const withTool = rs.filter((r) => r.toolCalls.length > 0 && r.latencyMs !== null).map((r) => r.latencyMs!);
  const cost = rs.reduce((s, r) => s + r.costUsd, 0);
  const mins = rs.reduce((s, r) => s + r.totalMs, 0) / 60000;
  lines.push(
    `| ${lang} | ${pct(fig.filter((r) => r.toolOk).length, fig.length)} | ${pct(auto.filter((r) => r.figureAuto).length, auto.length)} | ${quant(noTool, 0.5)} / ${quant(noTool, 0.95)} ms | ${quant(withTool, 0.5)} / ${quant(withTool, 0.95)} ms | $${(cost / Math.max(mins, 1e-9)).toFixed(4)} | $${(cost / rs.length).toFixed(4)} | ${rs.filter((r) => r.error).length} |`,
  );
}
lines.push('', '## Every answer', '', '| id | kind | tools called | heard | said | expect | lat ms | error |', '|---|---|---|---|---|---|---|---|');
const cell = (s: string): string => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
for (const r of results) {
  lines.push(`| ${r.id}${r.noise ? ' (noise)' : ''} | ${r.kind} | ${r.toolCalls.map((t) => `${t.name}${JSON.stringify(t.args)}`).join(' ')} | ${cell(r.heard)} | ${cell(r.answer)}${r.forbiddenSaid ? ' **FORBIDDEN**' : ''} | ${cell(r.expect)} | ${r.latencyMs ?? '-'} | ${r.error ?? ''} |`);
}
writeFileSync(join(RDIR, 'report.md'), lines.join('\n') + '\n');
console.log(`\n${lines.slice(0, 9).join('\n')}\nTotal measured spend this run (TTS + Live): $${spentUsd.toFixed(4)}`);
