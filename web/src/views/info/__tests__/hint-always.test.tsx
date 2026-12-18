// 2026-12-17 review rule: a warning, a consequence, a limit, a state of the record, an amount or an instruction stays
// written; only a pure explanation goes behind the "i". This walks every field of the forms that flag hintAlways and
// proves each flagged hint is drawn under its field, readable without opening anything.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { CHANTIER_FORM } from '../../../apps/chantiers/chantiers';
import { BILL_FORM } from '../../../apps/comptabilite/fournisseurs';
import { OPP_FORM } from '../../../apps/crm/opportunities';
import { ESPACE_FORM } from '../../../apps/documents/espaces';
import { EMPLOYE_FORM } from '../../../apps/employes/screens';
import { ORDRE_FORM } from '../../../apps/fabrication/ordres';
import { FICHE_FORM } from '../../../apps/fabrication/produits';
import { COMPTAGE_FORM } from '../../../apps/inventaire/comptages';
import { LIVRAISON_FORM } from '../../../apps/inventaire/livraisons';
import { TRANSFER_FORM } from '../../../apps/inventaire/transferts';
import { CONTRACT_FORM } from '../../../apps/marches/contracts';
import { COMPANY_FORM } from '../../../apps/parametres/company';
import { CLIENT_FORM } from '../../../apps/ventes/clients.form';
import { COMMANDE_FORM } from '../../../apps/ventes/commandes.form';
import { DEVIS_FORM } from '../../../apps/ventes/devis.form';
import { FACTURE_FORM } from '../../../apps/ventes/factures.form';
import { PRODUIT_FORM } from '../../../apps/ventes/produits.form';
import type { FieldDef } from '../../form/types';
import { FieldRow } from '../../form/widgets';

type AnyField = FieldDef<unknown, unknown>;

/** Every field definition inside a form definition (groups, tabs, pages), found by its shape. */
function fieldsOf(def: unknown): AnyField[] {
  const out: AnyField[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.labelKey === 'string' && typeof o.widget === 'string' && typeof o.get === 'function') out.push(o as unknown as AnyField);
    Object.values(o).forEach(walk);
  };
  walk(def);
  return out;
}

const FORMS = {
  CHANTIER_FORM, BILL_FORM, OPP_FORM, ESPACE_FORM, EMPLOYE_FORM, ORDRE_FORM, FICHE_FORM, COMPTAGE_FORM, LIVRAISON_FORM,
  TRANSFER_FORM, CONTRACT_FORM, COMPANY_FORM, CLIENT_FORM, COMMANDE_FORM, DEVIS_FORM, FACTURE_FORM, PRODUIT_FORM,
} as Record<string, unknown>;

const flagged = Object.entries(FORMS).flatMap(([form, def]) => fieldsOf(def).filter((f) => f.hintAlways === true && f.useHint).map((f) => [form, f.id, f] as const));

describe('hintAlways: the flagged hints stay written', () => {
  it('finds the flagged fields of the review list', () => {
    const ids = flagged.map(([form, id]) => `${form}.${id}`);
    for (const must of ['COMPTAGE_FORM.areaSearch', 'LIVRAISON_FORM.location', 'ESPACE_FORM.write', 'BILL_FORM.vat', 'PRODUIT_FORM.unit', 'EMPLOYE_FORM.site', 'FACTURE_FORM.customer']) {
      expect(ids).toContain(must);
    }
    expect(ids.length).toBeGreaterThanOrEqual(25);
  });

  it.each(flagged)('%s.%s: the hint is under the field, with no "i" to open', (_form, _id, field) => {
    const text = 'Texte du champ, toujours écrit.';
    // the field as drawn, with its own hint hook replaced by a fixed sentence (the hooks need the app's data)
    const def: AnyField = { ...field, get: () => null, useHint: () => text, useHidden: undefined, hidden: undefined, needs: undefined, editNeeds: undefined, useOptions: () => [], source: { useOptions: () => ({ options: [], loading: false }) }, opens: undefined };
    render(<FieldRow def={def} draft={{}} rec={null} editable={false} onChange={() => undefined} />);
    expect(screen.getByText(text).closest('.o-field__hint')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Information/ })).toBeNull();
  });
});
