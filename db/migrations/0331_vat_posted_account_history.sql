-- Native purchase VAT lines carry a VAT base. Their origin and source event establish
-- deductibility independently of later account configuration. Recover only the original
-- asset classification, for those lines, from the dated rule decisions.
CREATE FUNCTION app._ledger_vat_account_was_asset(p_company uuid,p_account uuid,p_at timestamptz,p_audit_id bigint)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
 WITH rules AS (
      SELECT r.id::text AS id
        FROM public.ledger_account_rules r
       WHERE r.company_id = p_company AND r.key = 'vat_deductible_assets' AND r.account_id = p_account
      UNION
      SELECT a.row_id
        FROM public.audit_log a
       WHERE a.company_id = p_company AND a.table_name = 'ledger_account_rules'
         AND coalesce(a.new_row->>'key', a.old_row->>'key') = 'vat_deductible_assets'
         AND (a.old_row->>'account_id' = p_account::text OR a.new_row->>'account_id' = p_account::text)
    )
    SELECT EXISTS (
      SELECT 1 FROM rules k
      LEFT JOIN public.ledger_account_rules r ON r.company_id = p_company AND r.id::text = k.id
      LEFT JOIN LATERAL (
        SELECT a.id, a.old_row
          FROM public.audit_log a
         WHERE a.company_id = p_company AND a.table_name = 'ledger_account_rules' AND a.row_id = k.id
           AND CASE WHEN p_audit_id IS NULL THEN a.at > p_at ELSE a.id > p_audit_id END
         ORDER BY CASE WHEN p_audit_id IS NULL THEN a.at END, a.id LIMIT 1
      ) later ON true
      WHERE CASE WHEN later.id IS NULL THEN r.key = 'vat_deductible_assets' AND r.account_id = p_account
                 ELSE later.old_row->>'key' = 'vat_deductible_assets'
                      AND later.old_row->>'account_id' = p_account::text END
    )
$$;
ALTER FUNCTION app._ledger_vat_account_was_asset(uuid,uuid,timestamptz,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_account_was_asset(uuid,uuid,timestamptz,bigint) FROM PUBLIC,app_user;

CREATE FUNCTION app._ledger_posted_purchase_vat_assets(
  p_company uuid, p_account uuid, p_rate integer, p_posted_at timestamptz,
  p_source text, p_document uuid, p_event text, p_original uuid
) RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, app, public
  AS $$
  DECLARE
    v_all_assets boolean;
    v_any_assets boolean;
  BEGIN
    IF p_source = 'supplier_invoice' THEN
      SELECT bool_and(a.code LIKE '2%'), bool_or(a.code LIKE '2%')
        INTO v_all_assets, v_any_assets
        FROM public.ledger_source_line_postings s
        JOIN public.ledger_accounts a ON (a.company_id,a.id) = (s.company_id,s.account_id)
       WHERE s.company_id = p_company AND s.source_type = p_source AND s.source_id = coalesce(p_original,p_document)
         AND s.vat_account_id = p_account AND s.vat_rate_bp = p_rate AND s.vat_centimes > 0;
    ELSE
      -- An expense has one base classification. Use its original debit even on a void.
      SELECT bool_and(a.code LIKE '2%'), bool_or(a.code LIKE '2%')
        INTO v_all_assets, v_any_assets
        FROM public.ledger_entries e
        JOIN public.ledger_lines l ON (l.company_id,l.entry_id) = (e.company_id,e.id)
        JOIN public.ledger_accounts a ON (a.company_id,a.id) = (l.company_id,l.account_id)
       WHERE e.company_id = p_company AND e.source_type = 'expense' AND e.source_id = p_document
         AND e.origin = 'auto' AND e.source_event = 'confirm'
         AND l.vat_base_centimes IS NULL AND l.debit_centimes > 0;
    END IF;
    IF v_all_assets = v_any_assets THEN
      RETURN v_all_assets;
    END IF;

    -- Older bills lack per-line evidence. A bucket with mixed classes under a single
    -- VAT account is inseparable in the ledger; keep its historical account classification.
    RETURN (
    WITH original AS (
      SELECT e.created_at, e.source_id
        FROM public.ledger_entries e
       WHERE e.company_id = p_company AND e.source_type = p_source AND e.source_id = p_original
         AND e.origin = 'auto' AND e.source_event = 'confirm'
         AND EXISTS (SELECT 1 FROM public.ledger_lines l
                      WHERE l.company_id = p_company AND l.entry_id = e.id AND l.account_id = p_account
                        AND l.vat_rate_bp = p_rate AND l.vat_base_centimes IS NOT NULL AND l.debit_centimes > 0)
    ), posting AS (
      SELECT coalesce(o.created_at, p_posted_at) AS at,
             coalesce(o.source_id, p_document) AS doc,
             CASE WHEN o.source_id IS NOT NULL OR p_event = 'confirm' THEN 'confirmed' ELSE 'cancelled' END AS status
        FROM (VALUES (1)) seed(x) LEFT JOIN original o ON true
    ), cutoff AS (
      SELECT p.at, h.id
        FROM posting p
        LEFT JOIN LATERAL (
          SELECT a.id FROM public.audit_log a
           WHERE a.company_id = p_company AND a.at = p.at AND a.row_id = p.doc::text
             AND a.table_name = CASE WHEN p_source = 'expense' THEN 'expenses' ELSE 'supplier_invoices' END
             AND a.new_row->>'status' = p.status AND a.old_row->>'status' IS DISTINCT FROM p.status
           ORDER BY a.id DESC LIMIT 1
        ) h ON true
    )
    SELECT app._ledger_vat_account_was_asset(p_company,p_account,c.at,c.id) FROM cutoff c
    );
  END
  $$;
ALTER FUNCTION app._ledger_posted_purchase_vat_assets(uuid,uuid,integer,timestamptz,text,uuid,text,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_posted_purchase_vat_assets(uuid,uuid,integer,timestamptz,text,uuid,text,uuid) FROM PUBLIC, app_user;

-- An old unlinked credit can predate the original-line rule. If its provenance is
-- ambiguous, keep the native aggregate instead of failing a historical read.
CREATE FUNCTION app._ledger_vat_credit_original(p_bill uuid,p_line uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
BEGIN
  RETURN app._supplier_return_original_line(p_bill,p_line);
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM IN ('supplier_return_link_invalid','supplier_return_link_required') THEN RETURN NULL; END IF;
  RAISE;
END $$;
ALTER FUNCTION app._ledger_vat_credit_original(uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_credit_original(uuid,uuid) FROM PUBLIC,app_user;

-- The native journal coalesces same-account/same-rate lines. Expand them into their
-- posted source classes only when the source bases and VAT exactly prove both totals.
CREATE FUNCTION app._ledger_posted_bill_vat_slices(
  p_company uuid,p_bill uuid,p_document uuid,p_account uuid,p_rate integer,p_base bigint,p_vat bigint
) RETURNS TABLE (assets boolean,base bigint,vat bigint)
LANGUAGE sql STABLE STRICT ROWS 2 SET search_path=pg_catalog,app,public AS $$
  WITH pieces AS (
    SELECT a.code LIKE '2%' AS assets,s.amount_centimes AS base,s.vat_centimes AS vat
      FROM public.ledger_source_line_postings s
      JOIN public.ledger_accounts a ON (a.company_id,a.id)=(s.company_id,s.account_id)
     WHERE p_document=p_bill AND s.company_id=p_company AND s.source_type='supplier_invoice' AND s.source_id=p_bill
       AND s.vat_account_id=p_account AND s.vat_rate_bp=p_rate AND s.vat_centimes>0
    UNION ALL
    SELECT a.code LIKE '2%', c.vat_centimes-c.line_total_centimes,-c.vat_centimes
      FROM public.supplier_invoice_lines c
      JOIN public.ledger_source_line_postings s ON s.company_id=c.company_id AND s.source_type='supplier_invoice'
         AND s.source_id=p_bill AND s.source_line_id=app._ledger_vat_credit_original(p_bill,c.id)
      JOIN public.ledger_accounts a ON (a.company_id,a.id)=(s.company_id,s.account_id)
     WHERE p_document<>p_bill AND c.company_id=p_company AND c.supplier_invoice_id=p_document
       AND s.vat_account_id=p_account AND c.vat_rate_bp=p_rate AND c.vat_centimes>0
  ), grouped AS MATERIALIZED (
    SELECT p.assets,sum(p.base)::bigint AS base,sum(p.vat)::bigint AS vat FROM pieces p GROUP BY p.assets
  )
  SELECT g.assets,g.base,g.vat FROM grouped g
   WHERE (SELECT sum(t.base)=p_base AND sum(t.vat)=p_vat FROM grouped t)
$$;
ALTER FUNCTION app._ledger_posted_bill_vat_slices(uuid,uuid,uuid,uuid,integer,bigint,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_posted_bill_vat_slices(uuid,uuid,uuid,uuid,integer,bigint,bigint) FROM PUBLIC,app_user;

-- Only legacy dual-class rates can need a per-account compatibility decision. Freeze
-- exceptions once, using the real signed checkpoint and the actual rule at that filing.
CREATE TABLE app.vat_posted_dual_classes (
  company_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  rate integer NOT NULL,
  account_id uuid NOT NULL,
  period_end date NOT NULL,
  assets boolean NOT NULL,
  PRIMARY KEY (company_id,bill_id,rate,account_id),
  FOREIGN KEY (company_id,bill_id) REFERENCES public.supplier_invoices(company_id,id),
  FOREIGN KEY (company_id,account_id) REFERENCES public.ledger_accounts(company_id,id)
);
ALTER TABLE app.vat_posted_dual_classes OWNER TO app_owner;
REVOKE ALL ON TABLE app.vat_posted_dual_classes FROM PUBLIC,app_user;
ALTER TABLE app.vat_posted_dual_classes ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER vat_posted_dual_classes_immutable BEFORE UPDATE OR DELETE ON app.vat_posted_dual_classes
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER vat_posted_dual_classes_no_truncate BEFORE TRUNCATE ON app.vat_posted_dual_classes
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();

-- A VAT filer takes FOR SHARE on ledger_settings before reading its figures. Wait
-- for in-flight filings and prevent new ones until the snapshot and reader both
-- commit. Ordinary SELECTs on settings continue while this lock is held.
LOCK TABLE public.ledger_settings IN EXCLUSIVE MODE;

WITH latest AS MATERIALIZED (
  SELECT DISTINCT ON (h.company_id) h.company_id,h.period_end,h.return_id,h.allocations
    FROM app.vat_deduction_checkpoints h
   ORDER BY h.company_id,h.period_end DESC
), filed_dual AS MATERIALIZED (
  SELECT h.company_id,h.period_end,h.return_id,a.supplier_invoice_id AS bill_id,p.rate
    FROM latest h CROSS JOIN LATERAL jsonb_to_recordset(h.allocations) p(aid uuid,rate integer,assets boolean)
    JOIN public.payment_allocations a ON (a.company_id,a.id)=(h.company_id,p.aid)
   WHERE a.supplier_invoice_id IS NOT NULL AND p.rate IS NOT NULL
   GROUP BY 1,2,3,4,5 HAVING bool_and(p.assets)<>bool_or(p.assets)
), native AS MATERIALIZED (
  SELECT DISTINCT d.company_id,d.bill_id,d.rate,l.account_id,d.period_end,r.declared_at,h.id AS filed_audit_id,
         e.created_at,e.source_id,
         l.debit_centimes-l.credit_centimes AS vat,
         CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END AS base
    FROM filed_dual d JOIN public.vat_returns r ON (r.company_id,r.id)=(d.company_id,d.return_id)
    LEFT JOIN LATERAL (
      SELECT a.id FROM public.audit_log a
       WHERE a.company_id=r.company_id AND a.table_name='vat_returns' AND a.row_id=r.id::text AND a.action='insert'
       ORDER BY a.id LIMIT 1
    ) h ON true
    JOIN public.supplier_invoices s ON s.company_id=d.company_id
         AND (s.id=d.bill_id OR (s.kind='credit_note' AND s.corrects_id=d.bill_id))
    JOIN public.ledger_entries e ON e.company_id=d.company_id AND e.source_type='supplier_invoice' AND e.source_id=s.id
         AND e.origin='auto' AND e.source_event='confirm' AND e.created_at<=r.declared_at AND e.doc_date<=r.period_end
    JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
         AND l.vat_rate_bp=d.rate AND l.vat_base_centimes IS NOT NULL
), compared AS MATERIALIZED (
  SELECT n.*, app._ledger_vat_account_was_asset(n.company_id,n.account_id,n.declared_at,n.filed_audit_id) AS filed_assets,
         app._ledger_posted_purchase_vat_assets(n.company_id,n.account_id,n.rate,n.created_at,'supplier_invoice',
           n.source_id,'confirm',CASE WHEN n.source_id<>n.bill_id THEN n.bill_id END) AS posted_assets
    FROM native n
)
INSERT INTO app.vat_posted_dual_classes (company_id,bill_id,rate,account_id,period_end,assets)
SELECT DISTINCT c.company_id,c.bill_id,c.rate,c.account_id,c.period_end,c.filed_assets
  FROM compared c WHERE c.filed_assets IS DISTINCT FROM c.posted_assets
      OR (SELECT count(*) FROM app._ledger_posted_bill_vat_slices(
            c.company_id,c.bill_id,c.source_id,c.account_id,c.rate,c.base,c.vat))>1;

-- 0329 exposes the 0318 engine under the historical name. Replace only native VAT
-- extraction in its two document CTEs; keep its checkpoint, cash and date logic and
-- the enclosing 0329 allocation/expense overlay byte-for-byte.
DO $migration$
DECLARE
  body text := pg_get_functiondef('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])'::regprocedure);
  filters constant text := 'WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL';
  old_bill constant text := 'GROUP BY m.bid, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))';
  old_expense constant text := 'GROUP BY x.id, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))';
  n integer;
BEGIN
  n := (length(body) - length(replace(body, filters, ''))) / length(filters);
  IF n <> 2 OR strpos(body, old_bill) = 0 OR strpos(body, old_expense) = 0 THEN
    RAISE EXCEPTION '0331: unexpected purchase VAT extraction';
  END IF;
  body := replace(body, filters, 'WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL');
  body := replace(body, '    bl AS (', '    frozen_bill_class AS MATERIALIZED (
      SELECT a.supplier_invoice_id AS doc,p.rate,bool_and(p.assets) AS filed_assets
        FROM previous p JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,p.aid)
       WHERE a.supplier_invoice_id IN (SELECT b.id FROM bill b)
       GROUP BY 1,2 HAVING bool_and(p.assets)=bool_or(p.assets)
    ),
    bl AS (');
  body := replace(body, '    el AS MATERIALIZED (', '    frozen_expense_class AS MATERIALIZED (
      SELECT DISTINCT ON (d.doc,d.rate) d.doc,d.rate,d.assets AS filed_assets
        FROM public.vat_returns r CROSS JOIN LATERAL jsonb_to_recordset(r.deductions)
             d(kind text,doc uuid,rate integer,assets boolean,vat bigint)
       WHERE r.company_id=p_company AND r.period_end<=p_as_of AND d.kind=''expense'' AND d.vat>0
         AND d.doc IN (SELECT x.id FROM ex x)
       ORDER BY d.doc,d.rate,r.period_end DESC,d.assets
    ),
    el AS MATERIALIZED (');
  body := replace(body, 'SELECT m.bid, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,',
    'SELECT m.bid, l.vat_rate_bp AS rate, coalesce(f.filed_assets,d.assets,h.assets,app._ledger_posted_purchase_vat_assets(
              p_company,l.account_id,l.vat_rate_bp,e.created_at,e.source_type,e.source_id,e.source_event,
              CASE WHEN m.sid<>m.bid THEN m.bid END)) AS assets,');
  body := replace(body,
    'CASE WHEN m.sid<>m.bid THEN m.bid END)) AS assets,' || E'\n' ||
    '             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,' || E'\n' ||
    '             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b',
    'CASE WHEN m.sid<>m.bid THEN m.bid END)) AS assets,
             sum(coalesce(h.vat,l.debit_centimes-l.credit_centimes))::bigint AS v,
             sum(coalesce(h.base,CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END))::bigint AS b');
  body := replace(body, 'SELECT x.id, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,',
    'SELECT x.id, l.vat_rate_bp AS rate, coalesce(f.filed_assets,app._ledger_posted_purchase_vat_assets(
              p_company,l.account_id,l.vat_rate_bp,e.created_at,e.source_type,e.source_id,e.source_event,
              CASE WHEN e.source_event=''cancel'' THEN x.id END)) AS assets,');
  body := replace(body, 'WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL' || E'\n       ' || old_bill,
    'LEFT JOIN frozen_bill_class f ON f.doc=m.bid AND f.rate=l.vat_rate_bp
        LEFT JOIN app.vat_posted_dual_classes d ON d.company_id=p_company
          AND d.bill_id=m.bid AND d.rate=l.vat_rate_bp AND d.account_id=l.account_id AND d.period_end<=p_as_of
        LEFT JOIN LATERAL (
          SELECT x.* FROM app._ledger_posted_bill_vat_slices(p_company,m.bid,
            CASE WHEN coalesce(f.filed_assets,d.assets) IS NULL THEN m.sid END,l.account_id,l.vat_rate_bp,
            CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END,
            l.debit_centimes-l.credit_centimes) x
        ) h ON true
       WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL
       GROUP BY 1,2,3');
  body := replace(body, 'WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL' || E'\n       ' || old_expense,
    'LEFT JOIN frozen_expense_class f ON f.doc=x.id AND f.rate=l.vat_rate_bp
       WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL
       GROUP BY 1,2,3');
  body := regexp_replace(body, E'    v_acc_all uuid\\[\\];\n    v_acc_ass uuid\\[\\];\n', '');
  body := regexp_replace(body, E'    SELECT coalesce\\(array_agg\\(DISTINCT r.account_id\\), .* INTO v_acc_all FROM public.ledger_account_rules r\n[^\n]+\n    SELECT coalesce\\(array_agg\\(DISTINCT r.account_id\\), .* INTO v_acc_ass FROM public.ledger_account_rules r\n[^\n]+\n', '');
  IF strpos(body, 'v_acc_all') <> 0 OR strpos(body, 'v_acc_ass') <> 0 OR strpos(body, 'sum(coalesce(h.vat,') = 0 THEN
    RAISE EXCEPTION '0331: obsolete purchase VAT rules still referenced';
  END IF;
  EXECUTE body;
END
$migration$;
