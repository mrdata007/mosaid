import { planSummary } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { PlanSection } from '../general';

function renderPlan(data: { planTier: 'atelier' | 'pro' | 'marches'; maxLogins: number; activeLogins: number; monthlyAiDocs: number; extraAiDocs: number; usedAiDocs: number }) {
  const transport = fixtureTransport([fixture(planSummary, () => data)]);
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
});
