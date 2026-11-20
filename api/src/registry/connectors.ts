// AI connectors (MCP plan M1, 0098): switches, connections, AI log (public ops) and the consent page's
// three internal ops (POST /v1/connectors/*: the API makes the one-time code and passes its hash).
import {
  aiConnectionsList,
  aiConnectionsMine,
  aiConnectionsRevokeMine,
  aiConnectorsSettings,
  aiToolCallsList,
  companySetAiConnectors,
  companySetAiDrafts,
  defineOp,
  z,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string).toISOString());
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const connectionRow = (r: Record<string, unknown>) => ({
  deviceId: String(r.device_id),
  label: String(r.label),
  userId: String(r.user_id),
  displayName: str(r.display_name),
  vendor: r.vendor as 'claude' | 'chatgpt' | 'inspector',
  clientName: String(r.client_name),
  scopes: r.scopes as ('mosaid.read' | 'mosaid.draft')[],
  createdAt: iso(r.created_at) ?? '',
  expiresAt: iso(r.expires_at) ?? '',
  lastUsedAt: iso(r.last_used_at),
  revokedAt: iso(r.revoked_at),
});

export const CONNECTORS_ENTRIES = [
  registerOp(aiConnectorsSettings, {
    sql: `SELECT connectors_allowed, drafts_allowed, vendors, consent_version, consent_by_name, consent_at FROM app.ai_connector_settings()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        connectorsAllowed: r.connectors_allowed === true,
        draftsAllowed: r.drafts_allowed === true,
        vendors: (r.vendors as ('claude' | 'chatgpt')[] | undefined) ?? [],
        consentVersion: str(r.consent_version),
        consentByName: str(r.consent_by_name),
        consentAt: iso(r.consent_at),
      };
    },
  }),
  registerOp(companySetAiConnectors, {
    sql: `SELECT app.set_ai_connectors($1::boolean, $2::text[], $3::text)`,
    params: (i) => (i.allowed ? [true, i.vendors, i.consentVersion] : [false, null, null]),
    guard: 'owner',
    map: () => ({ ok: true as const }),
  }),
  registerOp(companySetAiDrafts, {
    sql: `SELECT app.set_ai_drafts($1::boolean)`,
    params: (i) => [i.allowed],
    guard: 'owner',
    map: () => ({ ok: true as const }),
  }),
  registerOp(aiConnectionsList, {
    sql: `SELECT device_id::text AS device_id, label, user_id::text AS user_id, display_name, vendor, client_name, scopes,
                 created_at, expires_at, last_used_at, revoked_at
            FROM app.list_ai_connections(false)`,
    params: () => [],
    guard: { permission: 'ai_log.view' },
    map: (rows) => rows.map(connectionRow),
  }),
  registerOp(aiConnectionsMine, {
    sql: `SELECT device_id::text AS device_id, label, user_id::text AS user_id, display_name, vendor, client_name, scopes,
                 created_at, expires_at, last_used_at, revoked_at
            FROM app.list_ai_connections(true)`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => rows.map(connectionRow),
  }),
  registerOp(aiConnectionsRevokeMine, {
    sql: `SELECT app.revoke_my_ai_connection($1::uuid)`,
    params: (i) => [i.deviceId],
    guard: 'member_no_shop',
    map: () => ({ ok: true as const }),
  }),
  registerOp(aiToolCallsList, {
    sql: `SELECT id, at, user_id::text AS user_id, display_name, device_id::text AS device_id, vendor, client_name, event, tool, ops,
                 args_summary, result, row_count, bytes, duration_ms, created_id::text AS created_id
            FROM app.list_ai_tool_calls($1::int, $2::bigint)`,
    params: (i) => [i.limit, i.before],
    guard: { permission: 'ai_log.view' },
    map: (rows) =>
      rows.map((r) => ({
        id: Number(r.id),
        at: iso(r.at) ?? '',
        userId: str(r.user_id),
        displayName: str(r.display_name),
        deviceId: str(r.device_id),
        vendor: str(r.vendor),
        clientName: str(r.client_name),
        event: r.event as 'tool_call' | 'linked' | 'revoked' | 'replay',
        tool: str(r.tool),
        ops: (r.ops as string[] | null) ?? [],
        argsSummary: str(r.args_summary),
        result: String(r.result),
        rowCount: r.row_count === null ? null : Number(r.row_count),
        bytes: r.bytes === null ? null : Number(r.bytes),
        durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
        createdId: str(r.created_id),
      })),
  }),
];

// ---- internal (POST /v1/connectors/*; never in the contract's ALL_OPS) ---------------------------

const Hash = z.string().regex(/^[0-9a-f]{64}$/);

const ASSISTANT = { claude: 'Claude', chatgpt: 'ChatGPT', inspector: 'MCP Inspector' } as const;

/** Binds the request to the caller's browser device (first opener), hence not a read. */
export const connectorsRequestGet = defineOp({
  name: 'connectors.request_get',
  input: z.strictObject({ requestHash: Hash }),
  output: z.strictObject({
    assistant: z.enum(['Claude', 'ChatGPT', 'MCP Inspector']),
    vendor: z.enum(['claude', 'chatgpt', 'inspector']),
    clientNameUnverified: z.string(),
    companyName: z.string(),
    displayName: z.string(),
    roleName: z.string(),
    scopes: z.array(z.enum(['mosaid.read', 'mosaid.draft'])),
    draftsAllowed: z.boolean(),
    expiresAt: z.string(),
  }),
});

/**
 * 0224 (MCP read tools only, through the /mcp route's registry): the items that ever had a production run.
 * The connector hides their stock value and unit cost (they carry the runs' labour).
 */
export const connectorsProducedItems = defineOp({
  name: 'connectors.produced_items',
  input: z.strictObject({}),
  output: z.strictObject({ ids: z.array(z.string()) }),
});

/** The PIN again (the normal 5-minute step-up), then the one-time code. */
export const connectorsApprove = defineOp({
  name: 'connectors.approve',
  input: z.strictObject({ requestHash: Hash, drafts: z.boolean(), codeHash: Hash }),
  output: z.strictObject({ redirectUri: z.string(), state: z.string().nullable(), scopes: z.array(z.string()) }),
  stepUp: true,
});

export const connectorsDeny = defineOp({
  name: 'connectors.deny',
  input: z.strictObject({ requestHash: Hash }),
  output: z.strictObject({ redirectUri: z.string(), state: z.string().nullable() }),
});

export const CONNECTORS_INTERNAL_ENTRIES = [
  registerOp(connectorsProducedItems, {
    sql: `SELECT coalesce(array_agg(x::text), '{}') AS ids FROM app.produced_item_ids() x`,
    params: () => [],
    guard: 'member',
    map: (rows) => ({ ids: ((rows[0]?.ids as string[] | null) ?? []).map(String) }),
  }),
  registerOp(connectorsRequestGet, {
    sql: `SELECT * FROM app.connector_request($1)`,
    params: (i) => [i.requestHash],
    guard: { permission: 'connectors.link' },
    map: (rows) => {
      const r = rows[0] ?? {};
      const vendor = r.vendor as 'claude' | 'chatgpt' | 'inspector';
      return {
        assistant: ASSISTANT[vendor],
        vendor,
        clientNameUnverified: String(r.client_name),
        companyName: String(r.company_name),
        displayName: String(r.display_name),
        roleName: String(r.role_name),
        scopes: r.scopes as ('mosaid.read' | 'mosaid.draft')[],
        draftsAllowed: r.drafts_allowed === true,
        expiresAt: iso(r.expires_at) ?? '',
      };
    },
  }),
  registerOp(connectorsApprove, {
    sql: `SELECT * FROM app.connector_approve($1, $2::boolean, $3)`,
    params: (i) => [i.requestHash, i.drafts, i.codeHash],
    guard: { permission: 'connectors.link' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return { redirectUri: String(r.redirect_uri), state: str(r.state), scopes: (r.scopes as string[]) ?? [] };
    },
  }),
  registerOp(connectorsDeny, {
    sql: `SELECT * FROM app.connector_deny($1)`,
    params: (i) => [i.requestHash],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0] ?? {};
      return { redirectUri: String(r.redirect_uri), state: str(r.state) };
    },
  }),
];
