// Paie (payroll C5, spec docs/superpowers/specs/2026-11-30-payroll-architecture.md §7): the month's pay runs, phone
// width first. Only with payroll.view (owner and RH; me.permissions drops every payroll code while the company
// switch is off, so the tile goes with it). One screen, its own lazy chunk: the month list, a run's three steps,
// a person's card. Pay data is never sent to the assistant (assistant/page-context.ts).
import type { AppDef } from '../registry';

export const PAIE: AppDef = {
  id: 'paie',
  nameKey: 'paie:app',
  icon: 'documents',
  hue: 'violet',
  needs: ['payroll.view'],
  menu: [
    { id: 'mois', labelKey: 'paie:menu.mois', action: 'mois' },
    { id: 'reglages', labelKey: 'paie:menu.reglages', action: 'reglages' },
    // W4-4: people who are not staff, paid once (flat IR withholding)
    { id: 'occasionnels', labelKey: 'paie:menu.occasionnels', action: 'occasionnels' },
    // 1120: the month's CNSS declaration file (préétabli in, BDS out)
    { id: 'cnss', labelKey: 'paie:menu.cnss', action: 'cnss' },
    // C11: the annual salary declaration (DGI état 9421, file for Simpl-IR); payroll.declare (owner, rh)
    { id: 'declaration', labelKey: 'paie:menu.declaration', action: 'declaration' },
    // 1177-1179: the opening year to date of a mid-year start (reprise des cumuls); entering needs payroll.prepare
    { id: 'reprise', labelKey: 'paie:menu.reprise', action: 'reprise' },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    mois: { titleKey: 'paie:menu.mois', needs: ['payroll.view'], views: [] },
    // 0974: the CIMR contract (product and rates) and the rubrics read-only; the save needs payroll.prepare.
    reglages: { titleKey: 'paie:menu.reglages', needs: ['payroll.view'], views: [] },
    occasionnels: { titleKey: 'paie:menu.occasionnels', needs: ['payroll.view'], views: [] },
    cnss: { titleKey: 'paie:menu.cnss', needs: ['payroll.view'], views: [] },
    declaration: { titleKey: 'paie:menu.declaration', needs: ['payroll.declare'], views: [] },
    reprise: { titleKey: 'paie:menu.reprise', needs: ['payroll.view'], views: [] },
  },
};
