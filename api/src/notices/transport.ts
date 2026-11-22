import { ProxyAgent, fetch as proxyFetch } from 'undici';
import type { FetchFn } from './fetcher.js';

/** One configured egress for the regular notice importer. PoliteFetcher owns all URL, rate and stop decisions. */
export function noticeTransport(proxyUrl?: string): FetchFn {
  if (!proxyUrl) return fetch as FetchFn;
  let proxy: URL;
  try {
    proxy = new URL(proxyUrl);
  } catch {
    throw new Error('config_invalid: PMMP_PROXY_URL');
  }
  if (!['http:', 'https:'].includes(proxy.protocol)) throw new Error('config_invalid: PMMP_PROXY_URL');
  // Never log the proxy URL. Refusals go directly to the existing importer stop policy.
  const dispatcher = new ProxyAgent(proxy.href);
  return (url, init) => proxyFetch(url, { ...init, dispatcher, redirect: 'manual' });
}
