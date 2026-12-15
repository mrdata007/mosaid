// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. The finished step shows as done on return.
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGuideReturn } from '../guide-return';
import { guideSteps } from '../fixtures';
import { renderAt } from './guide-return.harness';

describe('Retour aux premiers pas', () => {
  beforeEach(() => resetGuideReturn());

  it('the finished step shows as done on return, without a reload', async () => {
    const steps = guideSteps();
    const { user } = renderAt('/premiers-pas', steps);
    const team = within((await screen.findByRole('link', { name: 'Ajouter une personne' }, { timeout: 10_000 })).closest('li')!);
    expect(team.getByText('À faire')).toBeInTheDocument();
    await user.click(team.getByRole('link', { name: 'Ajouter une personne' }));
    await screen.findByTestId('guide-return', {}, { timeout: 20_000 });
    steps.find((s) => s.key === 'team')!.state = 'done'; // the person was added meanwhile
    await user.click(screen.getByRole('link', { name: 'Retour aux premiers pas' }));
    const again = within((await screen.findByRole('link', { name: 'Ajouter une personne' }, { timeout: 10_000 })).closest('li')!);
    expect(await again.findByText('Terminée')).toBeInTheDocument();
    expect(await screen.findByText(/1 étapes terminées sur 6/)).toBeInTheDocument();
  });
});
