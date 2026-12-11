// UI sweep C (F011): the list of calculations has a « Nouveau » in its control panel, like every list; it opens the same
// model choice as the big « Nouveau calcul » button (the page hands the home a signal).
import { calcHome } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/calc';
import { Home as CalcHome } from '../page';

const reads = new Map<string, unknown>();
vi.mock('../../../api/query', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/query')>();
  return {
    ...real,
    useApiClient: () => ({ callOp: vi.fn() }),
    useOp: (op: { name: string }) => {
      const data = reads.get(op.name);
      return { data, isPending: data === undefined, isError: false, error: null, refetch: vi.fn() };
    },
  };
});

afterEach(cleanup);

function tree(openSignal: number) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CalcHome openSignal={openSignal} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const client = new QueryClient();

function home(openSignal: number) {
  reads.set(calcHome.name, {
    orderedBy: 'none',
    recent: [],
    templates: [{ id: 'f0000000-0000-4000-8000-000000000001', key: 'libre', version: 1, name: { fr: 'Calcul libre', ar: 'حساب حر' }, description: null, picture: 'libre', industries: ['commun'], shipped: true, rank: 'free' }],
  });
  return render(tree(openSignal));
}

describe('Calculateur home: the « Nouveau » signal', () => {
  it('shows no model choice until asked', async () => {
    await setLanguage('fr');
    home(0);
    expect(screen.queryByRole('heading', { name: 'Choisissez un modèle' })).toBeNull();
  });
  it('opens the model choice when the control panel button was pressed', async () => {
    await setLanguage('fr');
    const r = home(0);
    r.rerender(tree(1));
    expect(await screen.findByRole('heading', { name: 'Choisissez un modèle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Calcul libre/ })).toBeTruthy();
  });
});
