// Capture Slice 2 — WhatsApp Business Cloud API provider interface, Cloud adapter, and Fake adapter.
// Security rules:
//   - Fixed Meta Graph base URL: https://graph.facebook.com/v26.0/
//   - Env var names read by name only (never logged, never serialized, never echoed in errors).
//   - Media download enforces a hard streaming byte cap and HTTPS Meta-host allowlist (SSRF guard).
//   - sendTemplate is the Slice 3 payment-reminder hook (defined here, NOT called in Slice 2).

export const META_GRAPH_BASE_URL = 'https://graph.facebook.com/v26.0/';

export const WHATSAPP_ENV_NAMES = {
  verifyToken: 'WHATSAPP_VERIFY_TOKEN',
  appSecret: 'WHATSAPP_APP_SECRET',
  accessToken: 'WHATSAPP_ACCESS_TOKEN',
  phoneNumberId: 'WHATSAPP_PHONE_NUMBER_ID',
} as const;

export interface WhatsAppEnvConfig {
  verifyToken: string | undefined;
  appSecret: string | undefined;
  accessToken: string | undefined;
  phoneNumberId: string | undefined;
}

/** Reads WhatsApp env vars by name only; empty/whitespace values collapse to undefined. */
export function loadWhatsAppEnvConfig(env: NodeJS.ProcessEnv = process.env): WhatsAppEnvConfig {
  const read = (name: string): string | undefined => {
    const raw = env[name];
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  };
  return {
    verifyToken: read(WHATSAPP_ENV_NAMES.verifyToken),
    appSecret: read(WHATSAPP_ENV_NAMES.appSecret),
    accessToken: read(WHATSAPP_ENV_NAMES.accessToken),
    phoneNumberId: read(WHATSAPP_ENV_NAMES.phoneNumberId),
  };
}

export interface WhatsAppMediaDownload {
  bytes: Buffer;
  /** Untrusted MIME reported by Meta / HTTP Content-Type — ALWAYS re-sniffed via magic bytes. */
  reportedMime: string;
}

export interface SendTemplateComponentParameter {
  type: 'text' | 'currency' | 'date_time';
  text?: string;
  [key: string]: unknown;
}

export interface SendTemplateComponent {
  type: 'header' | 'body' | 'button';
  sub_type?: string;
  index?: string;
  parameters?: SendTemplateComponentParameter[];
}

/** Request payload for Slice 3 approved WhatsApp template messages (not called in Slice 2). */
export interface SendTemplateRequest {
  toE164: string;
  templateName: string;
  languageCode: string;
  components?: SendTemplateComponent[];
}

/**
 * Who receives a message: the phone number, or Meta's ID of the user (BSUID) when he shares no number (with both, the number
 * is used). callbackData: our own id of the message; Meta sends it back with every delivery status.
 */
export interface MessageTarget {
  toE164?: string;
  recipient?: string;
  callbackData?: string;
}

/** Free-form reply payload sent inside Meta's 24-hour customer service window (NOT a paid template). */
export interface SendTextRequest extends MessageTarget {
  body: string;
  /** Opt-in URL preview card in WhatsApp; defaults to false so failure notices never render previews. */
  previewUrl?: boolean;
}

export interface SendInteractiveButton {
  id: string;
  title: string;
}

export interface SendInteractiveListRow {
  id: string;
  title: string;
  description?: string;
}

/** Interactive reply-button or list message payload inside Meta's 24-hour customer service window. */
export type SendInteractiveRequest =
  | (MessageTarget & {
      kind: 'button';
      headerImageUrl?: string;
      body: string;
      footer?: string;
      buttons: SendInteractiveButton[];
    })
  | (MessageTarget & {
      kind: 'list';
      headerText?: string;
      body: string;
      footer?: string;
      buttonText: string;
      sectionTitle: string;
      rows: SendInteractiveListRow[];
    });

export interface WhatsAppProvider {
  downloadMedia(mediaId: string, maxBytes: number, signal: AbortSignal): Promise<WhatsAppMediaDownload>;
  /** Free-form reply inside the 24-hour customer service window (sales qualification bot). */
  sendText(req: SendTextRequest, signal: AbortSignal): Promise<{ providerMessageId: string }>;
  /** Optional interactive button/list reply inside the 24-hour customer service window. */
  sendInteractive?(req: SendInteractiveRequest, signal: AbortSignal): Promise<{ providerMessageId: string }>;
  /** Slice 3 hook for payment reminders — NOT called by Slice 2. */
  sendTemplate(req: SendTemplateRequest, signal: AbortSignal): Promise<{ providerMessageId: string }>;
}

export type WhatsAppProviderErrorCode =
  | 'invalid_media_id'
  | 'invalid_config'
  | 'media_too_large'
  | 'media_not_found'
  | 'unsafe_media_url'
  | 'upstream_error'
  | 'invalid_template_request'
  | 'invalid_text_request'
  | 'invalid_interactive_request'
  | 'aborted';

/** Error carrying a stable code only (never secrets, phone numbers, URLs with tokens, or bodies). */
export class WhatsAppProviderError extends Error {
  /** metaCode: the number Meta gives for a refusal (131047, 131026...), digits only; never its text. */
  constructor(readonly code: WhatsAppProviderErrorCode, readonly status?: number, readonly metaCode?: string) {
    super(code);
    this.name = 'WhatsAppProviderError';
  }
}

const MEDIA_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PHONE_NUMBER_ID_RE = /^[0-9]{1,32}$/;
const E164_RE = /^\+[1-9][0-9]{7,14}$/;
const RECIPIENT_RE = /^[A-Z]{2}\.[A-Za-z0-9._-]{1,140}$/;
const CALLBACK_DATA_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ANSWER_BYTES = 64 * 1024;
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,128}$/;
const LANG_CODE_RE = /^[a-z]{2}(?:_[A-Z]{2})?$/;

/** The addressing part of a request body, or null when nobody valid is named. */
function targetFields(t: MessageTarget): Record<string, string> | null {
  if (t.callbackData !== undefined && !CALLBACK_DATA_RE.test(t.callbackData)) return null;
  const callback: Record<string, string> = t.callbackData !== undefined ? { biz_opaque_callback_data: t.callbackData } : {};
  if (t.toE164 !== undefined) return E164_RE.test(t.toE164) ? { to: t.toE164, ...callback } : null;
  return t.recipient !== undefined && RECIPIENT_RE.test(t.recipient) ? { recipient: t.recipient, ...callback } : null;
}

/** Validates a SendInteractiveRequest against Meta Cloud API v26.0 limits and builds the request body. */
function buildInteractivePayload(req: SendInteractiveRequest): Record<string, unknown> {
  const target = targetFields(req);
  if (target === null) {
    throw new WhatsAppProviderError('invalid_interactive_request');
  }
  const text = req.body.trim();
  if (text.length === 0 || text.length > 1024) {
    throw new WhatsAppProviderError('invalid_interactive_request');
  }
  const footer = req.footer !== undefined ? req.footer.trim() : undefined;
  if (footer !== undefined && footer.length > 60) {
    throw new WhatsAppProviderError('invalid_interactive_request');
  }

  if (req.kind === 'button') {
    const headerImageUrl = req.headerImageUrl !== undefined ? req.headerImageUrl.trim() : undefined;
    if (headerImageUrl !== undefined && headerImageUrl.length > 0) {
      let parsed: URL;
      try {
        parsed = new URL(headerImageUrl);
      } catch {
        throw new WhatsAppProviderError('invalid_interactive_request');
      }
      if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
        throw new WhatsAppProviderError('invalid_interactive_request');
      }
    }
    if (!Array.isArray(req.buttons) || req.buttons.length < 1 || req.buttons.length > 3) {
      throw new WhatsAppProviderError('invalid_interactive_request');
    }
    const seenIds = new Set<string>();
    const buttons = req.buttons.map((b) => {
      const id = b.id.trim();
      const title = b.title.trim();
      if (id.length === 0 || id.length > 256 || title.length === 0 || title.length > 20 || seenIds.has(id)) {
        throw new WhatsAppProviderError('invalid_interactive_request');
      }
      seenIds.add(id);
      return { type: 'reply', reply: { id, title } };
    });
    return {
      messaging_product: 'whatsapp',
      ...target,
      type: 'interactive',
      interactive: {
        type: 'button',
        ...(headerImageUrl ? { header: { type: 'image', image: { link: headerImageUrl } } } : {}),
        body: { text },
        ...(footer ? { footer: { text: footer } } : {}),
        action: { buttons },
      },
    };
  }

  const headerText = req.headerText !== undefined ? req.headerText.trim() : undefined;
  if (headerText !== undefined && headerText.length > 60) {
    throw new WhatsAppProviderError('invalid_interactive_request');
  }
  const buttonText = req.buttonText.trim();
  const sectionTitle = req.sectionTitle.trim();
  if (buttonText.length === 0 || buttonText.length > 20 || sectionTitle.length === 0 || sectionTitle.length > 24) {
    throw new WhatsAppProviderError('invalid_interactive_request');
  }
  if (!Array.isArray(req.rows) || req.rows.length < 1 || req.rows.length > 10) {
    throw new WhatsAppProviderError('invalid_interactive_request');
  }
  const seenRowIds = new Set<string>();
  const rows = req.rows.map((r) => {
    const id = r.id.trim();
    const title = r.title.trim();
    const description = r.description !== undefined ? r.description.trim() : undefined;
    if (
      id.length === 0 ||
      id.length > 200 ||
      title.length === 0 ||
      title.length > 24 ||
      (description !== undefined && description.length > 72) ||
      seenRowIds.has(id)
    ) {
      throw new WhatsAppProviderError('invalid_interactive_request');
    }
    seenRowIds.add(id);
    return { id, title, ...(description ? { description } : {}) };
  });
  return {
    messaging_product: 'whatsapp',
    ...target,
    type: 'interactive',
    interactive: {
      type: 'list',
      ...(headerText ? { header: { type: 'text', text: headerText } } : {}),
      body: { text },
      ...(footer ? { footer: { text: footer } } : {}),
      action: {
        button: buttonText,
        sections: [{ title: sectionTitle, rows }],
      },
    },
  };
}

/** Meta hosts allowed for temporary media download URLs returned by Graph API. */
function isAllowedMetaMediaUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.port !== '' && parsed.port !== '443') return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'lookaside.fbsbx.com' ||
    host.endsWith('.fbsbx.com') ||
    host === 'graph.facebook.com' ||
    host.endsWith('.whatsapp.net') ||
    host.endsWith('.fbcdn.net')
  );
}

/** Reads a Fetch Response body stream enforcing a hard byte cap before buffering. */
async function readResponseWithCap(res: Response, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const declaredRaw = res.headers.get('content-length');
  if (declaredRaw !== null) {
    const declared = Number(declaredRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new WhatsAppProviderError('media_too_large');
    }
  }
  if (!res.body) {
    return Buffer.alloc(0);
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new WhatsAppProviderError('aborted');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new WhatsAppProviderError('media_too_large');
      }
      chunks.push(Buffer.from(value));
    }
  } catch (err) {
    if (err instanceof WhatsAppProviderError) throw err;
    if (signal.aborted) throw new WhatsAppProviderError('aborted');
    throw new WhatsAppProviderError('upstream_error');
  }
  return Buffer.concat(chunks, total);
}

export interface CloudWhatsAppProviderOptions {
  accessToken: string;
  phoneNumberId: string;
  /** Optional injectable fetch for unit tests only; defaults to global fetch. */
  fetchFn?: typeof fetch;
}

/** Production Meta WhatsApp Business Cloud API v26.0 adapter. */
export class CloudWhatsAppProvider implements WhatsAppProvider {
  private readonly accessToken: string;
  private readonly phoneNumberId: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: CloudWhatsAppProviderOptions) {
    const token = opts.accessToken.trim();
    const phoneId = opts.phoneNumberId.trim();
    if (!token || !PHONE_NUMBER_ID_RE.test(phoneId)) {
      throw new WhatsAppProviderError('invalid_config');
    }
    this.accessToken = token;
    this.phoneNumberId = phoneId;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  /** Creates a CloudWhatsAppProvider from env vars read by name only, or null if incomplete. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env, fetchFn?: typeof fetch): CloudWhatsAppProvider | null {
    const cfg = loadWhatsAppEnvConfig(env);
    if (!cfg.accessToken || !cfg.phoneNumberId) return null;
    return new CloudWhatsAppProvider({
      accessToken: cfg.accessToken,
      phoneNumberId: cfg.phoneNumberId,
      fetchFn,
    });
  }

  async downloadMedia(mediaId: string, maxBytes: number, signal: AbortSignal): Promise<WhatsAppMediaDownload> {
    if (!MEDIA_ID_RE.test(mediaId)) {
      throw new WhatsAppProviderError('invalid_media_id');
    }
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new WhatsAppProviderError('invalid_config');
    }

    const metaUrl = new URL(mediaId, META_GRAPH_BASE_URL);
    let metaRes: Response;
    try {
      metaRes = await this.fetchFn(metaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
        redirect: 'error',
        signal,
      });
    } catch {
      throw new WhatsAppProviderError(signal.aborted ? 'aborted' : 'upstream_error');
    }

    if (metaRes.status === 404) throw new WhatsAppProviderError('media_not_found', 404);
    if (!metaRes.ok) throw new WhatsAppProviderError('upstream_error', metaRes.status);

    let metaJson: { url?: unknown; mime_type?: unknown; file_size?: unknown };
    try {
      metaJson = (await metaRes.json()) as { url?: unknown; mime_type?: unknown; file_size?: unknown };
    } catch {
      throw new WhatsAppProviderError('upstream_error');
    }

    if (typeof metaJson.file_size === 'number' && metaJson.file_size > maxBytes) {
      throw new WhatsAppProviderError('media_too_large');
    }
    if (typeof metaJson.url !== 'string' || !isAllowedMetaMediaUrl(metaJson.url)) {
      throw new WhatsAppProviderError('unsafe_media_url');
    }

    let binRes: Response;
    try {
      binRes = await this.fetchFn(metaJson.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
        redirect: 'error',
        signal,
      });
    } catch {
      throw new WhatsAppProviderError(signal.aborted ? 'aborted' : 'upstream_error');
    }

    if (binRes.status === 404) throw new WhatsAppProviderError('media_not_found', 404);
    if (!binRes.ok) throw new WhatsAppProviderError('upstream_error', binRes.status);

    const bytes = await readResponseWithCap(binRes, maxBytes, signal);
    const headerMime = binRes.headers.get('content-type')?.split(';')[0]?.trim();
    const reportedMime =
      typeof metaJson.mime_type === 'string' && metaJson.mime_type.trim().length > 0
        ? metaJson.mime_type.trim()
        : headerMime ?? 'application/octet-stream';

    return { bytes, reportedMime };
  }

  /** POST /<number>/messages. A refusal carries its HTTP status and Meta's numeric code, never its text. */
  private async postMessage(payload: Record<string, unknown>, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    let res: Response;
    try {
      res = await this.fetchFn(new URL(`${this.phoneNumberId}/messages`, META_GRAPH_BASE_URL), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal,
      });
    } catch {
      throw new WhatsAppProviderError(signal.aborted ? 'aborted' : 'upstream_error');
    }

    interface Answer {
      messages?: Array<{ id?: unknown }>;
      error?: { code?: unknown };
    }
    const data = await readResponseWithCap(res, MAX_ANSWER_BYTES, signal)
      .then((b) => JSON.parse(b.toString('utf8')) as Answer | null)
      .catch(() => null);
    if (!res.ok) {
      const code = String(data?.error?.code ?? '');
      throw new WhatsAppProviderError('upstream_error', res.status, /^[0-9]{1,10}$/.test(code) ? code : undefined);
    }
    const id = data?.messages?.[0]?.id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new WhatsAppProviderError('upstream_error');
    }
    return { providerMessageId: id };
  }

  /** Sends a free-form text reply inside Meta's 24-hour customer service window (NOT a paid template). */
  async sendText(req: SendTextRequest, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    const text = req.body.trim();
    const target = targetFields(req);
    if (target === null || text.length === 0 || text.length > 4096) {
      throw new WhatsAppProviderError('invalid_text_request');
    }

    return this.postMessage({
      messaging_product: 'whatsapp',
      ...target,
      type: 'text',
      text: {
        preview_url: Boolean(req.previewUrl),
        body: text,
      },
    }, signal);
  }

  /** Sends an interactive button or list reply inside Meta's 24-hour customer service window. */
  async sendInteractive(req: SendInteractiveRequest, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    const payload = buildInteractivePayload(req);
    return this.postMessage(payload, signal);
  }

  /** Slice 3 hook: sends an approved WhatsApp template message (NOT called by Slice 2). */
  async sendTemplate(req: SendTemplateRequest, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    if (!E164_RE.test(req.toE164) || !TEMPLATE_NAME_RE.test(req.templateName) || !LANG_CODE_RE.test(req.languageCode)) {
      throw new WhatsAppProviderError('invalid_template_request');
    }

    return this.postMessage({
      messaging_product: 'whatsapp',
      to: req.toE164,
      type: 'template',
      template: {
        name: req.templateName,
        language: { code: req.languageCode },
        ...(req.components ? { components: req.components } : {}),
      },
    }, signal);
  }
}

export interface FakeMediaFixture {
  bytes: Buffer;
  reportedMime: string;
  /** Optional chunk size to simulate streaming byte-cap enforcement. */
  chunkSize?: number;
}

/** In-memory WhatsApp provider fake for unit and integration tests (zero network calls). */
export class FakeWhatsAppProvider implements WhatsAppProvider {
  private readonly media = new Map<string, FakeMediaFixture>();
  private readonly downloadFailures = new Map<string, WhatsAppProviderErrorCode>();
  readonly downloadCalls: Array<{ mediaId: string; maxBytes: number }> = [];
  readonly sentTexts: SendTextRequest[] = [];
  readonly sentInteractives: SendInteractiveRequest[] = [];
  readonly sentTemplates: SendTemplateRequest[] = [];
  /** Our own id given with each text / interactive message, in the order they left. */
  readonly callbackData: Array<string | undefined> = [];
  private seq = 0;

  seedMedia(mediaId: string, fixture: FakeMediaFixture): void {
    this.media.set(mediaId, {
      bytes: Buffer.from(fixture.bytes),
      reportedMime: fixture.reportedMime,
      chunkSize: fixture.chunkSize,
    });
  }

  failDownload(mediaId: string, code: WhatsAppProviderErrorCode): void {
    this.downloadFailures.set(mediaId, code);
  }

  async downloadMedia(mediaId: string, maxBytes: number, signal: AbortSignal): Promise<WhatsAppMediaDownload> {
    if (!MEDIA_ID_RE.test(mediaId)) {
      throw new WhatsAppProviderError('invalid_media_id');
    }
    this.downloadCalls.push({ mediaId, maxBytes });
    if (signal.aborted) {
      throw new WhatsAppProviderError('aborted');
    }
    const forced = this.downloadFailures.get(mediaId);
    if (forced) {
      throw new WhatsAppProviderError(forced);
    }
    const entry = this.media.get(mediaId);
    if (!entry) {
      throw new WhatsAppProviderError('media_not_found', 404);
    }
    const chunkSize = entry.chunkSize && entry.chunkSize > 0 ? entry.chunkSize : entry.bytes.length || 1;
    const parts: Buffer[] = [];
    let total = 0;
    for (let off = 0; off < entry.bytes.length; off += chunkSize) {
      if (signal.aborted) throw new WhatsAppProviderError('aborted');
      const slice = entry.bytes.subarray(off, Math.min(off + chunkSize, entry.bytes.length));
      total += slice.byteLength;
      if (total > maxBytes) {
        throw new WhatsAppProviderError('media_too_large');
      }
      parts.push(Buffer.from(slice));
    }
    return {
      bytes: Buffer.concat(parts, total),
      reportedMime: entry.reportedMime,
    };
  }

  async sendText(req: SendTextRequest, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    if (signal.aborted) {
      throw new WhatsAppProviderError('aborted');
    }
    const text = req.body.trim();
    const target = targetFields(req);
    if (target === null || text.length === 0 || text.length > 4096) {
      throw new WhatsAppProviderError('invalid_text_request');
    }
    this.callbackData.push(req.callbackData);
    this.sentTexts.push({
      ...(req.toE164 !== undefined ? { toE164: req.toE164 } : { recipient: req.recipient }),
      body: text,
      ...(req.previewUrl !== undefined ? { previewUrl: req.previewUrl } : {}),
    });
    this.seq += 1;
    return { providerMessageId: `wamid.fake.text.${this.seq}` };
  }

  async sendInteractive(req: SendInteractiveRequest, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    if (signal.aborted) {
      throw new WhatsAppProviderError('aborted');
    }
    buildInteractivePayload(req);
    this.callbackData.push(req.callbackData);
    this.sentInteractives.push(req);
    this.seq += 1;
    return { providerMessageId: `wamid.fake.interactive.${this.seq}` };
  }

  async sendTemplate(req: SendTemplateRequest, signal: AbortSignal): Promise<{ providerMessageId: string }> {
    if (signal.aborted) {
      throw new WhatsAppProviderError('aborted');
    }
    if (!E164_RE.test(req.toE164) || !TEMPLATE_NAME_RE.test(req.templateName) || !LANG_CODE_RE.test(req.languageCode)) {
      throw new WhatsAppProviderError('invalid_template_request');
    }
    this.sentTemplates.push(req);
    this.seq += 1;
    return { providerMessageId: `wamid.fake.${this.seq}` };
  }
}
