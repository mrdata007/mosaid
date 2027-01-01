import { registerUbl } from './einvoice/routes.js';
// The HTTP server. buildServer() never listens: main.ts does, tests use server.inject().
// Every error leaves as a small JSON { code } — never a stack, SQL text or database message.
import { createHmac, createPublicKey, type KeyObject } from 'node:crypto';
import { issueRegisterHealth } from './issue-register-health.js';
import { notesPost, teamChatSend } from '@erp/contract';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { registerAgentRoutes } from './agent/routes.js';
import type { ModelRouter } from './ai/router/index.js';
import { aiChannel } from './ai/channel.js';
import type { Writable } from 'node:stream';
import { makePinHasher, type PinHasher } from './auth/pin.js';
import { registerAccountRoutes } from './auth/account-routes.js';
import { makePasswordHasher, type PasswordHasher } from './auth/password.js';
import { registerActivationRoutes } from './auth/activation-routes.js';
import { registerPasswordRoutes } from './auth/password-routes.js';
import { registerAuthRoutes } from './auth/routes.js';
import { dbSessions, sha256hex } from './auth/session.js';
import { makeSessionProof, matchesSessionProof, SESSION_PROOF_HEADER } from './auth/session-proof.js';
import { webGuardPlugin } from './auth/web-guard.js';
import { registerWebRoutes } from './auth/web-routes.js';
import { registerSharedFaceRoutes } from './auth/shared.js';
import { opRefusedByServer, registerRecoveryRoutes, requestMailLang, type RecoverySender } from './auth/recovery.js';
import { ownerTransferMailEvent, ownerTransferMailId, sendOwnerTransferMail } from './auth/owner-transfer-mail.js';
import type { Config } from './config.js';
import type { DbPool } from './db.js';
import { registerProcurement } from './procurement-intelligence/routes.js';
import { registerFileRoutes } from './files/routes.js';
import { registerBankPreview } from './bank/preview.js';
import { registerImportRoutes } from './imports/routes.js';
import { IMPORT_TARGETS } from './imports/targets/index.js';
import type { AnyImportTarget } from './imports/targets/types.js';
import { fileURLToPath } from 'node:url';
import { registerAiRoutes } from './ai/routes.js';
import { registerCalcAiRoutes } from './ai/calc-routes.js';
import type { ModelClient } from './ai/client.js';
import { registerPdfRoutes } from './pdf/routes.js';
import { fileCalcAnnexes, registerCalcPdfRoutes, type CalcPdfDeps } from './pdf/calc-routes.js';
import { registerBankLetterRoutes } from './pdf/bank-letter-routes.js';
import { registerInstrumentPrintRoutes } from './pdf/instrument-routes.js';
import { registerOccasionalRoutes } from './payroll/occasional-routes.js';
import { registerCnssRoutes } from './payroll/cnss-routes.js';
import { registerDtsRoutes } from './payroll/dts-routes.js';
import { registerTermsRoutes } from './terms/routes.js';
import { registerExportRoutes } from './export/routes.js';
import { registerPayrollRoutes } from './payroll/routes.js';
import { diskStore, type FileStore } from './files/store.js';
import { ApiError, mapDbError } from './errors.js';
import { inTransaction, runOp, verifyOpAccess, type SessionResolver } from './executor.js';
import { bearerToken, cookieValue, sessionToken, webCookies } from './http.js';
import type { RegistryEntry } from './op-registry.js';
import { REGISTRY } from './registry/index.js';
import { speechFromConfig, type SpeechProvider } from './voice/provider.js';
import { registerVoiceRoutes, withVoiceAvailable } from './voice/routes.js';
import { diskVoiceClips, type VoiceClipStore } from './voice/store.js';
import { registerMcpRoute } from './mcp/route.js';
import type { ToolDeps } from './mcp/tools.js';
import { httpCimdFetcher, type CimdFetcher } from './oauth/clients.js';
import { registerConsentRoutes } from './oauth/consent.js';
import { registerOAuthRoutes } from './oauth/routes.js';
import { registerDemoRequestRoute } from './public/demo-request.js';
import { registerSitePostsRoutes } from './public/site-posts.js';
import { registerOpsStatusRoutes } from './public/ops-status.js';
import { registerSelfSignupRoutes } from './public/self-signup.js';
import { registerGuideLeadRoutes } from './public/guide-leads.js';
import { makeGuideTokens } from './public/guide-token.js';
import { guideBrevoConfig, sendGuideDoi, type GuideBrevoResult, type GuideLead, type GuideOffer } from './mail/brevo-guide.js';
import { makeLeadAlert, type LeadAlert } from './lead-alert.js';
import { makeDemoReceivedSender, type DemoReceivedSender } from './mail/demo-received.js';
import { httpTemplateMailer } from './mail/template-send.js';
import { registerPublicInboxUploadRoutes } from './public/inbox-upload.js';
import { registerMailUnsubscribeRoute } from './public/mail-unsubscribe.js';
import { createClamAvScanner, disabledMalwareScanner, type MalwareScanner } from './inbox/clamav.js';
import type { LocalOcrHook } from './inbox/hr-gatekeeper.js';
import { runMemberInboxHrGate } from './inbox/member-gate.js';
import { withInboxPublic } from './registry/inbox.js';
import { withWhatsAppStatus } from './registry/whatsapp.js';
import { fakeLiveClient, type LiveClient } from './voice-chat/live.js';
import { registerVoiceChatRoutes, registerVoiceChatSocketPlugin, voiceChatCaps, VoiceChatHub, withVoiceChatStatus } from './voice-chat/routes.js';
import { fakeTextChatClient, type TextChatModelClient } from './text-chat/client.js';
import { registerTextChatRoutes, withTextChatStatus } from './text-chat/routes.js';
import type { VoiceLimits } from './voice-chat/tools.js';
import { withFinanceAgent } from './registry/finance.js';
import { withInstallApp } from './registry/install-app.js';
import { withTeamChatAlerts } from './registry/team-chat.js';
import { withAssistantAlerts } from './registry/assistant-alerts.js';
import { withContactSources } from './registry/contact-sources.js';
import { registerContactRoutes } from './contacts/routes.js';
import { googleFromConfig } from './contacts/from-config.js';
import type { GoogleClient } from './contacts/google.js';
import { alertKeys, makeChatAlerts, type PushFetch } from './team-chat/alerts.js';
import { httpMailer } from './mail/mailer.js';
import { renderPortalInvite, type MailLang } from './mail/templates.js';
import type { Mailer } from './mail/types.js';
import { registerPortalRoutes } from './portal/routes.js';
import { registerCollectionRoutes } from './collection/routes.js';
import { registerMoneyEmail } from './collection/money-email.js';
import { registerSalesSendRoutes } from './sales-send/routes.js';
import { registerPurchaseSendRoutes } from './purchase-send/routes.js';
import { CloudWhatsAppProvider, type WhatsAppProvider } from './whatsapp/provider.js';
import { registerWhatsAppWebhookRoutes } from './whatsapp/webhook.js';

export interface ServerDeps {
  db: DbPool;
  /** 1629: how an alert leaves for a phone, and the wait before it. Default: fetch, a few seconds. Tests pass a recorder. */
  pushFetch?: PushFetch;
  pushDelayMs?: number;
  /** Phone alert for a new lead. Default: ntfy at config.alertNtfyUrl (none when unset). Tests pass a fake. */
  leadAlert?: LeadAlert;
  /** 1455: the « demande reçue » e-mail to a prospect. Default: Brevo (template demo-received) when the e-mail provider is set. Tests pass a recorder. */
  demoReceivedMail?: DemoReceivedSender;
  /** 1610: the Brevo double opt-in call of the guide 2027 leads. Default: Brevo when configured, else null. Tests pass a fake. */
  guideBrevo?: ((lead: GuideLead) => Promise<GuideBrevoResult>) | null;
  /** 1610 tests: receives each background Brevo job of the guide form so it can be awaited. */
  guideTrack?: (job: Promise<void>) => void;
  config: Config;
  /** How a bearer token becomes a session. Default: the database (auth.session_context). */
  sessions?: SessionResolver;
  /** The public operations. Default: REGISTRY. Tests pass a copy with probe ops. */
  registry?: ReadonlyMap<string, RegistryEntry>;
  /** PIN hashing. Default: scrypt with the configured pepper. */
  pins?: PinHasher;
  /** 0193: password hashing. Default: argon2id with the configured pepper (main.ts self-tests it first). */
  passwords?: PasswordHasher;
  /** Clock for step-up checks. Default: the system clock. */
  now?: () => Date;
  /** Where log lines go (tests capture them). Default: stdout. */
  logStream?: Writable;
  /** Where file bytes live. Default: a disk store at config.filesDir. */
  files?: FileStore;
  /**
   * Speech engine for names (voice slice 6). Default: from config.elevenLabsApiKey (none without a
   * key; the fake under NODE_ENV=test). null: voice off. Tests pass the fake.
   */
  speech?: SpeechProvider | null;
  /** Where name clips live. Default: <config.filesDir>/voice/. */
  voiceClips?: VoiceClipStore;
  /** AI connectors: how a CIMD document is fetched. Default: https with the limits of oauth/clients.ts. Tests: a fake. */
  cimdFetch?: CimdFetcher;
  /** AI connectors: the AI log writer (tests make it fail). Default: the database. */
  mcpAudit?: ToolDeps['audit'];
  /** 0156: sends the owner's recovery code. Absent = owner recovery answers 503 recovery_unavailable. */
  recoverySender?: RecoverySender | null;
  /** Marchés AI (0141): the model client. Default null = AI off on this server (503 ai_unavailable). Tests: a fake. */
  aiClient?: ModelClient | null;
  /** Marchés AI: folder of the sector packs. Default: the repository's knowledge/. */
  knowledgeRoot?: string;
  /** Excel / CSV imports (0195): the targets. Default: IMPORT_TARGETS. Tests add a test-only target. */
  importTargets?: ReadonlyMap<string, AnyImportTarget>;
  /**
   * Parler à Said (0225): the Gemini Live client. main.ts builds the real (paid) one only when
   * VOICE_CHAT=gemini. Default: the fake when VOICE_CHAT=fake, none otherwise. Tests pass a fake.
   */
  liveClient?: LiveClient | null;
  /** Tests only: shorter voice-chat waits (ticket, first frame) and a movable clock for the bridges. */
  voiceChatTimings?: { ticketMs?: number; firstFrameMs?: number; clock?: () => number };
  /**
   * Mosaid IA text chat (0850): the Gemini text client. main.ts builds the real (paid) one only when
   * TEXT_CHAT=gemini. Default: the fake when TEXT_CHAT=fake, none otherwise. Tests pass a fake.
   */
  textChatClient?: TextChatModelClient | null;
  /** Scripted gateway for local agent integration tests only. */
  agentTestRouter?: ModelRouter;
  /** Tests only: override turn & tool limits for text chat. */
  textChatLimits?: { turnLimits?: { perMinute: number; companyPerDay: number }; toolLimits?: VoiceLimits };
  /** W5-5c: optional ClamAV scanner override (defaults to config.clamav or disabled). */
  malwareScanner?: MalwareScanner;
  /** W5-5b: optional local-only OCR hook for images (e.g. local Tesseract; never external AI). */
  localOcr?: LocalOcrHook | null;
  /** W5-7 Customer portal: dedicated DB pool (connected as erp_portal / app_portal). Defaults to deps.db in tests. */
  portalDb?: DbPool;
  /** W5-7 Customer portal: email sender for codes & invites. Defaults to httpMailer(config.recovery?.email ?? null). */
  portalMailer?: Mailer;
  /** W5-7 Customer portal: minimum response floor (ms) for /v1/portal/auth/request-code. Tests may set 0. */
  portalMinAuthMs?: number;
  /** W5-3: mailer for manual collection e-mails (default: httpMailer(config.recovery?.email ?? null)). */
  mailer?: Mailer;
  /** Local fixture transport for the owner-only Finance reminder. */
  moneyEmailFetch?: import('./auth/recovery-http.js').Fetcher;
  /** 1480: RSA public key for sealing self-signup activation tokens into 1380 auth.activation_outbox (default: derived from config.activationSender.key). */
  activationSealKey?: KeyObject | null;
  /** 1635: the Google contacts client. Default: from config.googleContacts (none when off). Tests pass a fake. */
  googleContacts?: GoogleClient | null;
  /** Capture Slice 2 (1581/1584): optional WhatsApp provider override (tests pass FakeWhatsAppProvider). */
  whatsappProvider?: WhatsAppProvider | null;
}

// The scoped hook enters the channel before Fastify runs any model handler or its async callbacks.
const modelRequest = aiChannel((_req: FastifyRequest, _reply: FastifyReply, next: () => void) => next());

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { config } = deps;
  const speech = deps.speech === undefined ? speechFromConfig(config.elevenLabsApiKey ?? null) : deps.speech;
  // voice.status tells the web whether new names can be spoken (spec §6.5: no key -> speaker hidden).
  const voiceChat = config.voiceChat ?? 'off';
  const voiceCaps = voiceChatCaps(config);
  const textChat = config.textChat ?? 'off';
  const inboxReaderAvailable = (config.inboxReader ?? 'off') !== 'off';
  const inboxPublicAvailable = (config.inboxPublic ?? 'off') === 'on' && Boolean(config.inboxLinkSecret);
  const whatsappDisplayNumber = config.whatsappDisplayNumber?.trim() || null;
  const whatsappStatusEnabled = (config.whatsappWebhook ?? 'off') === 'on' && Boolean(whatsappDisplayNumber);
  // voice_chat.status & text_chat.status tell the web whether this server has them on and their flags.
  const textModel = textChat === 'off' ? null : deps.textChatClient?.modelFor?.([]);
  const pushKeys = alertKeys(config.filesMasterKey ?? null);
  const google = deps.googleContacts === undefined ? googleFromConfig(config) : deps.googleContacts;
  const googleReady = google !== null && Boolean(config.filesMasterKey) && config.webOrigins.length > 0;
  const registry = withContactSources(withAssistantAlerts(withTeamChatAlerts(withWhatsAppStatus(
    withInboxPublic(
      withInstallApp(
        withFinanceAgent(
          withTextChatStatus(
            withVoiceChatStatus(withVoiceAvailable(deps.registry ?? REGISTRY, speech !== null), {
              available: voiceChat !== 'off',
              dayMinutes: voiceCaps.dayMinutes,
              monthMinutes: voiceCaps.monthMinutes,
            }),
            {
              available: textModel !== null,
              model: textModel,
              inboxReaderAvailable,
            },
          ),
          config.financeAgent ?? 'off',
        ),
        (config.pwaMode ?? 'off') === 'on',
      ),
      { available: inboxPublicAvailable, ...(config.inboxLinkSecret !== undefined ? { secret: config.inboxLinkSecret } : {}) },
    ),
    { enabled: whatsappStatusEnabled, displayNumber: whatsappDisplayNumber },
  ), pushKeys?.publicKey ?? null), pushKeys?.publicKey ?? null, config.financeAgent ?? 'off'), googleReady);
  const sessions = deps.sessions ?? dbSessions;
  const now = deps.now ?? (() => new Date());
  const chatAlerts = makeChatAlerts({ pool: deps.db, sessions, now, keys: pushKeys, contact: 'https://mosaid.ma', fetch: deps.pushFetch, delayMs: deps.pushDelayMs });
  const pins = deps.pins ?? makePinHasher(config.pinPepper);
  const passwords = deps.passwords ?? makePasswordHasher(config.pinPepper);
  const files = deps.files ?? diskStore(config.filesDir);
  const cookies = webCookies(config.cookieSecure);
  const portalMailer = deps.portalMailer ?? httpMailer(config.recovery?.email ?? null);
  const portalPublicUrl = config.portalPublicUrl ?? 'https://portail.mosaid.ma';
  const portalPepper =
    config.portalPepper ?? createHmac('sha256', config.pinPepper).update('mosaid/portal-pepper/v1').digest('hex');
  const calcPdfDeps: CalcPdfDeps = { pool: deps.db, sessions, now, cookies, ipMax: config.filesIpMax, files, masterKey: config.filesMasterKey ?? null };
  const pdfIdKey = createHmac('sha256', config.pinPepper).update('mosaid-pdf-file-id').digest();

  const app = Fastify({
    logger: {
      level: config.logLevel,
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      // Bodies are never logged by Fastify; headers that carry a session or shared key are masked anyway.
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-mosaid-key"]', 'req.headers["x-hub-signature-256"]'],
      // A request line's URL never carries a user's file name (imports: ?name=…) or secret query param: masked.
      serializers: {
        req: (req: { method?: string; url?: string; hostname?: string; ip?: string; socket?: { remotePort?: number } }) => ({
          method: req.method,
          url: typeof req.url === 'string'
            ? req.url
                .replace(/([?&]name=)[^&]*/g, '$1[masqué]')
                .replace(/([?&]token=)[^&]*/g, '$1[masqué]')
                .replace(/([?&]key=)[^&]*/gi, '$1[masqué]')
                .replace(/([?&]hub\.verify_token=)[^&]*/gi, '$1[masqué]')
                .replace(/(\/v1\/public\/inbox-upload\/)[^/?#]*/g, '$1[masqué]')
            : req.url,
          hostname: req.hostname,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort,
        }),
      },
    },
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
  });

  // Login answers are never stored by a browser or a proxy.
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/v1/auth/') || req.url.startsWith('/v1/web/') || req.url.startsWith('/v1/connectors/') || req.url.startsWith('/oauth/') || req.url === '/mcp') {
      reply.header('cache-control', 'no-store');
    }
  });

  // Parler à Said (0225): only when VOICE_CHAT is not off. The socket plugin goes first: before every
  // route (an upgrade to any other route is closed at once) and before the cookie / guard hooks (its
  // onRequest marks an upgrade, so an upgrade the guard or a rate limit refuses has its socket
  // destroyed instead of left open). The routes come after the rate-limit plugin.
  let voiceHub: VoiceChatHub | null = null;
  if (voiceChat !== 'off') {
    const live = deps.liveClient ?? (voiceChat === 'fake' ? fakeLiveClient() : null);
    // Fail closed: 'gemini' with no client given (main.ts builds it) would never talk.
    if (!live) throw new Error('voice_chat_no_live_client');
    voiceHub = new VoiceChatHub({
      pool: deps.db,
      registry,
      sessions,
      now,
      cookies,
      webOrigins: config.webOrigins,
      caps: voiceCaps,
      live,
      ipMax: config.filesIpMax,
      ...(deps.voiceChatTimings ?? {}),
    });
    registerVoiceChatSocketPlugin(app, voiceHub);
  }

  // Cookies (browser login, Plan 4b W-D3), then the CSRF guard: both load in this order and apply to
  // every route (the guard needs req.cookies). [Docs: github.com/fastify/fastify-cookie README,
  // v11.1.5 declares fastify 5.x]
  if (!config.cookieSecure) {
    // Dev only (config.ts refuses it elsewhere): plain cookie names without Secure.
    app.log.warn({ webOrigins: config.webOrigins }, 'cookie_secure_off: dev mode, plain http cookies on loopback only');
  }
  void app.register(cookie);
  void app.register(webGuardPlugin, { origins: config.webOrigins, cookies });

  // Parler à Said (security review 2026-11-21): a logout, or the company switch turned off, ends the live
  // conversations at once (the bridge also re-checks every 10 s). The request still carries the old
  // cookie / Bearer token here, so its hash names the conversations to end.
  if (voiceHub) {
    const hub = voiceHub;
    app.addHook('onResponse', async (req, reply) => {
      if (reply.statusCode >= 400 || hub.live === 0) return;
      const url = req.routeOptions.url;
      const isLogout = url === '/v1/web/logout' || url === '/v1/auth/logout';
      const isDisable = url === '/v1/op/:name' && (req.params as { name?: string }).name === 'company.disable_voice_chat';
      if (!isLogout && !isDisable) return;
      const token = cookieValue(req, cookies.session) ?? bearerToken(req.headers.authorization);
      if (!token) return;
      if (isLogout) hub.endBySessionHash(sha256hex(token));
      else await hub.endCompanyOf(token);
    });
  }

  app.setNotFoundHandler(async (_req, reply) => reply.code(404).send({ code: 'not_found' }));

  app.setErrorHandler(async (err: unknown, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).send(err.detail ? { code: err.code, detail: err.detail } : { code: err.code });
    }
    const e = err as { statusCode?: number; code?: string };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    if (status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    const mapped = mapDbError(err, req.headers['accept-language']);
    if (mapped) return reply.code(mapped.status).send(mapped.detail ? { code: mapped.code, detail: mapped.detail } : { code: mapped.code });
    // Log only the kind of error and the request id; the message may carry SQL or user input.
    req.log.error({ errCode: typeof e.code === 'string' ? e.code : 'unknown' }, 'internal_error');
    return reply.code(500).send({ code: 'internal', requestId: req.id });
  });

  // Rate limits apply only to routes that ask for them (per IP: login, operations, files, health).
  // [Docs: @fastify/rate-limit README]
  void app.register(rateLimit, { global: false });
  const perIp = (max: number) => ({ rateLimit: { max, timeWindow: 60_000 } });

  // In a scope registered after the plugin, so its route hook is attached to these routes.
  void app.register(async (scope) => {
    scope.get('/healthz', { config: perIp(config.healthIpMax) }, async () => {
      const rows = await inTransaction(deps.db, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ migration: string | null }>('SELECT auth.last_migration() AS migration');
      });
      const health = { ok: true, migrations: rows[0]?.migration ?? null };
      if (!config.issueRegisterHealthDir) return health;
      return { ...health, issueRegister: { status: await issueRegisterHealth(config.issueRegisterHealthDir, now()) } };
    });

    scope.post<{ Params: { name: string } }>('/v1/op/:name', { config: perIp(config.opIpMax) }, async (req, reply) => {
      // The name is only a key into a Map: never SQL, never a property lookup on a plain object.
      const entry = registry.get(req.params.name);
      if (!entry) return reply.code(404).send({ code: 'unknown_op' });
      const token = sessionToken(req, cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const input = entry.op.input.safeParse(req.body ?? {});
      if (!input.success) {
        await verifyOpAccess({ pool: deps.db, sessions, now }, entry, token);
        return reply.code(400).send({ code: 'invalid_input' });
      }
      // 0221: what this server cannot send refuses the op before its SQL (no SMS: no SMS route).
      const refused = opRefusedByServer(entry.op.name, input.data, deps.recoverySender ?? null);
      if (refused) return reply.code(409).send({ code: refused });
      const observesSession = entry.op.name === 'onboarding.status';
      const checksSession = entry.op.name === 'onboarding.hide'
        || entry.op.name === 'onboarding.set_later'
        || entry.op.name === 'onboarding.welcome_once';
      const providedProof = req.headers[SESSION_PROOF_HEADER];
      const requireProof = checksSession && (!bearerToken(req.headers.authorization) || providedProof !== undefined);
      let observedProof: string | undefined;
      const resolve: SessionResolver = observesSession || requireProof
        ? async (conn, credential) => {
          const session = await sessions(conn, credential);
          if (!session) return null;
          const proof = session.customerSessionHash
            ? makeSessionProof(config.pinPepper, session.customerSessionHash, session.companyId)
            : undefined;
          if (requireProof && !matchesSessionProof(providedProof, proof)) throw new ApiError(409, 'stale');
          if (observesSession) observedProof = proof;
          return session;
        }
        : sessions;
      const data = await runOp({ pool: deps.db, sessions: resolve, now, filesMasterKey: config.filesMasterKey ?? null }, entry, token, input.data);
      if (
        entry.op.name === 'inbox.upload' &&
        config.filesMasterKey &&
        data &&
        typeof data === 'object' &&
        'id' in data &&
        typeof (data as { id: unknown }).id === 'string'
      ) {
        await runMemberInboxHrGate({
          pool: deps.db,
          files,
          masterKey: config.filesMasterKey,
          itemId: (data as { id: string }).id,
          localOcr: deps.localOcr ?? null,
        });
      }
      // Calculateur phase 2b: the quote was just made / updated from a calculation: file its customer-safe annex with it
      // (best effort, after the commit: a failure never fails the quote; the next download files it).
      if (entry.op.name === 'calc.to_quote' || entry.op.name === 'calc.update_quote') {
        await fileCalcAnnexes(calcPdfDeps, token, (input.data as { id: string }).id, req.log);
      }
      // 1629: the phones of the people who have not read it a few seconds later; never waited for, never fails the message.
      if (entry.op === teamChatSend || entry.op === notesPost) chatAlerts(token, entry.op === notesPost ? 'note' : 'message', (data as { id: string }).id, req.log);
      let result: unknown = data;
      if (entry.op.name === 'portal.contacts_invite' && data && typeof data === 'object') {
        const inv = data as {
          email?: string;
          name?: string;
          companyName?: string;
          portalCode?: string | null;
          language?: MailLang;
        };
        let emailSent = false;
        if (portalMailer.live && inv.email && inv.companyName && inv.portalCode) {
          const portalUrl = `${portalPublicUrl}/${encodeURIComponent(inv.portalCode)}`;
          const rendered = renderPortalInvite({
            company: inv.companyName,
            contactName: inv.name ?? '',
            portalUrl,
            lang: inv.language === 'ar' ? 'ar' : 'fr',
          });
          try {
            await portalMailer.send({
              to: inv.email,
              subject: rendered.subject,
              text: rendered.text,
              fromName: inv.companyName,
            });
            emailSent = true;
          } catch {
            req.log.warn({ op: 'portal.contacts_invite' }, 'portal_invite_mail_failed');
          }
        }
        result = { ...(data as Record<string, unknown>), emailSent };
      }
      // 1086: security e-mail to the owner who gives up the company (request / accept). After the op's commit.
      const mailEvent = ownerTransferMailEvent(entry.op.name);
      const mailId = mailEvent ? ownerTransferMailId(mailEvent, input.data, data) : null;
      if (mailEvent && mailId) {
        await sendOwnerTransferMail({ pool: deps.db, sessions, now }, deps.recoverySender ?? null, token, mailEvent, mailId,
          requestMailLang(req), (code) => req.log.warn({ code }, code));
      }
      if (observedProof !== undefined) {
        reply.header(SESSION_PROOF_HEADER, observedProof).header('cache-control', 'private, no-store');
      }
      return { data: result };
    });
  });

  // After the rate-limit plugin has loaded (createRateLimit is its decorator).
  void app.register(async (scope) => {
    registerAuthRoutes(scope, { pool: deps.db, pins, config, sessions, now, cookies });
    registerWebRoutes(scope, { pool: deps.db, pins, config, cookies, now });
    registerPasswordRoutes(scope, { pool: deps.db, passwords, config, cookies, sessions, now });
    // 1380: the e-mailed activation link (the person's side)
    registerActivationRoutes(scope, { pool: deps.db, passwords, config, cookies });
    registerRecoveryRoutes(scope, {
      pool: deps.db,
      config,
      cookies,
      sender: deps.recoverySender ?? null,
      logError: (msg) => scope.log.error({ code: msg }, 'recovery'),
      sessions,
      now,
    });
    // 0194 S4: own e-mail / password, password reset (same code sender: none -> 503 recovery_unavailable).
    registerAccountRoutes(scope, {
      pool: deps.db,
      passwords,
      config,
      cookies,
      sessions,
      now,
      sender: deps.recoverySender ?? null,
      logError: (msg) => scope.log.error({ code: msg }, 'recovery'),
    });
  });

  void app.register(async scope => {
    registerUbl(scope, { pool: deps.db, sessions, now }, cookies);
    registerProcurement(scope, { pool: deps.db, sessions, now }, cookies, config.procurement);
  });

  // Own scope: its raw-bytes body parser applies to the file routes only.
  void app.register(async (scope) => {
    registerFileRoutes(scope, {
      pool: deps.db,
      sessions,
      now,
      files,
      cookies,
      uploadIpMax: config.filesIpMax,
      readIpMax: config.opIpMax,
      masterKey: config.filesMasterKey ?? null,
    });
  });

  // Excel / CSV imports (0195): raw-bytes upload in its own scope (everything checked before the body),
  // chunks and downloads in another.
  void app.register(async (scope) => {
    registerBankPreview(scope, { pool: deps.db, sessions, now, cookies, uploadIpMax: config.filesIpMax }, registry.get('bank_statements.grid'));
    registerImportRoutes(scope, {
      pool: deps.db,
      sessions,
      now,
      cookies,
      registry,
      targets: deps.importTargets ?? IMPORT_TARGETS,
      uploadIpMax: config.filesIpMax,
      readIpMax: config.opIpMax,
    });
  });

  // 0155: the shared device's face photos (device cookie, no session: outside the file routes' scope).
  void app.register(async (scope) => {
    registerSharedFaceRoutes(scope, { pool: deps.db, files, cookies, readIpMax: config.opIpMax, masterKey: config.filesMasterKey ?? null });
  });

  // Names spoken at run time (voice slice 6): own scope, JSON body of 4 KB at most.
  void app.register(async (scope) => {
    scope.addHook('onRequest', modelRequest);
    registerVoiceRoutes(scope, {
      pool: deps.db,
      sessions,
      now,
      cookies,
      ipMax: config.filesIpMax,
      speech,
      clips: deps.voiceClips ?? diskVoiceClips(config.filesDir),
    });
  });

  // PDFs of sales documents (Plan 4b V9): POST makes the file, GET /v1/files/:id serves it.
  void app.register(async (scope) => {
    registerPdfRoutes(scope, { pool: deps.db, sessions, now, files, cookies, ipMax: config.filesIpMax, idKey: pdfIdKey });
    // Calculateur phase 2b: the customer-safe annex (filed with the quote) and the internal sheet (never stored)
    registerCalcPdfRoutes(scope, calcPdfDeps);
    registerInstrumentPrintRoutes(scope, { pool: deps.db, sessions, now, cookies, ipMax: config.filesIpMax, masterKey: config.filesMasterKey ?? null });
    // 1483: ordre de virement / demande de chéquier letters to the bank (PDF streamed, the letter itself is a numbered row)
    registerBankLetterRoutes(scope, { pool: deps.db, sessions, now, files, cookies, ipMax: config.filesIpMax, masterKey: config.filesMasterKey ?? null });
    // W4-4: occasional payment voucher and yearly list (streamed, never stored)
    registerOccasionalRoutes(scope, { pool: deps.db, sessions, now, files, cookies, ipMax: config.filesIpMax });
    // 1120: the month's CNSS BDS file (streamed, never stored)
    registerCnssRoutes(scope, { pool: deps.db, sessions, now, cookies, ipMax: config.filesIpMax });
    // Payroll C11: the annual salary declaration file (DGI état 9421, streamed, never stored)
    registerDtsRoutes(scope, { pool: deps.db, sessions, now, cookies, ipMax: config.filesIpMax });
    // 1130: one person accepts one published text (CGU, privacy, AI data, guidelines); IP kept as a keyed hash only
    registerTermsRoutes(scope, { pool: deps.db, sessions, now, cookies, ipMax: config.opIpMax, pepper: config.pinPepper });
    // L4 exports: lists (xlsx / csv), reports (pdf / xlsx), the accountant workbook (PIN).
    registerExportRoutes(scope, { pool: deps.db, sessions, now, files, cookies, filesMasterKey: config.filesMasterKey ?? null, ipMax: config.filesIpMax });
    // Payroll C8: salary bank files (SIMT 34, CSV) and advance receipt PDF (non-AI scope).
    registerPayrollRoutes(scope, { pool: deps.db, sessions, now, files, cookies, filesMasterKey: config.filesMasterKey ?? null, ipMax: config.filesIpMax });
    // W5-3: manual debt collection reminder e-mail route (no links, no penalties, optional invoice PDFs).
    registerMoneyEmail(scope, {
      pool: deps.db, sessions, now, cookies, config,
      ...(deps.moneyEmailFetch ? { fetcher: deps.moneyEmailFetch } : {}),
    });
    registerCollectionRoutes(scope, {
      pool: deps.db,
      sessions,
      now,
      cookies,
      ipMax: config.opIpMax,
      mailer: deps.mailer ?? httpMailer(config.recovery?.email ?? null),
      files,
      ...(config.mailPublicUrl ? { mailPublicUrl: config.mailPublicUrl } : {}),
      ...(config.mailUnsubscribeSecret ? { mailUnsubscribeSecret: config.mailUnsubscribeSecret } : {}),
    });
    // 1452: send a quote / confirmed invoice by e-mail from Ventes (on the person's click, PDF attached).
    const documentMail = {
      pool: deps.db,
      sessions,
      now,
      cookies,
      ipMax: config.opIpMax,
      mailer: deps.mailer ?? httpMailer(config.recovery?.email ?? null),
      files,
    };
    registerSalesSendRoutes(scope, documentMail);
    registerPurchaseSendRoutes(scope, documentMail);
  });

  // Public site form (mosaid.ma "Parlez à notre équipe"): own scope for its body parser, CORS and
  // error shapes. No session, no cookie read.
  const leadAlert = deps.leadAlert ?? makeLeadAlert(config.alertNtfyUrl, app.log);
  void app.register(async (scope) => {
    registerDemoRequestRoute(scope, {
      pool: deps.db,
      origins: config.publicSiteOrigins ?? ['https://mosaid.ma'],
      ipMaxPerHour: config.demoIpMaxPerHour ?? 10,
      alert: leadAlert,
      receivedMail: deps.demoReceivedMail ?? makeDemoReceivedSender(config.recovery?.email ? httpTemplateMailer(config.recovery.email) : null, app.log),
    });
  });

  // 1459 « Actualités » (/v1/public/site-posts): POST for the n8n workflow 11 (X-Mosaid-Key = N8N_SITE_POSTS_KEY, empty = 404),
  // GET for the public site. Own scope for its CORS and error shapes. No session, no cookie read.
  void app.register(async (scope) => {
    registerSitePostsRoutes(scope, {
      pool: deps.db,
      origins: config.publicSiteOrigins ?? ['https://mosaid.ma'],
      writeKey: config.siteWriteKey ?? null,
      writeIpMaxPerHour: 60,
      readIpMaxPerMin: 120,
    });
  });

  // 1481 Ops status (/v1/public/ops-status): read-only operational health for n8n workflow 16
  // (X-Mosaid-Key = N8N_OPS_STATUS_KEY, empty = 404). Own scope: no CORS, Cache-Control: no-store, no cookies/sessions.
  void app.register(async (scope) => {
    registerOpsStatusRoutes(scope, {
      pool: deps.db,
      opsStatusKey: config.opsStatusKey ?? null,
      ipMaxPerMin: 60,
      issueRegisterHealthDir: config.issueRegisterHealthDir,
      now,
    });
  });

  // 1480 Self-service sign-up (/v1/public/signup*): OFF by default (SELF_SIGNUP_ENABLED=false -> 404).
  // Own scope for its body parser, CORS and error shapes. No session, no cookie read; never holds n8n keys.
  const signupActivationSealKey =
    deps.activationSealKey !== undefined
      ? deps.activationSealKey
      : config.activationSender
        ? createPublicKey(config.activationSender.key)
        : null;
  void app.register(async (scope) => {
    registerSelfSignupRoutes(scope, {
      pool: deps.db,
      enabled: config.selfSignupEnabled === true,
      origins: config.publicSiteOrigins ?? ['https://mosaid.ma'],
      ipMaxPerHour: config.demoIpMaxPerHour ?? 10,
      dailyMax: config.selfSignupDailyMax ?? 20,
      pendingMax: config.selfSignupPendingMax ?? 200,
      alert: leadAlert,
      activationSealKey: signupActivationSealKey,
      pepper: config.pinPepper,
    });
  });

  // 1610/1619 Lead-magnet forms (/v1/public/guide-leads): each offer ('guide-2027' | 'pack-btp') is OFF (404) unless
  // its Brevo list + DOI template ids are set. Own scope for body parser, CORS and error shapes. No session, no cookie read.
  const guideCfg = guideBrevoConfig(config.guideBrevo ?? null, config.recovery?.email);
  const packBtpCfg = guideBrevoConfig(config.packBtpBrevo ?? null, config.recovery?.email);
  const enabledGuideOffers = new Set<GuideOffer>();
  if (config.guideBrevo != null) enabledGuideOffers.add('guide-2027');
  if (config.packBtpBrevo != null) enabledGuideOffers.add('pack-btp');
  const guideBrevoByOffer: Partial<Record<GuideOffer, ((lead: GuideLead) => Promise<GuideBrevoResult>) | null>> = {
    'guide-2027': deps.guideBrevo !== undefined ? deps.guideBrevo : guideCfg ? (lead) => sendGuideDoi(guideCfg, lead) : null,
    'pack-btp': deps.guideBrevo !== undefined ? deps.guideBrevo : packBtpCfg ? (lead) => sendGuideDoi(packBtpCfg, lead) : null,
  };
  void app.register(async (scope) => {
    registerGuideLeadRoutes(scope, {
      pool: deps.db,
      enabled: enabledGuideOffers.size > 0,
      enabledOffers: enabledGuideOffers,
      origins: config.publicSiteOrigins ?? ['https://mosaid.ma'],
      tokens: makeGuideTokens(config.pinPepper, () => now().getTime()),
      ipMaxPerHour: config.guideIpMaxPerHour ?? 30,
      netMaxPerHour: config.guideNetMaxPerHour ?? 60,
      brevoDailyMax: config.guideBrevoDailyMax ?? 100,
      brevo: guideBrevoByOffer['guide-2027'] ?? null,
      brevoByOffer: guideBrevoByOffer,
      alert: leadAlert,
      ...(deps.guideTrack ? { track: deps.guideTrack } : {}),
    });
  });

  // W5-5c (1221 + 1222): Public per-company inbox upload link (own scope for raw-bytes 5 MB parser,
  // per-IP rate limit, ClamAV scan, AES-GCM encryption, and immediate server-side RH gatekeeper).
  // No session, no cookie read.
  const malwareScanner = deps.malwareScanner ?? (config.clamav ? createClamAvScanner(config.clamav) : disabledMalwareScanner);
  if ((config.inboxPublic ?? 'off') === 'on' && !malwareScanner.enabled) {
    app.log.warn('inbox_public_unscanned_override: INBOX_PUBLIC=on without ClamAV scanner configured');
  }
  void app.register(async (scope) => {
    registerPublicInboxUploadRoutes(scope, {
      pool: deps.db,
      files,
      masterKey: config.filesMasterKey ?? null,
      enabled: (config.inboxPublic ?? 'off') === 'on',
      secret: config.inboxLinkSecret,
      ipMaxPerMin: config.inboxPublicIpMaxPerMin ?? 10,
      scanner: malwareScanner,
      localOcr: deps.localOcr ?? null,
    });
  });

  // Capture Slice 2 (1581/1584): WhatsApp Business Cloud API webhook (/webhooks/whatsapp).
  // Own encapsulated scope for raw-bytes parser, per-IP rate limiting, ClamAV, AES-GCM, and bounded background queue.
  const whatsappEnabled = (config.whatsappWebhook ?? 'off') === 'on';
  if (whatsappEnabled && !malwareScanner.enabled) {
    app.log.warn('whatsapp_webhook_unscanned_override: WHATSAPP_WEBHOOK=on without ClamAV scanner configured');
  }
  const whatsappProvider =
    deps.whatsappProvider !== undefined
      ? deps.whatsappProvider
      : whatsappEnabled && config.whatsappAccessToken && config.whatsappPhoneNumberId
        ? new CloudWhatsAppProvider({
            accessToken: config.whatsappAccessToken,
            phoneNumberId: config.whatsappPhoneNumberId,
          })
        : null;
  void app.register(async (scope) => {
    registerWhatsAppWebhookRoutes(scope, {
      pool: deps.db,
      files,
      masterKey: config.filesMasterKey ?? null,
      provider: whatsappProvider,
      enabled: whatsappEnabled,
      verifyToken: config.whatsappVerifyToken,
      appSecret: config.whatsappAppSecret,
      phoneNumberId: config.whatsappPhoneNumberId,
      scanner: malwareScanner,
      ipMaxPerMin: config.whatsappIpMaxPerMin ?? 300,
      salesBotEnabled: (config.whatsappSalesBot ?? 'on') !== 'off',
      salesBotMaxPerDay: config.whatsappSalesBotMaxPerDay ?? 30,
      alert: leadAlert,
    });
  });

  // Unsubscribe link of the automatic e-mails (design 2026-11-20): own scope for its form parser.
  // No session, no cookie read; auth.mail_unsubscribe (0203) runs as app_auth.
  void app.register(async (scope) => {
    registerMailUnsubscribeRoute(scope, {
      secret: config.mailUnsubscribeSecret,
      apply: async (t) => {
        await inTransaction(deps.db, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          await conn.query('SELECT auth.mail_unsubscribe($1, $2::uuid, $3::uuid)', [t.kind, t.company, t.id]);
        });
      },
    });
  });

  // Marchés AI (0140 / 0141): reading of a tender file and go / no-go advice, as proposals only.
  void app.register(async (scope) => {
    scope.addHook('onRequest', modelRequest);
    registerAiRoutes(scope, {
      pool: deps.db,
      sessions,
      now,
      cookies,
      files,
      masterKey: config.filesMasterKey ?? null,
      client: deps.aiClient ?? null,
      knowledgeRoot: deps.knowledgeRoot ?? fileURLToPath(new URL('../../knowledge', import.meta.url)),
      ipMax: config.filesIpMax,
    });
    // 1440-1442: Calculateur de devis, Mosaid IA proposals (same model client, same limits)
    registerCalcAiRoutes(scope, {
      pool: deps.db,
      sessions,
      now,
      cookies,
      files,
      masterKey: config.filesMasterKey ?? null,
      client: deps.aiClient ?? null,
      knowledgeRoot: deps.knowledgeRoot ?? fileURLToPath(new URL('../../knowledge', import.meta.url)),
      ipMax: config.filesIpMax,
    });
  });

  // Parler à Said: POST /v1/voice-chat/start and the socket (off: not registered, 404).
  if (voiceHub) {
    const hub = voiceHub;
    void app.register(async (scope) => {
      scope.addHook('onRequest', modelRequest);
      registerVoiceChatRoutes(scope, hub);
    });
  }

  // Mosaid IA text chat (0850): POST /v1/text-chat/message (when TEXT_CHAT=off, refuses with 403 text_chat_off).
  const textClient =
    textChat === 'off' ? null : (deps.textChatClient ?? (textChat === 'fake' ? fakeTextChatClient() : null));
  if (textChat !== 'off' && !textClient) throw new Error('text_chat_no_client');
  void app.register(async (scope) => {
    scope.addHook('onRequest', modelRequest);
    registerTextChatRoutes(scope, {
      mode: textChat,
      pool: deps.db,
      registry,
      sessions,
      now,
      cookies,
      webOrigins: config.webOrigins,
      client: textClient,
      ipMax: config.filesIpMax,
      ...(deps.textChatLimits ?? {}),
    });
  });

  registerAgentRoutes(app, { pool: deps.db, sessions, now }, config, cookies,
    textChat === 'fake' ? deps.agentTestRouter : undefined);

  // 1635: the trip to Google and back (browser session only); without Google set up it answers 503 google_unavailable.
  void app.register(async (scope) => {
    registerContactRoutes(scope, {
      pool: deps.db, sessions, now, cookies, ipMax: config.authIpMax,
      google, masterKey: config.filesMasterKey ?? null, appOrigin: config.webOrigins[0],
    });
  });

  // AI connectors (MCP plan M1): only when MCP_PUBLIC_URL is set. The authorization server and /mcp
  // never read cookies; the consent routes take the browser's session cookie only.
  const mcp = config.mcp;
  if (mcp) {
    void app.register(async (scope) => {
      // The rotation key is derived from PIN_PEPPER (a server secret, required at start) under its own label.
      const rotationKey = createHmac('sha256', config.pinPepper).update('mosaid/oauth-refresh-rotation-key/v1').digest('base64url');
      registerOAuthRoutes(scope, { pool: deps.db, mcp, cimdFetch: deps.cimdFetch ?? httpCimdFetcher, ipMax: config.authIpMax, rotationKey });
    });
    void app.register(async (scope) => {
      registerConsentRoutes(scope, { pool: deps.db, mcp, sessions, now, cookies, ipMax: config.authIpMax });
      registerMcpRoute(scope, {
        pool: deps.db,
        mcp,
        now,
        registry,
        ipMax: config.opIpMax,
        ...(deps.mcpAudit ? { audit: deps.mcpAudit } : {}),
      });
    });
  }

  // W5-7 Customer portal (/v1/portal/*): isolated scope, own DB pool (app_portal role), own cookie, own CSRF guard.
  void app.register(async (scope) => {
    registerPortalRoutes(scope, {
      pool: deps.portalDb ?? deps.db,
      files,
      masterKey: config.filesMasterKey ?? null,
      mailer: portalMailer,
      pepper: portalPepper,
      pdfIdKey,
      origins: config.portalOrigins ?? ['https://portail.mosaid.ma'],
      publicUrl: portalPublicUrl,
      cookieSecure: config.cookieSecure,
      ipMax: config.portalIpMax ?? 30,
      pdfMaxPerMin: config.portalPdfMaxPerMin ?? 15,
      now,
      ...(deps.portalMinAuthMs !== undefined ? { minAuthResponseMs: deps.portalMinAuthMs } : {}),
    });
  });

  return app;
}
