import { PHOTO_PLACEHOLDER_WEB } from '@erp/contract';
import type { Db } from '../../../../db/src/db.js';
import { approve, id, type Team } from './company.js';
import { articles, contact, partnerName, profiles, type Trade } from './profiles.js';

export async function seedCatalog(db: Db, team: Team, trade: Trade) {
  const { customers, suppliers } = profiles[trade];
  async function partners(kind: 'customer' | 'supplier', count: number) {
    const entries = Array.from({ length: count }, (_, i) => {
      const { email, ...legal } = contact(trade, (kind === 'supplier' ? 801 : 1) + i);
      const name = partnerName(trade, kind, i);
      return { name, email, legal: { ...legal, legal_name: name, is_company: trade !== 'shop' || kind === 'supplier',
        payment_terms_days: trade === 'shop' && kind === 'customer' ? 0 : 30 } };
    });
    // Apply the same guarded single-record functions in one round trip for the larger catalogues.
    const create = kind === 'customer' ? 'app.create_customer' : 'app.create_supplier';
    const rows = await db.query<{ id: string }>(`SELECT ${create}(p->>'name', $2, p->'legal') AS id
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(p, n) ORDER BY n`, [JSON.stringify(entries), PHOTO_PLACEHOLDER_WEB]);
    const ids = rows.map(r => r.id);
    if (kind === 'customer') {
      await db.query(`SELECT app.set_customer_mail(c, email, 'fr', true)
        FROM unnest($1::uuid[], $2::text[]) AS r(c, email)`, [ids, entries.map(p => p.email)]);
    }
    return ids;
  }
  const customerIds = await partners('customer', customers);
  const supplierIds = await partners('supplier', suppliers);
  const checks = await db.query<{ id: string }>(`SELECT id FROM public.text_checks
    WHERE company_id = app.current_company_id() AND status = 'waiting' AND subject_type IN ('company_legal','customer','supplier')`);
  await approve(db, team, checks.map(r => r.id));

  const unit = trade === 'services'
    ? null
    : (await db.query<{ id: string }>(
        `SELECT id::text AS id FROM public.units WHERE company_id = app.current_company_id() AND code = 'pièce'`,
      ))[0]?.id ?? await id(db, `SELECT app.save_unit('{"code":"pièce"}') AS id`);
  const specs = articles(trade);
  const rows = await db.query<{ id: string }>(`SELECT app.save_item(p) AS id
    FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(p,n) ORDER BY n`, [JSON.stringify(specs.map((a, i) => ({
    code: `TEST-${String(i + 1).padStart(4, '0')}`, name: a.name, category: a.category, base_unit_id: unit,
    item_type: 'stockable', tracks_batches: a.tracksLots ?? false, invoice_policy: 'delivery',
    sale_price_centimes: a.price, sale_vat_rate_bp: 2000,
  })))]);
  const items = rows.map((r, i) => ({ ...specs[i]!, id: r.id }));
  if (trade === 'wholesaler') {
    const lists: string[] = [];
    for (const [i, name] of ['Revendeurs', 'Demi-gros'].entries()) {
      const list = await id(db, 'SELECT app.save_price_list($1::jsonb) AS id', [JSON.stringify({ name })]);
      await db.query('SELECT app.save_price_list_rule($1)', [
        JSON.stringify({ price_list_id: list, discount_bp: i === 0 ? 1200 : 600 }),
      ]);
      lists.push(list);
    }
    await db.query(`SELECT app.set_customer_salesperson(c, rep), app.set_customer_price_list(c, list)
      FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS r(c, rep, list)`, [customerIds,
      customerIds.map((_, i) => team.reps[i % team.reps.length]), customerIds.map((_, i) => lists[i % lists.length])]);
  }
  return { customerIds, supplierIds, items, unit };
}

export type Catalog = Awaited<ReturnType<typeof seedCatalog>>;
