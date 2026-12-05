import type { OnboardingDestination } from '@erp/contract';
import { findAction, grantsAction, grantsApp, type AppDef } from '../apps/registry';
import { canImport } from '../views/import/access';

const IMPORT_PATHS = {
  customer: [['ventes', 'clients'], ['contacts', 'contacts']],
  supplier: [['comptabilite', 'fournisseurs'], ['contacts', 'fournisseurs'], ['achats', 'fournisseurs']],
  item: [['ventes', 'produits'], ['inventaire', 'produits'], ['achats', 'produits']],
} as const;
const IMPORT_TARGETS = { customer: 'customers', supplier: 'suppliers', item: 'items' } as const;

export function guideDestination(
  destination: OnboardingDestination,
  apps: readonly AppDef[],
  granted: ReadonlySet<string>,
  companyId: string | undefined,
  ownerId: string | undefined,
): string | undefined {
  switch (destination) {
    case 'industry':
      return undefined; // answered on the step itself (IndustryPicker)
    case 'company':
      return companyId ? `/a/parametres/societes/${encodeURIComponent(companyId)}` : undefined;
    case 'team':
      return '/a/parametres/nouvel-utilisateur';
    case 'quote':
      return '/a/ventes/devis/new';
    case 'invoice':
      return '/a/ventes/factures';
    case 'phone':
      return ownerId ? `/a/parametres/utilisateurs/${encodeURIComponent(ownerId)}` : undefined;
    case 'customer':
    case 'supplier':
    case 'item': {
      if (!canImport(granted, IMPORT_TARGETS[destination])) return undefined;
      const alias = IMPORT_PATHS[destination].find(([app, action]) => {
        const target = findAction(apps, app, action);
        return target && grantsApp(granted, target.app) && grantsAction(granted, target.action);
      });
      return alias ? `/a/${alias.join('/')}?import=new` : undefined;
    }
  }
}
