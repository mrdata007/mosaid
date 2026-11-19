// Discovery documents (MCP spec 2026-07-28 basic/authorization; RFC 9728, RFC 8414, RFC 9207, CIMD).
// The MCP server is the resource server; the authorization server lives in the same process.
import type { McpConfig } from '../config.js';
import { SCOPES } from './store.js';

/** URL of the Protected Resource Metadata of the resource `<issuer>/mcp` (path-aware, RFC 9728 §3.1). */
export const resourceMetadataUrl = (mcp: McpConfig): string => `${mcp.issuer}/.well-known/oauth-protected-resource/mcp`;

/** The scope a 401 challenge asks for (draft is asked for only by M3's draft tools, with a 403). */
export const CHALLENGE_SCOPES = ['mosaid.read'];

export function protectedResourceMetadata(mcp: McpConfig) {
  return {
    resource: mcp.resource,
    // Claude uses only the first entry (claude.com docs, connectors/building/authentication).
    authorization_servers: [mcp.issuer],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Mosaid',
  };
}

export function authorizationServerMetadata(mcp: McpConfig) {
  return {
    issuer: mcp.issuer,
    authorization_endpoint: `${mcp.issuer}/oauth/authorize`,
    token_endpoint: `${mcp.issuer}/oauth/token`,
    registration_endpoint: `${mcp.issuer}/oauth/register`,
    revocation_endpoint: `${mcp.issuer}/oauth/revoke`,
    scopes_supported: [...SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    // RFC 9207: `iss` comes back with every authorization response.
    authorization_response_iss_parameter_supported: true,
    // Client ID Metadata Documents (only from MCP_CIMD_HOSTS).
    client_id_metadata_document_supported: true,
  };
}
