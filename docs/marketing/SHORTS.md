# YouTube Shorts pipeline

Free and automatic. One GitHub Actions run turns a title + a Mosaid screenshot into a 20 s vertical video (1080x1920, indigo, title on top, slow zoom on the screenshot, white wordmark at the bottom, last 3 s "Essai gratuit 30 jours · mosaid.ma", no music) and uploads it to YouTube.

Files: `.github/workflows/shorts.yml`, `tools/shorts/render.sh`, `tools/shorts/upload.mjs`, `tools/shorts/get-refresh-token.mjs`.

## Dry run (works today)
Without the 3 YouTube secrets the workflow still builds the video and keeps it as an artifact for 7 days (Actions run page, "Artifacts"). The last step prints `dry run: no YouTube secrets` and the run is green. Nothing is published.

## Run it by hand
GitHub, Actions, "YouTube Short", Run workflow. Fields: `title` (max 95), `feature` (tva, marches, stock, pointage, tresorerie, mobile), `caption` (max 1000), `lang` (fr).

CLI:
```
gh workflow run shorts.yml --ref main -f title="Votre titre" -f feature=tva -f caption="Texte"
```

## Run it from n8n (GitHub API)
`POST https://api.github.com/repos/mrdata007/mosaid/actions/workflows/shorts.yml/dispatches`

Headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`

Body:
```json
{ "ref": "main", "inputs": { "title": "...", "feature": "tva", "caption": "...", "lang": "fr" } }
```
Answer is `204 No Content`. The token must be a fine-grained token on this repo with "Actions: Read and write" only.

## One-time YouTube setup (Ali)
1. Create the YouTube channel on a Brand Account named Mosaid.
2. Google Cloud console: new project "Mosaid Shorts". APIs and services, Library, enable "YouTube Data API v3".
3. OAuth consent screen: user type External, app name Mosaid, add yourself as Test user (or publish the app). Add scope `https://www.googleapis.com/auth/youtube.upload`.
4. Credentials, Create credentials, OAuth client ID, type "Desktop app". Copy the client id and secret.
5. On your own computer, in the repo folder:
   ```
   YT_CLIENT_ID=... YT_CLIENT_SECRET=... node tools/shorts/get-refresh-token.mjs
   ```
   (PowerShell: `$env:YT_CLIENT_ID="..."; $env:YT_CLIENT_SECRET="..."; node tools/shorts/get-refresh-token.mjs`.) A Google page opens: choose the Mosaid brand channel and accept. The refresh token is printed once in the terminal.
6. GitHub repo, Settings, Secrets and variables, Actions: add `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN`.

From the next run the video is uploaded as public, title `<title> #Shorts`, description = caption + "Essai gratuit : https://mosaid.ma", category 28, language fr, not made for kids. The log prints only the video id.

## Limits, honestly
- Quota: an upload costs about 1,600 units of the default 10,000 per day. One a day is fine, about 6 a day is the ceiling.
- Videos uploaded through the API by an app that Google has not yet audited and verified are locked to private. The video is on the channel but only you see it, and you must set it public by hand in YouTube Studio. To lift this, submit the app for the YouTube API compliance audit. Until then expect private uploads.
- A "Testing" consent screen makes the refresh token expire after 7 days. Publish the app (In production) to get a long-lived token; for the sensitive upload scope Google may show an "unverified app" warning, which you can click through as owner.
- Title is cut at 100 chars including " #Shorts".
- French only for now (Arabic text needs a different font and shaping).
