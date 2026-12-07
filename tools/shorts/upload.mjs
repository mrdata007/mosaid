// Uploads tools/shorts video to YouTube (Data API v3, resumable upload). Node 20, no deps.
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, TITLE, CAPTION, VIDEO_PATH
// Prints only the video id. Never prints tokens.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

export function buildTitle(title) {
  const suffix = ' #Shorts';
  const clean = String(title).replace(/\s+/g, ' ').trim();
  const room = 100 - suffix.length;
  const base = clean.length > room ? clean.slice(0, room - 1).trimEnd() + '…' : clean;
  return base + suffix;
}

export function buildMetadata(title, caption) {
  const text = String(caption || '').trim().slice(0, 1000);
  return {
    snippet: {
      title: buildTitle(title),
      description: (text ? text : '') + '\n\nEssai gratuit : https://mosaid.ma',
      categoryId: '28',
      defaultLanguage: 'fr',
      defaultAudioLanguage: 'fr',
    },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
  };
}

export function buildTokenRequest(env) {
  return {
    url: TOKEN_URL,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.YT_CLIENT_ID,
        client_secret: env.YT_CLIENT_SECRET,
        refresh_token: env.YT_REFRESH_TOKEN,
        grant_type: 'refresh_token',
      }).toString(),
    },
  };
}

export async function upload({ env, video, fetchFn = fetch }) {
  for (const k of ['YT_CLIENT_ID', 'YT_CLIENT_SECRET', 'YT_REFRESH_TOKEN', 'TITLE']) {
    if (!env[k]) throw new Error(`missing env ${k}`);
  }
  const tr = buildTokenRequest(env);
  const tokRes = await fetchFn(tr.url, tr.init);
  if (!tokRes.ok) throw new Error(`token exchange failed (HTTP ${tokRes.status})`);
  const { access_token: accessToken } = await tokRes.json();
  if (!accessToken) throw new Error('token exchange returned no access token');

  const meta = buildMetadata(env.TITLE, env.CAPTION);
  const initRes = await fetchFn(UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(video.length),
    },
    body: JSON.stringify(meta),
  });
  if (!initRes.ok) throw new Error(`upload init failed (HTTP ${initRes.status}): ${await safeBody(initRes)}`);
  const location = initRes.headers.get('location');
  if (!location) throw new Error('upload init returned no session URL');

  const putRes = await fetchFn(location, {
    method: 'PUT',
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(video.length) },
    body: video,
  });
  if (!putRes.ok) throw new Error(`upload failed (HTTP ${putRes.status}): ${await safeBody(putRes)}`);
  const out = await putRes.json();
  if (!out.id) throw new Error('upload finished but no video id returned');
  return out.id;
}

async function safeBody(res) {
  try {
    const j = await res.json();
    return j?.error?.message || j?.error?.errors?.[0]?.reason || 'no detail';
  } catch {
    return 'no detail';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const video = await readFile(process.env.VIDEO_PATH || 'short-out/short.mp4');
    const id = await upload({ env: process.env, video });
    console.log(`uploaded video id: ${id}`);
  } catch (e) {
    console.error(`upload error: ${e.message}`);
    process.exit(1);
  }
}
