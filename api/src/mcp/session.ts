// The connector's session: how an access token becomes a runOp session (MCP plan §3.1, five locks).
//   - nothing is cached: every op's own transaction re-reads auth.connector_context (token, connection,
//     person, membership, PIN lock, company switch, vendor, connectors.link);
//   - pinVerifiedAt is ALWAYS null, so runOp refuses every stepUp op (pin_required);
//   - a read tool's ops run in a READ ONLY transaction (the plan gate's own mechanism): PostgreSQL
//     refuses a write even if a tool were mapped to a writing op by mistake;
//   - the device is the connection (kind 'connector'), so app.has_permission answers false for every
//     code that is not connector_safe, owner included (0098).
// executor.ts is not edited.
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { SessionResolver } from '../executor.js';
import { authTx, connectorContext } from '../oauth/store.js';

export function connectorSessions(mcp: McpConfig, opts: { readOnly: boolean }): SessionResolver {
  return async (conn, token) => {
    await conn.query('SET LOCAL ROLE app_auth');
    const c = await connectorContext(conn, token);
    if (!c || c.resource !== mcp.resource || (c.vendor === 'inspector' && !mcp.devLoopback)) return null;
    if (opts.readOnly) await conn.query('SET TRANSACTION READ ONLY');
    return { userId: c.userId, companyId: c.companyId, deviceId: c.deviceId, pinVerifiedAt: null, isShop: false };
  };
}

/** The /mcp gate's verifier: a live connector access token issued for this resource, else invalid_token. */
export function connectorVerifier(pool: DbPool, mcp: McpConfig): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const c = await authTx(pool, (conn) => connectorContext(conn, token));
      if (!c || (c.vendor === 'inspector' && !mcp.devLoopback)) throw new OAuthError(OAuthErrorCode.InvalidToken, 'invalid token');
      return {
        token,
        clientId: c.clientId,
        scopes: c.scopes,
        expiresAt: Math.floor(c.expiresAt.getTime() / 1000),
        resource: new URL(c.resource),
      };
    },
  };
}
