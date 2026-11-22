-- Correct only internal recognition dates created by the early 0326 preview.
-- Its bootstrap assigned the recovered period to allocations already present in
-- a preceding checkpoint. Retain every monetary field and the array order.
DO $repair_first_end$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.schema_migrations
     WHERE version = '0326'
       AND checksum = '4a08362f20abb4759546369669982403269cc47262252a483914a9966a400db0'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE app.vat_deduction_checkpoints DISABLE TRIGGER vat_deduction_checkpoints_immutable;
  WITH shares AS MATERIALIZED (
    SELECT c.company_id, c.period_end, a.value, a.ordinality,
           (a.value->>'first_end')::date AS first_end,
           min((a.value->>'first_end')::date) OVER (
             PARTITION BY c.company_id, a.value->>'aid' ORDER BY c.period_end
           ) AS recognized
      FROM app.vat_deduction_checkpoints c
      CROSS JOIN LATERAL jsonb_array_elements(c.allocations) WITH ORDINALITY a(value, ordinality)
  ),
  corrected AS (
    SELECT company_id, period_end,
           jsonb_agg(CASE WHEN first_end > recognized THEN jsonb_set(value, '{first_end}', to_jsonb(recognized))
                          ELSE value END ORDER BY ordinality) AS allocations
      FROM shares GROUP BY company_id, period_end HAVING bool_or(first_end > recognized)
  )
  UPDATE app.vat_deduction_checkpoints c SET allocations = r.allocations
    FROM corrected r WHERE (c.company_id, c.period_end) = (r.company_id, r.period_end);
  ALTER TABLE app.vat_deduction_checkpoints ENABLE TRIGGER vat_deduction_checkpoints_immutable;
END
$repair_first_end$;

-- Keep this migration data-only. 0325 installs RAS filing on fresh sites and
-- 0329 remains the authority for settlement where it has already been installed.
-- Repair the latest 0325-preview filing only when its checkpoint is missing.
-- Use the 0318 bootstrap and the immutable archived figures. Keep an allocation's
-- original recognition date if a preceding 0318 checkpoint already records it.
WITH latest AS MATERIALIZED (
  SELECT r.*
    FROM (SELECT DISTINCT ON (r.company_id)
                 r.company_id, r.period_end, r.id AS return_id, r.declared_at
            FROM public.vat_returns r
           ORDER BY r.company_id, r.period_end DESC, r.id DESC) r
   WHERE NOT EXISTS (SELECT 1 FROM app.vat_deduction_checkpoints h
                      WHERE h.company_id = r.company_id AND h.period_end = r.period_end)
),
archived AS MATERIALIZED (
  SELECT r.company_id, d.kind, d.doc, d.pay, d.rate, d.assets,
         count(*) FILTER (WHERE d.excluded IS NULL) AS included_rows,
         count(DISTINCT r.id) FILTER (WHERE d.excluded IS NOT NULL) AS excluded_filings,
         coalesce(sum(d.base) FILTER (WHERE d.excluded IS NULL), 0) AS included_base,
         coalesce(sum(d.vat) FILTER (WHERE d.excluded IS NULL), 0) AS included_vat,
         coalesce(sum(d.lost) FILTER (WHERE d.excluded IS NULL), 0) AS included_lost,
         coalesce(sum(d.base) FILTER (WHERE d.excluded IS NOT NULL), 0) AS excluded_base,
         coalesce(sum(d.vat) FILTER (WHERE d.excluded IS NOT NULL), 0) AS excluded_vat,
         coalesce(sum(d.lost) FILTER (WHERE d.excluded IS NOT NULL), 0) AS excluded_lost
    FROM latest f
    JOIN public.vat_returns r ON r.company_id = f.company_id AND r.period_end <= f.period_end
    CROSS JOIN LATERAL jsonb_to_recordset(r.deductions) AS d
      (kind text, doc uuid, pay uuid, rate integer, assets boolean, excluded text, base bigint, vat bigint, lost bigint)
   WHERE d.kind IN ('bill', 'old_bill') AND d.pay IS NOT NULL
   GROUP BY r.company_id, d.kind, d.doc, d.pay, d.rate, d.assets
),
initial_state AS MATERIALIZED (
  SELECT f.company_id, f.period_end, s.*
    FROM latest f CROSS JOIN LATERAL app._ledger_vat_ded_state(f.company_id, f.period_end, f.declared_at) s
),
-- PostgreSQL can commit a source transaction after another session filed the return,
-- even if its audit sequence is earlier. Legacy returns did store the cumulative
-- base and gross: both are monotone in the total allocated principal, independent
-- of the cash-loss rule or per-rate order. Allocations to the same bill serialize
-- on its row. Choose the latest visible prefix consistent with both archived sums.
bill_archives AS (
  SELECT company_id, doc, sum(included_base) AS base, sum(included_vat) AS gross, sum(excluded_vat) AS excluded_gross
    FROM archived GROUP BY company_id, doc
),
source_allocations AS (
  SELECT DISTINCT s.company_id, s.r_doc AS doc, s.aid, s.bill_basis, s.r_excluded IS NOT NULL AS was_excluded,
         a.amount_centimes, a.created_at, e.id AS arrival
    FROM initial_state s JOIN public.payment_allocations a ON a.company_id = s.company_id AND a.id = s.aid
    LEFT JOIN public.audit_log e ON e.company_id = a.company_id AND e.table_name = 'payment_allocations'
                                AND e.row_id = a.id::text AND e.action = 'insert'
),
prefixes AS (
  SELECT s.*, row_number() OVER w AS seq, sum(s.amount_centimes) OVER w AS principal
    FROM source_allocations s
  WINDOW w AS (PARTITION BY company_id, doc ORDER BY arrival NULLS FIRST, created_at, aid ROWS UNBOUNDED PRECEDING)
),
prefix_figures AS (
  SELECT p.company_id, p.doc, p.aid, p.seq,
         -- The old relevé skipped excluded zero-VAT rows even when their base was positive.
         CASE WHEN NOT p.was_excluded THEN coalesce(h.base, 0) END AS filed_base,
         coalesce(CASE WHEN p.was_excluded THEN h.excluded_gross ELSE h.gross END, 0) AS filed_gross,
         (SELECT sum(CASE WHEN p.principal >= s.ttc THEN x.base::bigint
                     ELSE least(x.base::bigint, greatest(0, round(x.base::numeric * p.principal / s.ttc))) END)
            FROM jsonb_array_elements_text(p.bill_basis->3) x(base)) AS base,
         CASE WHEN p.principal >= s.ttc THEN s.vat
              ELSE least(s.vat, greatest(0, round(s.vat * p.principal / s.ttc))) END AS gross
    FROM prefixes p LEFT JOIN bill_archives h USING (company_id, doc)
    CROSS JOIN LATERAL (SELECT (p.bill_basis->>0)::bigint AS ttc,
                        (SELECT sum(x.vat::bigint) FROM jsonb_array_elements_text(p.bill_basis->4) x(vat)) AS vat) s
),
cutoffs AS (
  SELECT company_id, doc, coalesce(max(seq) FILTER (WHERE (filed_base IS NULL OR base = filed_base) AND gross = filed_gross),
                     CASE WHEN coalesce(max(filed_base), 0) = 0 AND max(filed_gross) = 0 THEN 0 END) AS last_seen
    FROM prefix_figures GROUP BY company_id, doc
),
unseen AS (
  SELECT p.company_id, array_agg(p.aid) AS aids
    FROM prefix_figures p JOIN cutoffs c USING (company_id, doc)
   WHERE p.seq > c.last_seen GROUP BY p.company_id
),
filing_state AS (
  SELECT s.* FROM initial_state s WHERE NOT EXISTS (SELECT 1 FROM unseen u WHERE u.company_id = s.company_id)
  UNION ALL
  SELECT f.company_id, f.period_end, s.*
    FROM latest f JOIN unseen u USING (company_id)
    CROSS JOIN LATERAL app._ledger_vat_ded_state(f.company_id, f.period_end, f.declared_at, u.aids) s
),
members AS MATERIALIZED (
  SELECT s.company_id, s.period_end, coalesce(s.first_end, s.period_end) AS first_end, s.aid, s.r_kind AS kind, s.r_doc AS doc, s.r_pay AS pay,
         s.r_rate AS rate, s.r_assets AS assets, (s.r_excluded IS NOT NULL) AS is_excluded,
         a.amount_centimes AS principal, s.bill_basis, s.cash_excess, s.model_base, s.model_vat, s.model_lost,
         h.included_base, h.included_vat, h.included_lost, h.excluded_base, h.excluded_vat, h.excluded_lost,
         CASE
           WHEN s.r_excluded IS NULL AND h.included_rows > 0 THEN 'included'
           WHEN s.r_excluded IS NULL THEN 'zero'
           WHEN h.excluded_filings = 1 AND h.included_rows = 0 THEN 'excluded'
           ELSE 'model'
         END AS channel
    FROM filing_state s
    JOIN public.payment_allocations a ON a.company_id = s.company_id AND a.id = s.aid
    LEFT JOIN archived h ON h.company_id = s.company_id AND h.kind = s.r_kind AND h.doc = s.r_doc
      AND h.pay = s.r_pay AND h.rate = s.r_rate AND h.assets = s.r_assets
),
-- Included rows have a signed cumulative archive. Excluded rows recorded only
-- positive gross increments, so reconstruct their base and gross from the known
-- allocation principal. Retain an archived cash loss when its base and gross
-- agree; this also carries the 0316 per-rate split across later identification.
measures AS (
  SELECT m.*, v.measure, v.model,
         CASE WHEN m.channel = 'included' THEN v.included
              WHEN m.channel = 'zero' THEN 0
              WHEN m.channel = 'excluded' AND v.measure = 'lost'
                   AND m.excluded_base = sum(m.model_base) OVER bucket
                   AND m.excluded_vat = sum(m.model_vat) OVER bucket THEN v.excluded
              ELSE sum(v.model) OVER bucket END AS filed,
         sum(v.model) OVER bucket AS model_total,
         sum(abs(v.model::numeric)) OVER bucket AS model_weight
    FROM members m
    CROSS JOIN LATERAL (VALUES
      ('base', m.model_base, m.included_base, m.excluded_base),
      ('vat', m.model_vat, m.included_vat, m.excluded_vat),
      ('lost', m.model_lost, m.included_lost, m.excluded_lost)
    ) v(measure, model, included, excluded)
  WINDOW bucket AS (PARTITION BY m.company_id, m.kind, m.doc, m.pay, m.rate, m.assets, m.is_excluded, v.measure)
),
weights AS (
  SELECT m.*, CASE WHEN m.model_weight = 0 THEN m.principal::numeric ELSE abs(m.model::numeric) END AS weight
    FROM measures m
),
running AS (
  SELECT w.*, sum(w.weight) OVER bucket AS total_weight, sum(w.weight) OVER ordered AS cumulative_weight
    FROM weights w
  WINDOW bucket AS (PARTITION BY w.company_id, w.kind, w.doc, w.pay, w.rate, w.assets, w.is_excluded, w.measure),
         ordered AS (bucket ORDER BY w.aid ROWS UNBOUNDED PRECEDING)
),
reconciled AS (
  -- Preserve exact model amounts where possible. Otherwise differences of cumulative
  -- quotas (stable by allocation id) telescope to the signed filed bucket total.
  SELECT r.company_id, r.period_end, r.first_end, r.aid, r.doc, r.pay, r.rate, r.assets, r.bill_basis, r.cash_excess, r.measure, r.model,
         CASE WHEN r.filed = r.model_total THEN r.model
              ELSE (round(r.filed * r.cumulative_weight / r.total_weight)
                    - round(r.filed * (r.cumulative_weight - r.weight) / r.total_weight))::bigint END AS filed
    FROM running r
),
allocations AS (
  SELECT r.company_id, r.aid, r.doc, r.pay, r.period_end, r.first_end, r.rate, r.assets, r.bill_basis, r.cash_excess,
         max(r.filed) FILTER (WHERE r.measure = 'base') AS base,
         max(r.filed) FILTER (WHERE r.measure = 'vat') AS vat,
         max(r.filed) FILTER (WHERE r.measure = 'lost') AS lost,
         max(r.model) FILTER (WHERE r.measure = 'base') AS model_base,
         max(r.model) FILTER (WHERE r.measure = 'vat') AS model_vat,
         max(r.model) FILTER (WHERE r.measure = 'lost') AS model_lost
    FROM reconciled r
   GROUP BY r.company_id, r.aid, r.doc, r.pay, r.period_end, r.first_end, r.rate, r.assets, r.bill_basis, r.cash_excess
),
bounds AS (
  SELECT a.*, sum(vat) OVER bucket AS total_vat, sum(lost) OVER bucket AS total_lost,
         bool_or(lost < 0 OR lost > vat) OVER bucket AS out_of_bounds,
         sum(vat) OVER (bucket ORDER BY aid ROWS UNBOUNDED PRECEDING) AS cumulative_vat,
         row_number() OVER (PARTITION BY company_id, aid ORDER BY rate, assets) AS pos
    FROM allocations a WINDOW bucket AS (PARTITION BY company_id, doc, pay, rate, assets)
),
bounded AS (
  -- Old filings aggregate multiple allocations of one payment. Keep their exact
  -- bucket total, and distribute a valid total loss within each allocation's VAT.
  -- Historical buckets whose own loss exceeds gross retain the actual signed amounts.
  SELECT a.*, CASE WHEN out_of_bounds AND total_vat > 0 AND total_lost BETWEEN 0 AND total_vat THEN
         (round(total_lost * cumulative_vat / total_vat) - round(total_lost * (cumulative_vat - vat) / total_vat))::bigint
         ELSE lost END AS filed_loss
    FROM bounds a
),
legacy_cash_loss AS (
  SELECT a.company_id, a.aid,
         app._ledger_vat_split_mono(round(sum(a.vat) * max(a.cash_excess) / max(p.amount_centimes))::bigint,
                                    array_agg(a.vat ORDER BY a.rate, a.assets)) AS losses
    FROM bounded a JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.pay
   WHERE a.cash_excess > 0 GROUP BY a.company_id, a.aid HAVING bool_or(a.vat <> a.model_vat)
),
payload AS (
  SELECT a.company_id,
         jsonb_agg(jsonb_build_object(
           'aid', a.aid, 'first_end', a.first_end, 'rate', a.rate, 'assets', a.assets,
           'base', a.base, 'vat', a.vat, 'lost', a.filed_loss,
           'model_base', a.model_base, 'model_vat', a.model_vat, 'model_lost', coalesce(l.losses[a.pos], a.model_lost),
           'bill_basis', a.bill_basis, 'cash_excess', a.cash_excess)
           ORDER BY a.aid, a.rate, a.assets) AS allocations
    FROM bounded a LEFT JOIN legacy_cash_loss l USING (company_id, aid)
   GROUP BY a.company_id
)
INSERT INTO app.vat_deduction_checkpoints (company_id, period_end, return_id, allocations)
SELECT f.company_id, f.period_end, f.return_id, coalesce(p.allocations, '[]'::jsonb)
  FROM latest f
  LEFT JOIN payload p ON p.company_id = f.company_id
ON CONFLICT (company_id, period_end) DO NOTHING;
