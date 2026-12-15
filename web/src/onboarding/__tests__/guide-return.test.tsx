// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. The marker rules (pure); the bar on the
// real routes is in guide-return-*.test.tsx (one render per file) and e2e/guide-return.spec.ts (every step link).
import { describe, expect, it } from 'vitest';
import {
  clearGuideReturn, guideReturnState, guideScopes, inGuideScope, markGuideReturn, readGuideReturn, readGuideScroll, resetGuideReturn, saveGuideScroll,
} from '../guide-return';

describe('guide return marker (pure)', () => {
  it('scopes a step to its /a/<app>/<action>, without query, plus its extras', () => {
    expect(guideScopes('company', '/a/parametres/societes/abc')).toEqual(['/a/parametres/societes']);
    expect(guideScopes('customer', '/a/ventes/clients?import=new')).toEqual(['/a/ventes/clients']);
    expect(guideScopes('quote', '/a/ventes/devis/new')).toEqual(['/a/ventes/devis']);
    expect(guideScopes('team', '/a/parametres/nouvel-utilisateur')).toEqual(['/a/parametres/nouvel-utilisateur', '/a/parametres/utilisateurs']);
    expect(guideScopes('phone', '/a/parametres/utilisateurs/u1')).toEqual(['/a/parametres/utilisateurs']);
  });
  it('matches the scope and what lies under it, never a look-alike prefix', () => {
    const scopes = ['/a/ventes/devis'];
    expect(inGuideScope('/a/ventes/devis', scopes)).toBe(true);
    expect(inGuideScope('/a/ventes/devis/new', scopes)).toBe(true);
    expect(inGuideScope('/a/ventes/devis/123/apercu', scopes)).toBe(true);
    expect(inGuideScope('/a/ventes/devis-archive', scopes)).toBe(false);
    expect(inGuideScope('/a/ventes/factures', scopes)).toBe(false);
  });
  it('shows on the step, clears elsewhere and on the guide itself, nothing without a marker', () => {
    const mark = { scopes: ['/a/parametres/societes'] };
    expect(guideReturnState('/a/parametres/societes/x', mark)).toBe('show');
    expect(guideReturnState('/a/ventes/devis', mark)).toBe('clear');
    expect(guideReturnState('/premiers-pas', mark)).toBe('clear');
    expect(guideReturnState('/a/parametres/societes/x', null)).toBe('none');
  });
  it('keeps the marker for this page load only, never a foreign scope, and clears', () => {
    resetGuideReturn();
    expect(readGuideReturn()).toBeNull();
    markGuideReturn({ scopes: ['/a/ventes/devis'] });
    expect(readGuideReturn()).toEqual({ scopes: ['/a/ventes/devis'] });
    markGuideReturn({ scopes: ['https://evil.example/'] });
    expect(readGuideReturn()).toBeNull();
    markGuideReturn({ scopes: ['/a/ventes/devis'] });
    clearGuideReturn();
    expect(readGuideReturn()).toBeNull();
  });
  it('keeps the guide scroll as a whole positive number', () => {
    resetGuideReturn();
    expect(readGuideScroll()).toBe(0);
    saveGuideScroll(240.6);
    expect(readGuideScroll()).toBe(241);
    saveGuideScroll(-5);
    expect(readGuideScroll()).toBe(0);
  });
});
