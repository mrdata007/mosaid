// Playwright runs every case on desktop and phone. The built panel consumes the real
// SSE wire format. Both the underlying app and all decision endpoints use invented data.
import { AgentPreview, agentThreadsList, textChatStatus } from '@erp/contract';
import { expect, test, type Locator } from '@playwright/test';
import { fixture } from '../src/api/transport';
import { defaultOps, FORM_QUOTES, mockApi, signedIn } from './mock-api';

const threadId = '00000000-0000-4000-8000-000000000711';
const actionId = '00000000-0000-4000-8000-000000000712';
const customerId = '00000000-0000-4000-8000-000000000713';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const actionPath = `/v1/agent/actions/${actionId}`;
const quotePath = `/a/ventes/devis/${FORM_QUOTES.draft}`;
const words = {
  fr: {
    message: 'Prépare un devis pour Atlas avec 2 S1',
    title: 'Créer un devis en brouillon',
    line: 'Ligne 1',
    amount: 'Total TTC',
    record: 'Devis en brouillon',
    approve: 'Action effectuée',
    reject: 'Proposition refusée',
  },
  ar: {
    message: 'أنشئ عرض سعر لأطلس فيه 2 من S1',
    title: 'إنشاء مسودة عرض سعر',
    line: 'البند 1',
    amount: 'المجموع شامل الضريبة',
    record: 'مسودة عرض السعر',
    approve: 'تم تنفيذ الإجراء',
    reject: 'تم رفض الاقتراح',
  },
};

function stream(language: keyof typeof words) {
  const w = words[language];
  const preview = AgentPreview.parse({
    title: w.title,
    summary: [language === 'fr' ? 'Atlas' : 'أطلس'],
    diff: [{ field: 'line_1', label: w.line, before: null, after: 'S1 × 2' }],
    amounts: [{ label: w.amount, centimes: 123456, currency: 'MAD' }],
    records: [{ type: 'quote', id: null, label: w.record, route: '/a/ventes/devis', change: 'create' }],
    needsPin: false, reversible: true,
  });
  const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const status = (state: string) => event('status', { threadId, state });
  return [
    status('received'), status('routed'), status('planning'), status('tool_read'),
    event('citation', {
      tool: 'erp.resolve_customer',
      rows: [{ customerId, route: `/a/ventes/clients/${customerId}` }],
      recordRefs: [{ type: 'customer', id: customerId }],
    }),
    status('proposing'),
    event('proposal', { id: actionId, preview }),
    status('awaiting_approval'),
    event('result', { threadId, state: 'awaiting_approval', code: 'approval_required' }),
  ].join('');
}

async function expectFits(panel: Locator) {
  // A card can scroll vertically on a small screen. Text and controls must fit inline.
  await expect.poll(() => panel.evaluate(root => {
    const bounds = root.getBoundingClientRect();
    const elements = [root, ...root.querySelectorAll('[data-testid="agent-turn"], [data-testid="agent-proposal"]')];
    return bounds.left >= -1 && bounds.right <= window.innerWidth + 1 &&
      elements.every(el => el.scrollWidth <= el.clientWidth + 1);
  })).toBe(true);
}

for (const language of ['fr', 'ar'] as const) {
  for (const decision of ['approve', 'reject'] as const) {
    test(`Mosaid IA ${language} displays the proposed quote before ${decision}`, async ({ page }) => {
      const w = words[language];
      const ops = [
        fixture(agentThreadsList, []),
        fixture(textChatStatus, { available: true, on: true, allowed: true, budgetBlocked: false, inboxReaderAvailable: true }),
        ...defaultOps().filter(entry => entry.op !== textChatStatus && entry.op !== agentThreadsList),
      ];
      const seen = await mockApi(page, {
        ops,
        routes: {
          ...signedIn,
          [`POST ${actionPath}/approve`]: { status: 200, body: { state: 'executed', resultRefs: [{ type: 'quote', id: FORM_QUOTES.draft }] } },
          [`POST ${actionPath}/reject`]: { status: 200, body: { state: 'rejected', resultRefs: [] } },
        },
      });
      const messages: unknown[] = [];
      await page.route('**/v1/agent/message', async route => {
        const req = route.request();
        expect(req.method()).toBe('POST');
        expect(req.headers()['x-mosaid-web']).toBe('1');
        messages.push(req.postDataJSON());
        await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: stream(language) });
      });
      const decisions = () => seen.filter(r => r.path.startsWith('/v1/agent/actions/'));
      const createdLink = `a[href="${quotePath}"]`;
      await page.goto(`/a/ventes/devis?lang=${language}`);
      await expect(page.locator('html')).toHaveAttribute('dir', language === 'fr' ? 'ltr' : 'rtl');
      await page.locator('.design-header .o-assistant-shortcut').click();
      const panel = page.getByRole('dialog', { name: 'Mosaid IA' });
      await expect(panel.getByTestId('agent-message')).toBeHidden();
      await panel.getByTestId('agent-mode').click();
      await panel.getByTestId('agent-message').fill(w.message);
      await panel.getByTestId('agent-send').click();

      const turn = panel.getByTestId('agent-turn');
      await expect(turn).toHaveAttribute('data-thread-id', threadId);
      const card = turn.getByTestId('agent-proposal');
      await expect(turn.locator(`a[href="/a/ventes/clients/${customerId}"]`)).toBeVisible();
      await expect(card.getByRole('heading', { name: w.title })).toBeVisible();
      await expect(card.getByText('S1 × 2')).toBeVisible();
      const amount = card.locator('bdi[dir="ltr"]').filter({ hasText: '1 234,56 DH' });
      await amount.scrollIntoViewIfNeeded();
      await expect(amount).toBeInViewport();
      await expect(card.getByTestId('agent-approve')).toBeEnabled();
      await expect(card.getByTestId('agent-reject')).toBeEnabled();
      await expect(turn.locator(createdLink)).toHaveCount(0);
      await expectFits(panel);
      expect(messages).toEqual([{
        agentVersion: 1, messageId: expect.stringMatching(uuid), language, message: w.message,
        page: { app: 'ventes', action: 'devis' },
      }]);
      expect(decisions()).toEqual([]);

      await card.getByTestId(`agent-${decision}`).click();
      const result = turn.getByTestId('agent-decision-status');
      await expect(result).toHaveAttribute('data-state', decision === 'approve' ? 'executed' : 'rejected');
      await expect(result).toContainText(w[decision]);
      await expect(card.getByTestId('agent-approve')).toHaveCount(0);
      await expect(card.getByTestId('agent-reject')).toHaveCount(0);
      await expect(turn).toHaveAttribute('data-thread-id', threadId);
      if (decision === 'approve') await expect(turn.locator(createdLink)).toBeVisible();
      else await expect(turn.locator(createdLink)).toHaveCount(0);
      await expectFits(panel);
      expect(decisions()).toEqual([{
        method: 'POST', path: `${actionPath}/${decision}`, webHeader: '1',
        body: { agentVersion: 1, clientEventId: expect.stringMatching(uuid) },
      }]);
      expect(seen.some(r => ['/v1/op/quotes.create', '/v1/op/agent.action_decide', '/v1/text-chat/message'].includes(r.path))).toBe(false);
      expect(messages).toHaveLength(1);
    });
  }
}
