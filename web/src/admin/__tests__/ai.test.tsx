// IA (slice A6): usage per company for a month with the share of the budget (80 % warns, 100 % danger), a month
// picker, the per-company detail (per task + model, per day) with the link to the company page where the switches
// and the budget are changed (slice A5 actions). Numbers only.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { pctTone } from '../ai/AiUsagePage';
import { COMPANY_ID, fail, ok, renderAdmin, sessionAs } from './kit';

const OTHER = '66666666-6666-4666-8666-666666666666';
const usageRow = (over: Record<string, unknown> = {}) => ({
  companyId: COMPANY_ID,
  companyName: 'Menuiserie Atlas',
  calls: 12,
  okCalls: 11,
  failedCalls: 1,
  inputTokens: 120_000,
  outputTokens: 8_000,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  costMicroUsd: 8_500_000,
  limitMicroUsd: 10_000_000,
  pctUsed: 85,
  ...over,
});
const USAGE = { month: '2026-11', rows: [usageRow(), usageRow({ companyId: OTHER, companyName: 'Négoce Sud', calls: 1, okCalls: 1, failedCalls: 0, costMicroUsd: 100_000, pctUsed: 1 })] };

const DETAIL = {
  month: '2026-11',
  companyId: COMPANY_ID,
  companyName: 'Menuiserie Atlas',
  limitMicroUsd: 10_000_000,
  costMicroUsd: 8_500_000,
  byTaskModel: [
    { task: 'tender_read', model: 'claude-sonnet-5-5', calls: 10, okCalls: 9, failedCalls: 1, inputTokens: 100_000, outputTokens: 6_000, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 8_000_000 },
    { task: 'tender_go', model: 'claude-haiku-5-5', calls: 2, okCalls: 2, failedCalls: 0, inputTokens: 20_000, outputTokens: 2_000, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 500_000 },
  ],
  byDay: [{ day: '2026-11-19', task: 'tender_read', model: 'claude-sonnet-5-5', calls: 10, okCalls: 9, failedCalls: 1, inputTokens: 100_000, outputTokens: 6_000, costMicroUsd: 8_000_000 }],
};

const rowOf = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

describe('usage per company', () => {
  it('one row per company: calls, ok / failed, cost, budget, share with its tone', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /ai/usage': [ok(USAGE)] }, '/ia');
    expect(await screen.findByText('Menuiserie Atlas')).toBeInTheDocument();
    const r = rowOf('Menuiserie Atlas');
    expect(r).toHaveTextContent('12');
    expect(r).toHaveTextContent(/8,50\s/);
    expect(r).toHaveTextContent(/10,00\s/);
    expect(within(r).getByText('85 %')).toHaveAttribute('data-tone', 'warning');
    expect(within(rowOf('Négoce Sud')).getByText('1 %')).toHaveAttribute('data-tone', 'neutral');
    expect(screen.getByRole('link', { name: 'Menuiserie Atlas' })).toHaveAttribute('href', `/ia/${COMPANY_ID}`);
    expect(document.body.textContent).not.toMatch(/proposal|user/i);
  });

  it('the month picker asks the server for that month; the link keeps it', async () => {
    const { user, calls } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /ai/usage': [ok(USAGE)] }, '/ia');
    await screen.findByText('Menuiserie Atlas');
    const picker = screen.getByLabelText('Mois');
    await user.clear(picker);
    await user.type(picker, '2026-10');
    await waitFor(() => expect(calls.filter((c) => c.path === '/ai/usage').at(-1)?.query.get('month')).toBe('2026-10'));
    expect(screen.getByRole('link', { name: 'Menuiserie Atlas' })).toHaveAttribute('href', `/ia/${COMPANY_ID}?mois=2026-10`);
  });

  it('empty and error states', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /ai/usage': [ok({ month: '2026-11', rows: [] })] }, '/ia');
    expect(await screen.findByText('Aucune consommation IA ce mois-ci.')).toBeInTheDocument();
  });

  it('error: message and retry', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /ai/usage': [fail(500, 'internal'), ok(USAGE)] }, '/ia');
    expect(await screen.findByText('Une erreur est survenue. Réessayez.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /réessayer/i }));
    expect(await screen.findByText('Menuiserie Atlas')).toBeInTheDocument();
  });

  it('tones: no limit neutral, 80 % warning, 100 % danger', () => {
    expect(pctTone(null)).toBe('neutral');
    expect(pctTone(79.9)).toBe('neutral');
    expect(pctTone(80)).toBe('warning');
    expect(pctTone(100)).toBe('danger');
  });
});

describe('one company', () => {
  it('spend against the budget, per task + model, per day; exploitation gets the settings link to the company page', async () => {
    renderAdmin({ 'GET /session': [sessionAs('exploitation')], [`GET /ai/usage/${COMPANY_ID}`]: [ok(DETAIL)] }, `/ia/${COMPANY_ID}?mois=2026-11`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Menuiserie Atlas' })).toBeInTheDocument();
    expect(screen.getByText('Dépensé en 2026-11').closest('.o-field')).toHaveTextContent('85 %');
    const tm = screen.getByRole('heading', { name: 'Par tâche et modèle' }).closest('section') as HTMLElement;
    expect(within(tm).getByText("Lecture d'appel d'offres").closest('tr')).toHaveTextContent('claude-sonnet-5-5');
    expect(within(tm).getByText('Avis go / no-go').closest('tr')).toHaveTextContent('claude-haiku-5-5');
    const days = screen.getByRole('heading', { name: 'Par jour' }).closest('section') as HTMLElement;
    expect(within(days).getByText('19/11/2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Configurer l'IA de l'entreprise/ })).toHaveAttribute('href', `/entreprises/${COMPANY_ID}`);
  });

  it('the month from the link is asked; lecture sees a plain link; not found is said', async () => {
    const { calls } = renderAdmin({ 'GET /session': [sessionAs('lecture')], [`GET /ai/usage/${COMPANY_ID}`]: [ok({ ...DETAIL, byTaskModel: [], byDay: [] })] }, `/ia/${COMPANY_ID}?mois=2026-10`);
    expect(await screen.findAllByText('Aucun appel ce mois-ci.')).toHaveLength(2);
    expect(calls.find((c) => c.path === `/ai/usage/${COMPANY_ID}`)?.query.get('month')).toBe('2026-10');
    expect(screen.getByRole('link', { name: "Fiche de l'entreprise" })).toBeInTheDocument();
  });

  it('unknown company: not found', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], [`GET /ai/usage/${COMPANY_ID}`]: [fail(404, 'not_found')] }, `/ia/${COMPANY_ID}`);
    expect(await screen.findByText('Introuvable.')).toBeInTheDocument();
  });
});
