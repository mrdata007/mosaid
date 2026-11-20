// Rough phone performance check (Lighthouse-like throttling), since Lighthouse itself is not installed.
// node landing/tools/perf.mjs <url>   -> FCP, LCP, CLS, long tasks, bytes, request count
import { createRequire } from 'node:module';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium, devices } = require('@playwright/test');
const url = process.argv[2];
const b = await chromium.launch({ channel: 'chrome' });
const o = { ...devices['Moto G4'] }; delete o.defaultBrowserType;
const ctx = await b.newContext(o);
const p = await ctx.newPage();
const cdp = await ctx.newCDPSession(p);
await cdp.send('Network.enable');
// Lighthouse "slow 4G" mobile: 150 ms RTT, 1.6 Mbps down, 750 kbps up, 4x CPU slowdown
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
let bytes = 0, reqs = 0; const hosts = new Set();
cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; reqs++; });
p.on('request', (r) => hosts.add(new URL(r.url()).host));
await p.addInitScript(() => {
  window.__m = { lcp: 0, cls: 0, lt: [] };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lt.push(e.duration); }).observe({ type: 'longtask', buffered: true });
});
const t0 = Date.now();
await p.goto(url, { waitUntil: 'load' });
await p.waitForTimeout(3000);
const m = await p.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime, ...window.__m }));
const tbt = m.lt.reduce((s, d) => s + Math.max(0, d - 50), 0);
console.log(JSON.stringify({ loadMs: Date.now() - t0, fcpMs: Math.round(m.fcp), lcpMs: Math.round(m.lcp), cls: +m.cls.toFixed(4), tbtMs: Math.round(tbt), kb: Math.round(bytes / 1024), requests: reqs, hosts: [...hosts] }));
await b.close();
