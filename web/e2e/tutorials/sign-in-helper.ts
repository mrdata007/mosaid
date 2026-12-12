// Run ONCE by a human: opens app.mosaid.ma in a visible Chrome, waits while YOU sign in (PIN typed by you),
// then saves the session so the tutorial scripts can reuse it without ever seeing a password or PIN.
//   npx tsx e2e/tutorials/sign-in-helper.ts            (from web/)
// Output: C:\dev\mosaid-tutorials\live-session.json (override: STORAGE_STATE_OUT). Keep that file private, do not commit it.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const URL = process.env.BASE_URL ?? 'https://app.mosaid.ma';
const OUT = process.env.STORAGE_STATE_OUT ?? 'C:\\dev\\mosaid-tutorials\\live-session.json';

const browser = await chromium.launch({ channel: 'chrome', headless: false });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'fr-FR' });
const page = await ctx.newPage();
await page.goto(URL);
console.log('Connectez-vous dans la fenêtre (code PIN), puis attendez : la session est enregistrée dès que vous êtes dans l’application.');
await page.waitForURL(/\/a\//, { timeout: 10 * 60_000 });
await page.waitForTimeout(2000);
mkdirSync(dirname(OUT), { recursive: true });
await ctx.storageState({ path: OUT });
console.log('Session enregistrée :', OUT);
await browser.close();
