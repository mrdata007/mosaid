// MCP plan M1: the connector settings read from the environment, and the redirect allow-list.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { cimdUrl, redirectAllowed, vendorOfRedirects } from '../src/oauth/clients.js';
import { MCP } from './mcp-helpers.js';

// Test key, not a secret (0064 F3 needs one when COOKIE_SECURE is on).
const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), WEB_ORIGINS: 'https://app.mosaid.ma' };
const on = { ...base, MCP_PUBLIC_URL: 'https://mcp.mosaid.ma', MCP_CONSENT_URL: 'https://app.mosaid.ma/connecteurs/autoriser' };

describe('MCP settings', () => {
  it('off by default: no MCP_PUBLIC_URL -> mcp null', () => {
    expect(loadConfig(base).mcp).toBeNull();
  });

  it('on: issuer, resource, consent page, Claude + ChatGPT redirect URIs, CIMD hosts, limits', () => {
    expect(loadConfig(on).mcp).toEqual({
      issuer: 'https://mcp.mosaid.ma',
      resource: 'https://mcp.mosaid.ma/mcp',
      consentUrl: 'https://app.mosaid.ma/connecteurs/autoriser',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect', 'https://chatgpt.com/connector/oauth/{id}'],
      cimdHosts: ['claude.ai', 'chatgpt.com'],
      devLoopback: false,
      callsPerMinute: 60,
      callsPerDay: 2000,
      companyCallsPerDay: 10000,
      draftsPerMinute: 10,
      draftsPerDay: 100,
      companyDraftsPerMinute: 30,
      companyDraftsPerDay: 300,
      registerIpMax: 10,
    });
  });

  it('refuses: http issuer, an issuer with a path, a consent page outside WEB_ORIGINS, a bad redirect entry, dev loopback off loopback / in production', () => {
    expect(() => loadConfig({ ...on, MCP_PUBLIC_URL: 'http://mcp.mosaid.ma' })).toThrow(/MCP_PUBLIC_URL/);
    expect(() => loadConfig({ ...on, MCP_PUBLIC_URL: 'https://mcp.mosaid.ma/x' })).toThrow(/MCP_PUBLIC_URL/);
    expect(() => loadConfig({ ...on, MCP_CONSENT_URL: 'https://evil.example/autoriser' })).toThrow(/MCP_CONSENT_URL/);
    expect(() => loadConfig({ ...on, MCP_CONSENT_URL: '' })).toThrow(/MCP_CONSENT_URL/);
    expect(() => loadConfig({ ...on, MCP_REDIRECT_URIS: 'http://claude.ai/cb' })).toThrow(/MCP_REDIRECT_URIS/);
    expect(() => loadConfig({ ...on, MCP_REDIRECT_URIS: 'https://chatgpt.com/x{id}' })).toThrow(/MCP_REDIRECT_URIS/);
    expect(() => loadConfig({ ...on, MCP_REDIRECT_URIS: 'https://claude.ai/cb?x=1' })).toThrow(/MCP_REDIRECT_URIS/);
    expect(() => loadConfig({ ...on, MCP_DEV_LOOPBACK: 'true' })).toThrow(/MCP_DEV_LOOPBACK/); // HOST 0.0.0.0
    expect(() => loadConfig({ ...on, MCP_DEV_LOOPBACK: 'true', HOST: '127.0.0.1', NODE_ENV: 'production' })).toThrow(/MCP_DEV_LOOPBACK/);
    expect(() => loadConfig({ ...on, MCP_DEV_LOOPBACK: 'true', HOST: '127.0.0.1', TRUST_PROXY: 'true' })).toThrow(/MCP_DEV_LOOPBACK/);
    const dev = loadConfig({ ...on, MCP_DEV_LOOPBACK: 'true', HOST: '127.0.0.1', MCP_PUBLIC_URL: 'http://localhost:8080' });
    expect(dev.mcp).toMatchObject({ issuer: 'http://localhost:8080', devLoopback: true });
  });
});

describe('redirect allow-list', () => {
  it('exact entries; {id} = one safe segment; loopback only in dev', () => {
    const ok = ['https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect', 'https://chatgpt.com/connector/oauth/abc-DEF_123'];
    for (const u of ok) expect([u, redirectAllowed(MCP, u)]).toEqual([u, true]);
    const bad = [
      'https://claude.ai/api/mcp/auth_callback/',
      'https://claude.ai/api/mcp/auth_callback?x=1',
      'https://claude.ai/api/mcp/auth_callback#x',
      'https://CLAUDE.ai/api/mcp/auth_callback',
      'https://chatgpt.com/connector/oauth/',
      'https://chatgpt.com/connector/oauth/a/b',
      'https://chatgpt.com/connector/oauth/a?b=1',
      'https://chatgpt.com/connector/oauth/%2e%2e',
      'http://localhost:6274/oauth/callback',
    ];
    for (const u of bad) expect([u, redirectAllowed(MCP, u)]).toEqual([u, false]);
    const dev = { ...MCP, devLoopback: true };
    expect(redirectAllowed(dev, 'http://localhost:6274/oauth/callback')).toBe(true);
    expect(redirectAllowed(dev, 'http://127.0.0.1:6274/oauth/callback/debug')).toBe(true);
    expect(redirectAllowed(dev, 'http://evil.example:6274/oauth/callback')).toBe(false);
    expect(redirectAllowed(dev, 'http://localhost:6274/cb?x=1')).toBe(false);
    expect(vendorOfRedirects(dev, ['http://localhost:6274/oauth/callback'])).toBe('inspector');
    expect(vendorOfRedirects(MCP, ['https://chatgpt.com/connector/oauth/x1', 'https://chatgpt.com/connector_platform_oauth_redirect'])).toBe('chatgpt');
  });

  it('CIMD URLs only on the allowed hosts, https, default port, no query / fragment / user', () => {
    expect(cimdUrl(MCP, 'https://claude.ai/oauth/client.json')?.href).toBe('https://claude.ai/oauth/client.json');
    for (const u of ['https://claude.ai/', 'https://claude.ai.evil.example/c', 'https://evil.example/c', 'https://user@claude.ai/c', 'https://claude.ai:444/c', 'https://claude.ai/c?x=1', 'http://claude.ai/c', 'mcpc_x']) {
      expect([u, cimdUrl(MCP, u)]).toEqual([u, null]);
    }
  });
});
