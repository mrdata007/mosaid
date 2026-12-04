// Local static server with gzip, like the production nginx will do. node landing/tools/serve.mjs [port]
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { extname, join, normalize, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..'), port = +(process.argv[2] || 4322);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.txt': 'text/plain', '.xml': 'application/xml', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.jpg': 'image/jpeg' };
createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = normalize(join(root, p)); if (!f.startsWith(root) || f.includes('.ref') || f.includes('tools')) { res.writeHead(404).end(); return; }
  try {
    let body = await readFile(f); const t = types[extname(f)] || 'application/octet-stream';
    const h = { 'content-type': t, 'cache-control': t.startsWith('text/html') ? 'no-cache' : 'public, max-age=31536000' };
    // SITE_CSP=<api origin>: send the production Content-Security-Policy and Referrer-Policy of
    // deploy/caddy/Caddyfile (public site block), with that API origin, to test the form under them.
    if (process.env.SITE_CSP && t.startsWith('text/html')) {
      const api = process.env.SITE_CSP;
      // Read from the Caddyfile (public site block) so the two cannot drift apart.
      const caddy = readFileSync(join(root, '../deploy/caddy/Caddyfile'), 'utf8');
      const site = caddy.slice(caddy.indexOf('{$SITE_DOMAIN} {'));
      h['content-security-policy'] = /Content-Security-Policy "([^"]+)"/.exec(site)[1].replaceAll('https://{$API_DOMAIN}', api);
      h['referrer-policy'] = 'strict-origin-when-cross-origin';
    }
    if (/text|svg|javascript/.test(t) && /gzip/.test(req.headers['accept-encoding'] || '')) { body = gzipSync(body); h['content-encoding'] = 'gzip'; }
    h['accept-ranges'] = 'bytes';
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');   // Range, like Caddy (videos seek and stream)
    if (m && (m[1] || m[2]) && !h['content-encoding']) {
      const n = body.length, a = m[1] ? +m[1] : n - +m[2], b = m[1] && m[2] ? Math.min(+m[2], n - 1) : n - 1;
      if (a > b || a >= n) { res.writeHead(416, { 'content-range': `bytes */${n}` }).end(); return; }
      h['content-range'] = `bytes ${a}-${b}/${n}`; res.writeHead(206, h).end(body.subarray(a, b + 1)); return;
    }
    res.writeHead(200, h).end(body);
  } catch { res.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
