-- 0778: Block C6 — backfill item_catalog_costs from Odoo product import_refs.data->>'cost_centimes'.
-- Insert only (never overwrites existing catalogue costs), strictly positive costs within the column CHECK.

INSERT INTO public.item_catalog_costs (company_id, item_id, cost_centimes)
SELECT DISTINCT ON (r.company_id, r.target_id)
       r.company_id,
       r.target_id,
       round((r.data ->> 'cost_centimes')::numeric)::bigint
  FROM public.import_refs r
  JOIN public.items i ON i.company_id = r.company_id AND i.id = r.target_id
 WHERE r.entity = 'product'
   AND jsonb_typeof(r.data -> 'cost_centimes') = 'number'
   AND round((r.data ->> 'cost_centimes')::numeric) > 0
   AND round((r.data ->> 'cost_centimes')::numeric) <= 1000000000000
 ORDER BY r.company_id, r.target_id, r.imported_at DESC, r.id
ON CONFLICT (company_id, item_id) DO NOTHING;
