import { planSummary, textChatStatus } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import { PlanSection } from '../general';

type Usage = { usedPercent: number; level: 'ok' | 'near' | 'exhausted'; resetsOn: string };

function iaStatus(usage: Usage | undefined, over: { on?: boolean; budgetBlocked?: boolean } = {}): FixtureEntry {
  return fixture(textChatStatus, {
    available: true,
    on: over.on ?? true,
    allowed: true,
    budgetBlocked: over.budgetBlocked ?? false,
    inboxReaderAvailable: true,
    ...(usage ? { usage } : {}),
  });
}

function renderPlan(
  data: { planTier: 'atelier' | 'pro' | 'marches'; maxLogins: number; activeLogins: number; monthlyAiDocs: number; extraAiDocs: number; usedAiDocs: number },
  extra: FixtureEntry[] = [],
) {
  const transport = fixtureTransport([fixture(planSummary, () => data), ...extra]);
  const client = createClient(transport);
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <ApiProvider client={client}>
          <PlanSection />
        </ApiProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Paramètres PlanSection', () => {
  it('displays current plan, logins used/limit, AI docs used/quota, and a mailto link with no payment button', async () => {
    renderPlan({ planTier: 'atelier', maxLogins: 5, activeLogins: 3, monthlyAiDocs: 100, extraAiDocs: 100, usedAiDocs: 47 });
    expect(await screen.findByText('Formule Atelier')).toBeInTheDocument();
    expect(screen.getByText('3 / 5 connexions utilisées')).toBeInTheDocument();
    expect(screen.getByText(/47 \/ 200 documents IA lus ce mois-ci/)).toBeInTheDocument();
    expect(screen.getByText(/dont \+100 documents en plus ce mois-ci/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Changer de formule' });
    expect(link.getAttribute('href')).toMatch(/^mailto:contact@mosaid\.ma/);
  });

  it('1521: AI documents as a bar (percent of the quota, reset day) next to the count', async () => {
    renderPlan({ planTier: 'atelier', maxLogins: 5, activeLogins: 3, monthlyAiDocs: 100, extraAiDocs: 100, usedAiDocs: 47 });
    const bar = await screen.findByRole('progressbar', { name: 'Documents IA ce mois-ci' });
    expect(bar).toHaveAttribute('aria-valuenow', '23');
    expect(screen.getByText(/^23 % utilisé\. Remise à zéro le \d{2}\/\d{2}\/\d{4}\.$/)).toBeInTheDocument();
  });

  it('1521: AI documents near and full', async () => {
    const { unmount } = renderPlan({ planTier: 'pro', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 85 });
    expect(await screen.findByText(/^À 100 %, la lecture de documents IA s'arrête jusqu'au/)).toBeInTheDocument();
    unmount();
    renderPlan({ planTier: 'pro', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 100 });
    const bar = await screen.findByRole('progressbar', { name: 'Documents IA ce mois-ci' });
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText(/^Documents IA du mois épuisés\./)).toBeInTheDocument();
  });

  it('1521: no AI documents bar when the plan has no AI documents', async () => {
    renderPlan({ planTier: 'atelier', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 0, extraAiDocs: 0, usedAiDocs: 0 });
    await screen.findByText('Formule Atelier');
    expect(screen.queryByRole('progressbar', { name: 'Documents IA ce mois-ci' })).toBeNull();
  });

  it('1521: Mosaid IA bar from text_chat.status (percent and reset day from the server)', async () => {
    renderPlan({ planTier: 'pro', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 10 }, [
      iaStatus({ usedPercent: 81, level: 'near', resetsOn: '2027-01-01' }),
    ]);
    const bar = await screen.findByRole('progressbar', { name: 'Mosaid IA ce mois-ci' });
    expect(bar).toHaveAttribute('aria-valuenow', '81');
    const meter = bar.closest('.mo-usage') as HTMLElement;
    expect(meter).toHaveAttribute('data-level', 'near');
    expect(within(meter).getByText('Mosaid IA ce mois-ci : 81 % utilisé. Remise à zéro le 01/01/2027.')).toBeInTheDocument();
    expect(within(meter).getByText("À 100 %, Mosaid IA s'arrête jusqu'au 01/01/2027.")).toBeInTheDocument();
  });

  it('1521: Mosaid IA reads 100 % as soon as the next question cannot fit (budgetBlocked)', async () => {
    renderPlan({ planTier: 'pro', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 10 }, [
      iaStatus({ usedPercent: 96, level: 'near', resetsOn: '2027-01-01' }, { budgetBlocked: true }),
    ]);
    const bar = await screen.findByRole('progressbar', { name: 'Mosaid IA ce mois-ci' });
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText('Budget Mosaid IA du mois atteint. Remise à zéro le 01/01/2027.')).toBeInTheDocument();
  });

  it('1521: no Mosaid IA bar when it is off, when the server sends no share, or when status fails', async () => {
    const data = { planTier: 'pro' as const, maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 10 };
    const a = renderPlan(data, [iaStatus({ usedPercent: 10, level: 'ok', resetsOn: '2027-01-01' }, { on: false })]);
    await screen.findByRole('progressbar', { name: 'Documents IA ce mois-ci' });
    expect(screen.queryByRole('progressbar', { name: 'Mosaid IA ce mois-ci' })).toBeNull();
    a.unmount();
    const b = renderPlan(data, [iaStatus(undefined)]);
    await screen.findByRole('progressbar', { name: 'Documents IA ce mois-ci' });
    expect(screen.queryByRole('progressbar', { name: 'Mosaid IA ce mois-ci' })).toBeNull();
    b.unmount();
    renderPlan(data);
    await screen.findByRole('progressbar', { name: 'Documents IA ce mois-ci' });
    expect(screen.queryByRole('progressbar', { name: 'Mosaid IA ce mois-ci' })).toBeNull();
  });

  it('1521: asks text_chat.status for the share (withUsage: true)', async () => {
    const inputs: unknown[] = [];
    renderPlan({ planTier: 'pro', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 10 }, [
      fixture(textChatStatus, (input) => {
        inputs.push(input);
        return { available: true, on: true, allowed: true, budgetBlocked: false, inboxReaderAvailable: true, usage: { usedPercent: 5, level: 'ok' as const, resetsOn: '2027-01-01' } };
      }),
    ]);
    await screen.findByRole('progressbar', { name: 'Mosaid IA ce mois-ci' });
    expect(inputs).toEqual([{ withUsage: true }]);
  });

  it('1521 AR: Arabic lines with Western digits', async () => {
    await setLanguage('ar', document, '');
    try {
      renderPlan({ planTier: 'pro', maxLogins: 5, activeLogins: 1, monthlyAiDocs: 100, extraAiDocs: 0, usedAiDocs: 10 }, [
        iaStatus({ usedPercent: 42, level: 'ok', resetsOn: '2027-01-01' }),
      ]);
      const bar = await screen.findByRole('progressbar', { name: 'Mosaid IA هذا الشهر' });
      const line = within(bar.closest('.mo-usage') as HTMLElement).getByText(/مستعمل/);
      expect(line.textContent).toContain('\u206642 %\u2069');
      expect(line.textContent).not.toMatch(/[\u0660-\u0669]/);
    } finally {
      await setLanguage('fr', document, '');
    }
  });
});
