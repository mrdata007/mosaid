// Ali runs this ONCE on his own computer to get a YouTube refresh token.
//   YT_CLIENT_ID=... YT_CLIENT_SECRET=... node tools/shorts/get-refresh-token.mjs
// It opens the Google consent page, receives the code on http://127.0.0.1:53682 and
// prints the refresh token once. Paste it into the GitHub secret YT_REFRESH_TOKEN. Do not share it.
import http from 'node:http';
import { exec } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const { YT_CLIENT_ID: id, YT_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) {
  console.error('Set YT_CLIENT_ID and YT_CLIENT_SECRET first (see docs/marketing/SHORTS.md).');
  process.exit(1);
}
const PORT = 53682;
const redirect = `http://127.0.0.1:${PORT}`;
const state = randomBytes(16).toString('hex');
const url =
  'https://accounts.google.com/o/oauth2/v2/auth?' +
  new URLSearchParams({
    client_id: id,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/youtube.upload',
    access_type: 'offline',
    prompt: 'consent',
    state,
  });

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, redirect);
  const code = u.searchParams.get('code');
  if (!code || u.searchParams.get('state') !== state) {
    res.writeHead(400).end('Invalid request');
    return;
  }
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: id,
        client_secret: secret,
        redirect_uri: redirect,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const j = await r.json();
    if (!j.refresh_token) throw new Error(j.error_description || j.error || 'no refresh token returned');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('OK. Go back to the terminal. You can close this tab.');
    console.log('\nYT_REFRESH_TOKEN (copy it now, it is shown once):\n');
    console.log(j.refresh_token);
    console.log('');
  } catch (e) {
    res.writeHead(500).end('Failed');
    console.error('Failed:', e.message);
  }
  server.close();
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('Open this page and accept (sign in with the Mosaid YouTube account):\n\n' + url + '\n');
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
});
