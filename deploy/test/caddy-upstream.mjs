// Stand-in for the API (8080) and the admin program (8081) in deploy/test/caddy-admin.sh: answers every
// request with what it received (port, url, headers, the address that connected), and a Cache-Control
// Caddy must replace with no-store on the admin site. Reads nothing, keeps nothing.
import { createServer } from 'node:http';

for (const port of [8080, 8081]) {
  createServer((req, res) => {
    const body = JSON.stringify({ upstream: port, url: req.url, headers: req.headers, from: req.socket.remoteAddress });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' });
    res.end(body);
  }).listen(port, '0.0.0.0');
}
console.log('upstream ready');
