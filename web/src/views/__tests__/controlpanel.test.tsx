import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ControlPanel } from '../ControlPanel';

const zones = () => [...document.querySelector('.o-cp')!.children].map((e) => `${e.className}:${e.textContent}`);
const page = () => render(<ControlPanel start="Titre" middle="Recherche" create={<button type="button">Nouveau</button>} />);

describe('ControlPanel', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('puts Nouveau last on a computer, so it is read and tabbed where it is seen', () => {
    page();
    expect(zones()).toEqual(['o-cp__start:Titre', 'o-cp__middle:Recherche', 'o-cp__end:', 'o-cp__actions:Nouveau']);
  });

  it('keeps Nouveau first in the replica', () => {
    vi.stubEnv('VITE_REPLICA', '1');
    page();
    expect(zones()).toEqual(['o-cp__start:NouveauTitre', 'o-cp__middle:Recherche', 'o-cp__end:']);
  });
});
