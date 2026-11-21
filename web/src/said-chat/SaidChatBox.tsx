// Floating Said AI Copilot panel (0430):
// - Lazy-loaded only when the user opens the chat button (keeps first-load JS under 250 kB).
// - Clean light copilot header with Mosaid avatar, live dot, read-only badge, tool-check pills,
//   and integrated pill composer with inline send/stop button.
// - Streams SSE from POST /v1/said-chat/ask with caller's cookie + X-Mosaid-Web.
// - Short history kept in React tab state only (never written to browser storage; gone on reload).
import '../i18n/ns/saidChat';
import { WEB_HEADER } from '@erp/contract';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpIcon, CloseIcon, MosaidMark } from '../views/icons-shell';
import './said-chat.css';

export interface ChatTurn {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
  error?: boolean;
}

export interface SaidChatBoxProps {
  onClose: () => void;
  /** Optional initial turns for tests or previews. */
  initialTurns?: ChatTurn[];
}

function activeLanguage(): 'fr' | 'ar' {
  if (typeof document !== 'undefined') {
    const lang = document.documentElement.lang?.toLowerCase() ?? '';
    if (lang.startsWith('ar') || document.documentElement.dir === 'rtl') return 'ar';
  }
  return 'fr';
}

function errorKeyForCode(code: string | undefined, status: number): 'budget' | 'rateLimit' | 'forbidden' | 'readOnly' | 'generic' {
  if (code === 'ai_budget_exceeded') return 'budget';
  if (code === 'rate_limited' || status === 429) return 'rateLimit';
  if (code === 'forbidden_role' || status === 403) return 'forbidden';
  if (code === 'account_read_only' || code === 'account_blocked') return 'readOnly';
  return 'generic';
}

export default function SaidChatBox({ onClose, initialTurns }: SaidChatBoxProps) {
  const { t } = useTranslation('saidChat');
  const [turns, setTurns] = useState<ChatTurn[]>(() => initialTurns ?? []);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const nextId = useRef((initialTurns?.length ?? 0) + 1);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, thinking, activeTool]);

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setThinking(false);
    setActiveTool(null);
  };

  const clear = () => {
    stop();
    setTurns([]);
  };

  const sendQuestion = async (raw: string) => {
    const text = raw.trim();
    if (!text || streaming) return;

    const history = turns
      .filter((m) => !m.error && m.text.trim().length > 0)
      .slice(-10)
      .map((m) => ({ role: m.role, text: m.text }));

    const userId = nextId.current++;
    const assistantId = nextId.current++;
    setTurns((prev) => [...prev, { id: userId, role: 'user', text }]);
    setInput('');
    setStreaming(true);
    setThinking(true);
    setActiveTool(null);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const messages = [...history, { role: 'user' as const, text }];
      const res = await fetch('/v1/said-chat/ask', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          [WEB_HEADER]: '1',
        },
        body: JSON.stringify({ messages, language: activeLanguage() }),
        signal: ctrl.signal,
      });

      if (!res.ok) {
        let code: string | undefined;
        try {
          const j = (await res.json()) as { code?: string };
          code = j.code;
        } catch {
          // non-JSON error body
        }
        const key = errorKeyForCode(code, res.status);
        setTurns((prev) => [...prev, { id: assistantId, role: 'assistant', text: t(`errors.${key}`), error: true }]);
        return;
      }

      if (!res.body) {
        setTurns((prev) => [...prev, { id: assistantId, role: 'assistant', text: t('errors.generic'), error: true }]);
        return;
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let assistantStarted = false;
      const usedTools: string[] = [];

      const appendDelta = (delta: string) => {
        if (!delta) return;
        setThinking(false);
        setActiveTool(null);
        if (!assistantStarted) {
          assistantStarted = true;
          setTurns((prev) => [
            ...prev,
            { id: assistantId, role: 'assistant', text: delta, tools: usedTools.length > 0 ? [...usedTools] : undefined },
          ]);
        } else {
          setTurns((prev) => prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + delta } : m)));
        }
      };

      const handleEvent = (event: string, dataRaw: string) => {
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(dataRaw) as Record<string, unknown>;
        } catch {
          return;
        }
        if (event === 'thinking' || (event === 'status' && data.state === 'thinking')) {
          setThinking(true);
        } else if (event === 'tool') {
          setThinking(true);
          const name = typeof data.name === 'string' ? data.name : null;
          setActiveTool(name);
          if (name && !usedTools.includes(name)) usedTools.push(name);
        } else if (event === 'delta') {
          appendDelta(typeof data.text === 'string' ? data.text : '');
        } else if (event === 'error') {
          const code = typeof data.code === 'string' ? data.code : undefined;
          const key = errorKeyForCode(code, 500);
          setThinking(false);
          setActiveTool(null);
          setTurns((prev) => [...prev, { id: assistantId, role: 'assistant', text: t(`errors.${key}`), error: true }]);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let sep = buf.indexOf('\n\n');
        while (sep !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let ev = '';
          let dataLine = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLine = line.slice(5).trim();
          }
          if (ev && dataLine) handleEvent(ev, dataLine);
          sep = buf.indexOf('\n\n');
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setTurns((prev) => [...prev, { id: assistantId, role: 'assistant', text: t('errors.network'), error: true }]);
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
      setThinking(false);
      setActiveTool(null);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(input);
    }
  };

  return (
    <section className="o-said-panel" role="dialog" aria-label={t('title')}>
      <header className="o-said-panel__head">
        <div className="o-said-panel__identity">
          <span className="o-said-panel__avatar" aria-hidden="true">
            <MosaidMark className="o-said-panel__mark" />
            <span className="o-said-panel__dot" />
          </span>
          <div className="o-said-panel__title-wrap">
            <h2 className="o-said-panel__title">{t('title')}</h2>
            <p className="o-said-panel__sub">{t('subtitle')}</p>
          </div>
        </div>
        <div className="o-said-panel__head-actions">
          {turns.length > 0 && (
            <button type="button" className="o-said-panel__icon-btn" onClick={clear}>
              {t('clear')}
            </button>
          )}
          <button type="button" className="o-said-panel__icon-btn" aria-label={t('close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
      </header>

      <div ref={bodyRef} className="o-said-panel__body" aria-live="polite">
        {turns.length === 0 ? (
          <>
            <div className="o-said-msg o-said-msg--assistant">
              <p className="o-said-msg__bubble">{t('welcome')}</p>
            </div>
            <div className="o-said-suggestions">
              {(['cash', 'unpaid', 'checks'] as const).map((k) => {
                const q = t(`suggestions.${k}`);
                return (
                  <button key={k} type="button" className="o-said-suggestion" onClick={() => void sendQuestion(q)}>
                    {q}
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          turns.map((m) => (
            <div
              key={m.id}
              className={`o-said-msg o-said-msg--${m.role}${m.error ? ' o-said-msg--error' : ''}`}
            >
              {m.tools && m.tools.length > 0 && (
                <div className="o-said-tools">
                  {m.tools.map((toolName) => (
                    <span key={toolName} className="o-said-tool-pill">
                      {t('toolChecked', { tool: toolName })}
                    </span>
                  ))}
                </div>
              )}
              <p className="o-said-msg__bubble">{m.text}</p>
            </div>
          ))
        )}

        {thinking && (
          <div className="o-said-status" role="status">
            <span>{activeTool ? t('toolRunning', { tool: activeTool }) : t('thinking')}</span>
          </div>
        )}
      </div>

      <div className="o-said-panel__foot">
        <form className="o-said-composer" onSubmit={onSubmit}>
          <textarea
            ref={inputRef}
            className="o-said-composer__input"
            rows={2}
            value={input}
            disabled={streaming}
            placeholder={t('placeholder')}
            aria-label={t('placeholder')}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {streaming ? (
            <button type="button" className="o-said-composer__stop" onClick={stop}>
              {t('stop')}
            </button>
          ) : (
            <button
              type="submit"
              className="o-said-composer__send"
              aria-label={t('send')}
              disabled={input.trim().length === 0}
            >
              <ArrowUpIcon />
            </button>
          )}
        </form>
        <p className="o-said-panel__privacy">{t('privacy')}</p>
      </div>
    </section>
  );
}
