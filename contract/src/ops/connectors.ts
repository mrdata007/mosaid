// AI connectors (MCP plan M1, migration 0098): the company switches, the connections and the AI log.
// The consent page's calls (POST /v1/connectors/request | approve | deny) are routes, not ops: the
// API makes the one-time code and passes only its hash (like the phone enrolment codes).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok, Timestamp } from './common.js';

/** The assistants a company may tick (v1: Claude and ChatGPT only; Ali 2026-11-18, decision 5). */
export const AiVendor = z.enum(['claude', 'chatgpt']);
/** Vendor of a connection ('inspector' = MCP Inspector on loopback, dev servers only). */
export const ConnectionVendor = z.enum(['claude', 'chatgpt', 'inspector']);
export const AiScope = z.enum(['mosaid.read', 'mosaid.draft']);

/** Any member but the shop phone: the company's AI switches (the consent and "Mes connexions IA" screens read them). */
export const aiConnectorsSettings = defineOp({
  name: 'ai_connectors.settings',
  input: z.strictObject({}),
  output: z.strictObject({
    connectorsAllowed: z.boolean(),
    draftsAllowed: z.boolean(),
    vendors: z.array(AiVendor),
    consentVersion: z.string().nullable(),
    consentByName: z.string().nullable(),
    consentAt: Timestamp.nullable(),
  }),
});

/**
 * OWNER ONLY, fresh PIN. "Connecteurs IA autorisés" (off by default). On: at least one vendor and the
 * version of the consent text the owner read (stored with who and when). Off: every connection of the
 * company stops at its next call.
 */
export const companySetAiConnectors = defineOp({
  name: 'company.set_ai_connectors',
  input: z.discriminatedUnion('allowed', [
    z.strictObject({ allowed: z.literal(false) }),
    z.strictObject({
      allowed: z.literal(true),
      vendors: z.array(AiVendor).min(1).max(2),
      consentVersion: z.string().trim().min(1).max(40),
    }),
  ]),
  output: Ok,
  stepUp: true,
});

/** OWNER ONLY, fresh PIN. "Brouillons autorisés" for the assistants' draft tools (off by default; M3). */
export const companySetAiDrafts = defineOp({
  name: 'company.set_ai_drafts',
  input: z.strictObject({ allowed: z.boolean() }),
  output: Ok,
  stepUp: true,
});

export const AiConnection = z.strictObject({
  deviceId: Id,
  label: z.string(),
  userId: Id,
  displayName: z.string().nullable(),
  vendor: ConnectionVendor,
  clientName: z.string(),
  scopes: z.array(AiScope),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
  revokedAt: Timestamp.nullable(),
});

/** ai_log.view: every connection of the company, newest first (cut one with devices.revoke). */
export const aiConnectionsList = defineOp({
  name: 'ai_connections.list',
  input: z.strictObject({}),
  output: z.array(AiConnection),
});

/** Any member but the shop phone: "Mes connexions IA". */
export const aiConnectionsMine = defineOp({
  name: 'ai_connections.mine',
  input: z.strictObject({}),
  output: z.array(AiConnection),
});

/** Any member but the shop phone: cut one of his own connections. No PIN (removing access). */
export const aiConnectionsRevokeMine = defineOp({
  name: 'ai_connections.revoke_mine',
  input: z.strictObject({ deviceId: Id }),
  output: Ok,
});

/** ai_log.view: the AI log (who, which assistant, which tool, result), newest first, 50 by default. */
export const aiToolCallsList = defineOp({
  name: 'ai_tool_calls.list',
  input: z.strictObject({
    limit: z.number().int().min(1).max(200).default(50),
    before: z.number().int().positive().nullable().default(null),
  }),
  output: z.array(
    z.strictObject({
      id: z.number().int(),
      at: Timestamp,
      userId: Id.nullable(),
      displayName: z.string().nullable(),
      deviceId: Id.nullable(),
      vendor: z.string().nullable(),
      clientName: z.string().nullable(),
      event: z.enum(['tool_call', 'linked', 'revoked', 'replay']),
      tool: z.string().nullable(),
      ops: z.array(z.string()),
      argsSummary: z.string().nullable(),
      result: z.string(),
      rowCount: z.number().int().nullable(),
      bytes: z.number().int().nullable(),
      durationMs: z.number().int().nullable(),
      createdId: Id.nullable(),
    }),
  ),
});

export const CONNECTORS_OPS = [
  aiConnectorsSettings,
  companySetAiConnectors,
  companySetAiDrafts,
  aiConnectionsList,
  aiConnectionsMine,
  aiConnectionsRevokeMine,
  aiToolCallsList,
] as const;

// ---- consent page routes (POST /v1/connectors/*), cookie or Bearer session ---------------------

/** The opaque handle the authorization server put in the consent page's URL (?req=). */
export const ConsentHandle = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * POST /v1/connectors/request — what the consent screen shows (connectors.link). The first browser that
 * opens a handle owns it (approve / deny from another device -> 404). IDENTITY = `assistant`, taken from
 * the redirect URI's host; `clientNameUnverified` is the client's own free text (dynamic registration):
 * show it only as a secondary line labelled as declared by the client, never as the title.
 */
export const ConsentRequestBody = z.strictObject({ req: ConsentHandle });
export const ConsentRequestAnswer = z.strictObject({
  assistant: z.enum(['Claude', 'ChatGPT', 'MCP Inspector']),
  vendor: ConnectionVendor,
  clientNameUnverified: z.string(),
  companyName: z.string(),
  displayName: z.string(),
  roleName: z.string(),
  scopes: z.array(AiScope),
  draftsAllowed: z.boolean(),
  expiresAt: Timestamp,
});

/** POST /v1/connectors/approve — fresh PIN (step-up first); drafts = "Préparer des brouillons" ticked. */
export const ConsentApproveBody = z.strictObject({ req: ConsentHandle, drafts: z.boolean() });
/** Where the browser goes next (the assistant's redirect URI with code, state and iss). */
export const ConsentAnswer = z.strictObject({ redirectTo: z.string() });

/** POST /v1/connectors/deny — the assistant gets access_denied. */
export const ConsentDenyBody = z.strictObject({ req: ConsentHandle });
