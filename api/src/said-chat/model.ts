// Gemini streaming chat client (real + fake) for Said text chat (0430).
// Server-side only: GEMINI_API_KEY never reaches the browser and is never logged.
// Zero automatic retries so a single turn is never billed twice.

export interface ChatToolDecl {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatToolCall {
  name: string;
  args: Record<string, unknown>;
}

export type ChatContentPart =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

export interface ChatContent {
  role: 'user' | 'model';
  parts: ChatContentPart[];
}

export interface ChatTurnRequest {
  model: string;
  systemText: string;
  contents: ChatContent[];
  tools: ChatToolDecl[];
  maxOutputTokens: number;
}

export interface ChatTurnResult {
  text: string;
  toolCalls: ChatToolCall[];
  finishReason: 'stop' | 'max_tokens' | 'aborted' | 'other';
  usage: { inputTokens: number; outputTokens: number };
}

export interface ChatModelClient {
  streamTurn(req: ChatTurnRequest, onTextDelta: (chunk: string) => void, signal: AbortSignal): Promise<ChatTurnResult>;
}

const GEMINI_HOST = 'https://generativelanguage.googleapis.com';
const UPSTREAM_TIMEOUT_MS = 45_000;

interface GeminiCandidatePart {
  text?: string;
  thought?: boolean;
  functionCall?: { name?: string; args?: Record<string, unknown> };
}

interface GeminiStreamChunk {
  candidates?: Array<{
    content?: { parts?: GeminiCandidatePart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

function mapFinishReason(raw?: string): ChatTurnResult['finishReason'] {
  if (!raw || raw === 'STOP') return 'stop';
  if (raw === 'MAX_TOKENS') return 'max_tokens';
  return 'other';
}

export function realGeminiChatClient(apiKey: string, fetchImpl: typeof fetch = fetch): ChatModelClient {
  return {
    async streamTurn(req, onTextDelta, signal) {
      const url = `${GEMINI_HOST}/v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
      const body: Record<string, unknown> = {
        systemInstruction: { parts: [{ text: req.systemText }] },
        contents: req.contents,
        generationConfig: { maxOutputTokens: req.maxOutputTokens },
      };
      if (req.tools.length > 0) {
        body.tools = [{ functionDeclarations: req.tools }];
      }

      const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
      const combined = AbortSignal.any([signal, timeout]);
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: combined,
      });

      if (!res.ok || !res.body) {
        throw new Error(`gemini_http_${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let text = '';
      const toolCalls: ChatToolCall[] = [];
      let finishReason: ChatTurnResult['finishReason'] = 'stop';
      let inputTokens = 0;
      let outputTokens = 0;

      const handleLine = (line: string) => {
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let parsed: GeminiStreamChunk;
        try {
          parsed = JSON.parse(payload) as GeminiStreamChunk;
        } catch {
          return;
        }
        const cand = parsed.candidates?.[0];
        if (cand?.finishReason) finishReason = mapFinishReason(cand.finishReason);
        for (const part of cand?.content?.parts ?? []) {
          if (part.functionCall?.name) {
            toolCalls.push({
              name: part.functionCall.name,
              args: part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
            });
          } else if (typeof part.text === 'string' && part.text.length > 0 && !part.thought) {
            text += part.text;
            onTextDelta(part.text);
          }
        }
        if (parsed.usageMetadata) {
          if (typeof parsed.usageMetadata.promptTokenCount === 'number') inputTokens = parsed.usageMetadata.promptTokenCount;
          const candTok = parsed.usageMetadata.candidatesTokenCount ?? 0;
          const thoughtTok = parsed.usageMetadata.thoughtsTokenCount ?? 0;
          outputTokens = candTok + thoughtTok;
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            handleLine(buf.slice(0, nl).trim());
            buf = buf.slice(nl + 1);
            nl = buf.indexOf('\n');
          }
        }
        if (buf.trim()) handleLine(buf.trim());
      } catch (err) {
        if (signal.aborted) {
          return { text, toolCalls, finishReason: 'aborted', usage: { inputTokens, outputTokens } };
        }
        throw err;
      } finally {
        reader.releaseLock();
      }

      return { text, toolCalls, finishReason, usage: { inputTokens, outputTokens } };
    },
  };
}

export type FakeTurnHandler = (
  req: ChatTurnRequest,
  onTextDelta: (chunk: string) => void,
  signal: AbortSignal,
) => Promise<ChatTurnResult>;

/**
 * Scripted zero-network Gemini client for SAID_CHAT=fake and automated tests.
 * Default behavior:
 * - Write requests -> polite refusal pointing to Mosaid + PIN (no tool call).
 * - First round -> calls `compta_tableau_de_bord` (or `caisses` / `stock` depending on prompt).
 * - Second round -> summarizes the tool result cleanly in chunks.
 */
export function fakeGeminiChatClient(handler?: FakeTurnHandler): ChatModelClient {
  return {
    async streamTurn(req, onTextDelta, signal) {
      if (handler) return handler(req, onTextDelta, signal);
      if (signal.aborted) return { text: '', toolCalls: [], finishReason: 'aborted', usage: { inputTokens: 0, outputTokens: 0 } };

      const last = req.contents[req.contents.length - 1];
      const hasToolResp = last?.parts.some((p) => 'functionResponse' in p) ?? false;
      const firstUserText =
        [...req.contents]
          .reverse()
          .find((c) => c.role === 'user' && c.parts.some((p) => 'text' in p))
          ?.parts.map((p) => ('text' in p ? p.text : ''))
          .join(' ') ?? '';

      const lower = firstUserText.toLowerCase();
      if (!hasToolResp && /\b(créer|crée|payer|paie|supprimer|supprime|modifier|valider|confirmer|delete|create|pay)\b/.test(lower)) {
        const reply = 'Je peux seulement consulter vos chiffres. Pour cette opération, faites-la directement dans Mosaid avec votre code PIN.';
        for (const chunk of reply.match(/.{1,32}/g) ?? [reply]) {
          if (signal.aborted) return { text: '', toolCalls: [], finishReason: 'aborted', usage: { inputTokens: 80, outputTokens: 20 } };
          onTextDelta(chunk);
        }
        return { text: reply, toolCalls: [], finishReason: 'stop', usage: { inputTokens: 120, outputTokens: 35 } };
      }

      if (!hasToolResp && req.tools.length > 0) {
        const toolName = /\bstock|article|dépôt\b/.test(lower)
          ? 'stock'
          : /\bcaisse|trésorerie|espèces\b/.test(lower)
            ? 'caisses'
            : 'compta_tableau_de_bord';
        return {
          text: '',
          toolCalls: [{ name: toolName, args: {} }],
          finishReason: 'stop',
          usage: { inputTokens: 150, outputTokens: 25 },
        };
      }

      const toolText = last?.parts
        .map((p) => ('functionResponse' in p ? String(p.functionResponse.response.untrusted_data ?? p.functionResponse.response.error ?? '') : ''))
        .filter(Boolean)
        .join('\n');
      const reply = toolText
        ? `Voici vos chiffres Mosaid :\n${toolText.slice(0, 600)}`
        : 'Aucune donnée trouvée pour votre demande.';
      for (const chunk of reply.match(/.{1,40}/g) ?? [reply]) {
        if (signal.aborted) return { text: '', toolCalls: [], finishReason: 'aborted', usage: { inputTokens: 100, outputTokens: 20 } };
        onTextDelta(chunk);
      }
      return { text: reply, toolCalls: [], finishReason: 'stop', usage: { inputTokens: 220, outputTokens: 60 } };
    },
  };
}
