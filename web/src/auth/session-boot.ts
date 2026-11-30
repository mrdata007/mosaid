// Initial /v1/web/session?welcome=1&app=1 prefetch keyed by Transport instance so browser boot
// consumes the response started by public/boot-session.js without affecting test fixtures.
import type { Answer, Transport } from '../api/transport';
import { showStubs } from '../views/replica';

declare global {
  interface Window {
    __mosaidBootFetch?: Promise<Response>;
    __mosaidBootClaimed?: boolean;
  }
}

const pending = new WeakMap<Transport, Promise<Answer>>();

async function toAnswer(res: Response): Promise<Answer> {
  const text = await res.text();
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  return { status: res.status, body, headers: res.headers };
}

function takeBootFetch(): Promise<Response> | null {
  if (typeof window === 'undefined') return null;
  // The async bootstrap script can arrive after the app has started its own welcome request.
  window.__mosaidBootClaimed = true;
  if (import.meta.env.VITE_API_BASE || showStubs()) return null;
  const p = window.__mosaidBootFetch ?? null;
  delete window.__mosaidBootFetch;
  return p;
}

export function primeBootSession(transport: Transport): void {
  if (pending.has(transport)) return;
  const raw = takeBootFetch();
  const promise = (raw ? raw.then(toAnswer) : transport.get('/v1/web/session?welcome=1&app=1')).catch((err) => {
    pending.delete(transport);
    throw err;
  });
  pending.set(transport, promise);
}

export function takeBootSession(transport: Transport): Promise<Answer> | null {
  const p = pending.get(transport);
  if (!p) return null;
  pending.delete(transport);
  return p;
}
