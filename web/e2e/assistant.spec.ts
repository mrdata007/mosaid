// Floating Mosaid assistant e2e (Playwright):
//   - Logo present on app pages, absent on login/PIN and shared/shop mode
//   - 375 px phone: closed floating logo does NOT overlap the form statusbar / Save actions
//   - The open window is a SMALL non-modal floating window above the button (phone and desktop): the page
//     behind stays visible and clickable
//   - States captured (FR + AR phone, FR desktop): closed button, empty state, a question + answer with an
//     amount and a link chip, a file card, voice active in the composer (fake mic + socket)
//   - Each question carries the page (route ids of a known screen), never a title or page text
//   - RTL placement (bottom-left in Arabic, bottom-right in French)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inboxGet, inboxUpload, textChatStatus, VOICE_CHAT_NOTICE_VERSION, voiceChatStatus } from '@erp/contract';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { defaultOps, FORM_QUOTES, mockApi, signedIn, type SeenRequest } from './mock-api';

const SHOT_DIR = process.env.ASSISTANT_SHOT_DIR ?? '';
const ITEM_ID = '00000000-0000-4000-8000-000000000555';
const FILE_ID = '00000000-0000-4000-8000-000000000999';

function inboxProposed() {
  return {
    id: ITEM_ID,
    channel: 'upload' as const,
    senderId: '00000000-0000-4000-8000-000000000002',
    senderName: 'Samir',
    receivedAtLocal: '2026-11-28T10:00',
    note: null,
    class: 'supplier_invoice' as const,
    status: 'proposed' as const,
    checkReason: null,
    pages: 1,
    firstFileId: FILE_ID,
    duplicateOf: null,
    linkedType: null,
    linkedId: null,
    full: true,
    mine: true,
    partnerId: '00000000-0000-4000-8000-000000000009',
    partnerName: 'Atlas Négoce',
    matchBasis: 'ice' as const,
    readPartnerName: 'Atlas Négoce',
    reference: 'FA-2026-0012',
    totalCentimes: 120_000,
    files: [{ fileId: FILE_ID, page: 1, mime: 'application/pdf' as const }],
    decidedAtLocal: null,
    fields: null,
    external: false,
    externalSender: null,
    acceptedAtLocal: null,
    acceptedByName: null,
    hrGate: 'clear' as const,
    hrGateReason: null,
    hrDriveDocumentId: null,
  };
}

/** The demo server with the assistant's own answers (one answer per op: a queued default would answer the next call). */
function assistantOps() {
  const mine = new Set<unknown>([voiceChatStatus, textChatStatus, inboxUpload, inboxGet]);
  return [
    fixture(voiceChatStatus, {
      available: true,
      on: true,
      isOwner: true,
      monthSecondsLeft: 3600,
      daySecondsLeft: 1200,
      busy: false,
      budgetBlocked: false,
    }),
    fixture(textChatStatus, {
      available: true,
      on: true,
      allowed: true,
      budgetBlocked: false,
      inboxReaderAvailable: true,
    }),
    fixture(inboxUpload, { id: ITEM_ID }),
    fixture(inboxGet, inboxProposed()),
    ...defaultOps({ permissions: [...DEMO_PERMISSIONS, 'inbox.submit', 'inbox.view'] }).filter((e) => !mine.has(e.op)),
  ];
}

/** Text chat answer in the question's language: an amount (isolated in <bdi>) and one screen link. */
function chatAnswer(body: unknown) {
  const ar = (body as { language?: string }).language === 'ar';
  return {
    status: 200,
    body: ar
      ? { reply: 'الرصيد المتاح: 24 500,00 DH.', links: [{ label: 'فتح الفواتير', to: '/a/comptabilite/factures' }], toolCount: 1 }
      : { reply: 'Solde disponible : 24 500,00 DH.', links: [{ label: 'Ouvrir les factures', to: '/a/comptabilite/factures' }], toolCount: 1 },
  };
}

const ROUTES = {
  ...signedIn,
  'POST /v1/text-chat/message': chatAnswer,
  'POST /v1/files': { status: 200, body: { id: FILE_ID, mime: 'application/pdf', bytes: 12 } },
  'POST /v1/voice-chat/start': { status: 200, body: { sessionId: '00000000-0000-4000-8000-000000000888', ticket: 't'.repeat(40), maxSeconds: 120 } },
};

/**
 * A fake microphone (a silent oscillator stream) and a fake voice socket that answers "ready" at once, so the
 * real VoiceChatSession reaches "listening" in the built app. The voice notice is marked as already seen.
 */
async function fakeVoice(page: Page) {
  await page.addInitScript((noticeVersion: string) => {
    localStorage.setItem('mosaid.v1.voiceChat.noticeSeen', JSON.stringify(noticeVersion));
    const md = navigator.mediaDevices;
    if (md) {
      md.getUserMedia = async () => {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const dest = ctx.createMediaStreamDestination();
        osc.connect(gain).connect(dest);
        osc.start();
        return dest.stream;
      };
    }
    class FakeSocket {
      binaryType = 'arraybuffer';
      readyState = 1;
      bufferedAmount = 0;
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onclose: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      constructor() {
        setTimeout(() => {
          this.onopen?.({});
          this.onmessage?.({ data: JSON.stringify({ type: 'ready', maxSeconds: 120 }) });
        }, 30);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    Object.assign(window, { WebSocket: FakeSocket });
  }, VOICE_CHAT_NOTICE_VERSION);
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function saveShot(page: Page, name: string) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  // Let the open / message fade-in finish so the capture shows the resting state.
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(SHOT_DIR, name), fullPage: false });
}

/** The window floats over the page: a point of the page above the window is the page itself, and clickable. */
async function expectPageBehindUsable(page: Page, panel: Locator) {
  const box = (await panel.boundingBox())!;
  const probe = { x: Math.floor(box.x + box.width / 2), y: Math.max(8, Math.floor(box.y / 2)) };
  const owner = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el ? { inAssistant: Boolean(el.closest('.mo-asst-root')), pointer: getComputedStyle(el).pointerEvents } : null;
  }, probe);
  expect(owner).not.toBeNull();
  expect(owner!.inAssistant).toBe(false);
  expect(owner!.pointer).not.toBe('none');
}

const messageBodies = (seen: SeenRequest[]) =>
  seen.filter((r) => r.path === '/v1/text-chat/message').map((r) => r.body as Record<string, unknown>);

interface Words {
  input: string;
  send: string;
  question: string;
  amount: string;
  link: string;
  mic: string;
  listening: string;
  stop: string;
}

/** Empty state -> question with answer -> file card -> voice in the composer, with a shot of each. */
async function walkStates(page: Page, panel: Locator, prefix: string, w: Words) {
  await expect(panel.locator('.mo-asst-suggestion')).toHaveCount(4);
  await saveShot(page, `${prefix}-empty.png`);

  await panel.getByLabel(w.input).fill(w.question);
  await panel.getByRole('button', { name: w.send }).click();
  await expect(panel.getByText(w.amount)).toBeVisible();
  await expect(panel.locator('.mo-asst-thread bdi[dir="ltr"]').first()).toContainText(w.amount);
  await expect(panel.getByRole('link', { name: w.link })).toBeVisible();
  await saveShot(page, `${prefix}-chat.png`);

  await panel
    .locator('input[type="file"]')
    .setInputFiles({ name: 'facture-atlas.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 demo') });
  await expect(panel.locator('.mo-asst-file-card')).toContainText('Atlas Négoce');
  await expect(panel.locator('.mo-asst-file-card bdi[dir="ltr"]')).toBeVisible();
  await saveShot(page, `${prefix}-file.png`);

  await panel.getByRole('button', { name: w.mic }).click();
  await expect(panel.locator('.mo-asst-composer').getByText(w.listening)).toBeVisible();
  await expect(panel.getByRole('button', { name: w.stop })).toBeVisible();
  await saveShot(page, `${prefix}-voice.png`);
  await panel.getByRole('button', { name: w.stop }).click();
  await expect(panel.getByLabel(w.input)).toBeVisible();
}

const FR: Words = {
  input: 'Message à Mosaid',
  send: 'Envoyer',
  question: 'Quel est le solde ?',
  amount: '24 500,00 DH',
  link: 'Ouvrir les factures',
  mic: 'Parler',
  listening: 'Mosaid IA vous écoute',
  stop: 'Arrêter la conversation',
};

const AR: Words = {
  input: 'رسالة إلى مساعد',
  send: 'إرسال',
  question: 'ما هو الرصيد؟',
  amount: '24 500,00 DH',
  link: 'فتح الفواتير',
  mic: 'تحدّث',
  listening: 'مساعدك الذكي يستمع إليك',
  stop: 'إنهاء المحادثة',
};

test('375 px phone: closed logo clear of the form bar; small floating window over the page, FR & AR states and baselines', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'phone 375 px check');
  test.slow();
  await page.setViewportSize({ width: 375, height: 812 });
  await fakeVoice(page);
  const seen = await mockApi(page, { ops: assistantOps(), routes: ROUTES });

  // Form page with status bar & action buttons: the closed logo must not cover them.
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  await settle(page);
  const fab = page.locator('.mo-asst-fab');
  await expect(fab).toBeVisible();
  const fabBox = await fab.boundingBox();
  expect(fabBox).not.toBeNull();
  // Bottom-right in French LTR, lifted above bottom bar (>= 60px from bottom edge)
  expect(fabBox!.x + fabBox!.width / 2).toBeGreaterThan(375 / 2);
  expect(812 - (fabBox!.y + fabBox!.height)).toBeGreaterThanOrEqual(60);
  const statusbar = page.locator('.o-statusbar').first();
  if (await statusbar.isVisible()) {
    const sbBox = await statusbar.boundingBox();
    if (sbBox) {
      const overlaps =
        fabBox!.x < sbBox.x + sbBox.width &&
        fabBox!.x + fabBox!.width > sbBox.x &&
        fabBox!.y < sbBox.y + sbBox.height &&
        fabBox!.y + fabBox!.height > sbBox.y;
      expect(overlaps).toBe(false);
    }
  }

  // A real list page behind the window.
  await page.goto('/a/ventes/devis');
  await settle(page);
  await expect(fab).toBeVisible();
  await saveShot(page, 'phone-fr-closed.png');

  await fab.click();
  const panel = page.getByRole('dialog', { name: 'Mosaid' });
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('aria-modal', 'false');
  await expect(panel.getByLabel('Message à Mosaid')).toBeFocused();
  // Small floating window: 12 px from each side, ~60 % of the height (min 420, max 75 %), above the button.
  const box = (await panel.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(345);
  expect(box.width).toBeLessThanOrEqual(353);
  expect(box.height).toBeGreaterThanOrEqual(420);
  expect(box.height).toBeLessThanOrEqual(812 * 0.75);
  expect(box.y).toBeGreaterThan(100);
  const openFab = (await fab.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(openFab.y);
  await expectPageBehindUsable(page, panel);
  await page.waitForTimeout(300);
  await expect(page).toHaveScreenshot('assistant-empty-phone-fr.png');

  await walkStates(page, panel, 'phone-fr', FR);
  // The question carried the page (route ids only), nothing else from the screen.
  const sent = messageBodies(seen)[0]!;
  expect(sent.page).toEqual({ app: 'ventes', action: 'devis' });
  expect(Object.keys(sent).sort()).toEqual(['conversationId', 'history', 'language', 'message', 'page']);

  // Baseline: the conversation (answer + file card + voice line), composer back to text.
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot('assistant-panel-phone-fr.png');

  // Escape closes; focus goes back to the button.
  await panel.getByLabel('Message à Mosaid').focus();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(fab).toBeFocused();

  // Arabic (RTL): logo bottom-left, window mirrored.
  await page.goto('/a/ventes/devis?lang=ar');
  await settle(page);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const arFab = page.locator('.mo-asst-fab');
  await expect(arFab).toBeVisible();
  const arFabBox = await arFab.boundingBox();
  expect(arFabBox!.x + arFabBox!.width / 2).toBeLessThan(375 / 2);
  await saveShot(page, 'phone-ar-closed.png');

  await arFab.click();
  const arPanel = page.getByRole('dialog', { name: 'مساعد' });
  await expect(arPanel).toBeVisible();
  const arBox = (await arPanel.boundingBox())!;
  expect(arBox.x).toBeGreaterThanOrEqual(11);
  expect(arBox.x + arBox.width).toBeLessThanOrEqual(364);
  await walkStates(page, arPanel, 'phone-ar', AR);
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot('assistant-panel-phone-ar.png');
});

test('desktop: ~380 px floating window above the button, page behind usable; hidden on login / shared device', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop check');
  test.slow();
  await fakeVoice(page);
  await mockApi(page, { ops: assistantOps(), routes: ROUTES });

  await page.goto('/a/ventes/devis');
  await settle(page);
  const fab = page.locator('.mo-asst-fab');
  await expect(fab).toBeVisible();
  await saveShot(page, 'desktop-fr-closed.png');
  await fab.click();
  const panel = page.getByRole('dialog', { name: 'Mosaid' });
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('aria-modal', 'false');
  const box = (await panel.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(370);
  expect(box.width).toBeLessThanOrEqual(390);
  // ~560 px but never more than 70 % of the screen; anchored above the button at the bottom-end corner.
  expect(box.height).toBeLessThanOrEqual(Math.ceil(631 * 0.7) + 1);
  expect(box.height).toBeGreaterThan(380);
  const fabBox = (await fab.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(fabBox.y);
  expect(box.x + box.width).toBeGreaterThan(1280 - 40);
  await expectPageBehindUsable(page, panel);

  await walkStates(page, panel, 'desktop-fr', FR);
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot('assistant-panel-desktop-fr.png');

  // Shared device -> logo hidden
  await page.unroute('**/*');
  await mockApi(page, {
    ops: assistantOps(),
    routes: { ...signedIn, 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Poste', shared: true } } },
  });
  await page.goto('/a/ventes/devis');
  await expect(page.locator('.o-navbar')).toBeVisible();
  await expect(page.locator('.mo-asst-fab')).toHaveCount(0);

  // Login screen -> logo hidden
  await page.unroute('**/*');
  await mockApi(page, {
    ops: assistantOps(),
    routes: { 'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir' } } },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(page.locator('.mo-asst-fab')).toHaveCount(0);
});
