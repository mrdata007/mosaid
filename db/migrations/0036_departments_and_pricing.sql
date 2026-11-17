-- 0036: department roles, prices typed without VAT, invoice number format lock, stable VAT months
-- [Ali 2026-11-17, DECISIONS.md]. One file, four changes:
--
-- 1. DEPARTMENT TEMPLATES. A new company gets: owner, admin, achats, ventes, finance, rh, magasin,
--    production, checker, worker, rep, driver (names: the key, French for the six departments:
--    Achats, Ventes, Finance, RH, Magasin, Production). Lists in db/README.md and
--    src/permissions.ts (TEMPLATE_ROLES); every list is closed under `requires`; draft_only
--    templates (worker, magasin) hold shop-safe codes only.
--    * admin = every code of the catalogue. What stays the owner's alone is not a permission: it is
--      hard-wired to app.is_owner() (roles and members, invoicing_live, the invoice number format).
--    * magasin = the old warehouse template, RENAMED: template_role_permissions rows move to the new
--      key; in existing companies the role keeps its id, codes and members (template_key becomes
--      'magasin'; its name becomes 'Magasin' only if it is still the untouched 'warehouse' and no
--      other role is called Magasin).
--    * office is LEGACY: existing companies keep their office role exactly as it is (id, name, codes,
--      members); its template rows stay (frozen, for reference); new companies no longer get it.
--    * Existing companies: the missing templates (achats, ventes, finance, rh, production) are
--      added. Nothing else of theirs changes (their admin keeps its codes — templates are a starting
--      copy). A template whose NAME is already used by another role of the company is skipped, so
--      the CEO's own role is never touched and the migration never fails on a name clash.
-- 2. PRICES WITHOUT VAT. companies.prices_include_vat default false for companies created from now on;
--    existing companies keep their value. Line-by-line rounding (app._line_amounts) unchanged.
-- 3. INVOICE NUMBER FORMAT LOCK. app.set_invoice_number_format: owner (forbidden_role), format valid
--    (invalid_event), then format_locked while invoicing_live is true OR once a numbered invoice /
--    credit note exists (switching invoicing off does not unlock it). Backstop trigger on companies:
--    any change of invoice_number_format under the same condition -> format_locked.
-- 4. STABLE VAT MONTHS [Verify with the accountant]: what a month shows never changes because of
--    something that happens later; the later event shows in ITS month, as a negative line.
--    * app.vat_summary (document date): a cancelled expense stays in its expense month and adds a
--      line source 'expense_cancelled' (negative base and VAT) in the month it was cancelled
--      (cancelled_at, Africa/Casablanca). Credit notes were already in their own month.
--    * app.vat_settled_summary (money date): per document, settled VAT at the end of a day D =
--        allocations counted at D: first day the payment was 'cleared' (payment_status_history)
--        <= D, and not released by D (release day: released_on for a bounce / cancel, else the
--        day of released_at for a release by hand; released on or before the clearing day ->
--        never counted);
--        the document net of credit notes dated <= D (total T, VAT V);
--        settled(D) = V when the counted allocations >= T, else the sum of
--        round(allocation x V / T).
--      A month shows settled(last day) - settled(day before the month), per document. Without
--      credit notes or releases this equals 0034 exactly (shares rounded per allocation, the
--      finishing allocation takes the rest). A cleared cheque that bounces later, a cancelled
--      transfer or a release by hand -> a negative line on that day; a later credit note on a
--      settled document -> its settled VAT goes down on the credit note's date. A document only
--      touched by a credit note, whose settled VAT does not move, gives no row. Expenses: + on the
--      expense date (confirmed or later cancelled), - on the cancellation day.
--    Not covered (unchanged, [Verify]): a document, payment or status typed with a date in an
--    earlier month still lands in that month (event date, not typing date).
--
-- New error code: format_locked.

-- ---------------------------------------------------------------------------------------------
-- 1. Department templates
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.template_role_permissions DROP CONSTRAINT template_role_permissions_template_key_check;
UPDATE public.template_role_permissions SET template_key = 'magasin' WHERE template_key = 'warehouse';
ALTER TABLE public.template_role_permissions ADD CONSTRAINT template_role_permissions_template_key_check
  CHECK (template_key IN ('admin', 'achats', 'ventes', 'finance', 'rh', 'magasin', 'production',
                          'checker', 'worker', 'rep', 'driver', 'office'));

-- admin: every code of the catalogue.
INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT 'admin', p.code FROM public.permissions p
ON CONFLICT DO NOTHING;

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT 'achats', c FROM unnest(ARRAY[
  'purchases.draft', 'purchases.view', 'purchases.manage', 'purchases.post', 'purchase_prices.view',
  'partners.view', 'stock.post', 'stock.view_movements', 'supplier_payments.view',
  'supplier_payments.record']) AS c
UNION ALL
SELECT 'ventes', c FROM unnest(ARRAY[
  'sales.view', 'sales.manage', 'sales.post', 'sale_prices.view', 'partners.view', 'partners.edit',
  'stock.post', 'stock.view_movements', 'payments.view', 'payments.record']) AS c
UNION ALL
SELECT 'finance', c FROM unnest(ARRAY[
  'cash.view', 'cash.manage', 'payments.view', 'payments.record', 'supplier_payments.view',
  'supplier_payments.record', 'expenses.draft', 'expenses.view', 'expenses.confirm', 'vat.view',
  'costs.view', 'sales.view', 'purchases.view', 'sale_prices.view', 'purchase_prices.view',
  'partners.view', 'wages.view', 'employees.view']) AS c
UNION ALL
SELECT 'rh', c FROM unnest(ARRAY['employees.view', 'employees.edit', 'wages.view', 'wages.edit']) AS c
UNION ALL
SELECT 'production', c FROM unnest(ARRAY[
  'production.draft', 'production.manage', 'production.confirm', 'stock.post', 'stock.view_movements']) AS c;

-- Same contract as 0012 / 0019: idempotent (a template_key already in the company is left as it
-- is), not granted to app_user. New: role names, no office, a name already used -> skipped.
CREATE OR REPLACE FUNCTION app.create_template_roles(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t record;
    rid uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR t IN
      SELECT * FROM (VALUES
        (1,  'owner',      'owner',      true,  false),
        (2,  'admin',      'admin',      false, false),
        (3,  'achats',     'Achats',     false, false),
        (4,  'ventes',     'Ventes',     false, false),
        (5,  'finance',    'Finance',    false, false),
        (6,  'rh',         'RH',         false, false),
        (7,  'magasin',    'Magasin',    false, true),
        (8,  'production', 'Production', false, false),
        (9,  'checker',    'checker',    false, false),
        (10, 'worker',     'worker',     false, true),
        (11, 'rep',        'rep',        false, false),
        (12, 'driver',     'driver',     false, false)
      ) AS v (ord, key, name, is_owner, draft_only)
      ORDER BY ord
    LOOP
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.company_roles r
         WHERE r.company_id = p_company_id AND (r.template_key = t.key OR lower(r.name) = lower(t.name)));
      INSERT INTO public.company_roles (company_id, name, template_key, is_owner, draft_only)
        VALUES (p_company_id, t.name, t.key, t.is_owner, t.draft_only)
        RETURNING id INTO rid;
      IF NOT t.is_owner THEN
        INSERT INTO public.role_permissions (company_id, role_id, permission_code)
          SELECT p_company_id, rid, tp.permission_code
            FROM public.template_role_permissions tp
           WHERE tp.template_key = t.key;
      END IF;
    END LOOP;
  END
  $$;

-- Existing companies: warehouse -> magasin (same role, same members, same codes).
UPDATE public.company_roles r
   SET template_key = 'magasin',
       name = CASE WHEN r.name = 'warehouse' AND NOT EXISTS (
                     SELECT 1 FROM public.company_roles x
                      WHERE x.company_id = r.company_id AND x.id <> r.id AND lower(x.name) = 'magasin')
                   THEN 'Magasin' ELSE r.name END
 WHERE r.template_key = 'warehouse';

-- Existing companies: add the missing department templates (office and every other role untouched).
SELECT app.create_template_roles(c.id) FROM public.companies c ORDER BY c.id;

-- ---------------------------------------------------------------------------------------------
-- 2. Prices typed without VAT for new companies
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies ALTER COLUMN prices_include_vat SET DEFAULT false;

-- ---------------------------------------------------------------------------------------------
-- 3. Invoice number format lock
-- ---------------------------------------------------------------------------------------------

-- Live now, or a numbered invoice / credit note exists.
CREATE FUNCTION app._invoice_format_locked(p_company_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT c.invoicing_live FROM public.companies c WHERE c.id = p_company_id), false)
        OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = p_company_id AND i.display_number IS NOT NULL)
  $$;

CREATE FUNCTION app.tg_invoice_format_lock() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.invoicing_live OR NEW.invoicing_live OR app._invoice_format_locked(OLD.id) THEN
      RAISE EXCEPTION 'format_locked';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER companies_invoice_format_lock BEFORE UPDATE OF invoice_number_format ON public.companies
  FOR EACH ROW WHEN (OLD.invoice_number_format IS DISTINCT FROM NEW.invoice_number_format)
  EXECUTE FUNCTION app.tg_invoice_format_lock();

-- Owner only. Checks: forbidden_role, invalid_event, format_locked. See the header (3).
CREATE OR REPLACE FUNCTION app.set_invoice_number_format(p_format text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT coalesce(app._number_format_ok(p_format), false) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF app._invoice_format_locked(app.current_company_id()) THEN
      RAISE EXCEPTION 'format_locked';
    END IF;
    UPDATE public.companies SET invoice_number_format = p_format
     WHERE id = app.current_company_id() AND invoice_number_format IS DISTINCT FROM p_format;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Stable VAT months [Verify with the accountant]
-- ---------------------------------------------------------------------------------------------

-- vat.view. By document date. 0034 + cancelled expenses: kept in their month, reversed in the month
-- of the cancellation. See the header (4).
CREATE OR REPLACE FUNCTION app.vat_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, source text, vat_rate_bp integer, base_ht_centimes bigint, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_company := app.current_company_id();
    v_from := app._month_start(p_year, p_month);
    v_to := (v_from + interval '1 month')::date;
    RETURN QUERY
      SELECT x.side, x.source, x.rate, sum(x.base)::bigint, sum(x.vat)::bigint
        FROM (
          SELECT 'collected'::text AS side, i.kind::text AS source, l.vat_rate_bp AS rate,
                 CASE i.kind WHEN 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE i.kind WHEN 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoice_lines l
            JOIN public.invoices i ON i.id = l.invoice_id
           WHERE l.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
             AND i.invoice_date >= v_from AND i.invoice_date < v_to
          UNION ALL
          SELECT 'deductible', CASE s.kind WHEN 'credit_note' THEN 'supplier_credit_note' ELSE 'supplier_invoice' END, l.vat_rate_bp,
                 CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * (coalesce(l.line_total_centimes, 0) - coalesce(l.vat_centimes, 0)),
                 CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * coalesce(l.vat_centimes, 0)
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
           WHERE l.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
             AND s.invoice_date >= v_from AND s.invoice_date < v_to
          UNION ALL
          SELECT 'deductible', 'expense', e.vat_rate_bp, e.total_centimes - e.vat_centimes, e.vat_centimes
            FROM public.expenses e
           WHERE e.company_id = v_company AND e.status::text IN ('confirmed', 'cancelled')
             AND e.expense_date >= v_from AND e.expense_date < v_to
          UNION ALL
          SELECT 'deductible', 'expense_cancelled', e.vat_rate_bp, -(e.total_centimes - e.vat_centimes), -e.vat_centimes
            FROM public.expenses e
           WHERE e.company_id = v_company AND e.status::text = 'cancelled'
             AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date >= v_from
             AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date < v_to
        ) x
       GROUP BY x.side, x.source, x.rate
       ORDER BY x.side, x.source, x.rate NULLS LAST;
  END
  $$;

-- vat.view. By the day money moved, as a difference of settled VAT between two days. See the
-- header (4).
CREATE OR REPLACE FUNCTION app.vat_settled_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
    v_last date;
    v_prev date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_company := app.current_company_id();
    v_from := app._month_start(p_year, p_month);
    v_to := (v_from + interval '1 month')::date;
    v_last := v_to - 1;
    v_prev := v_from - 1;
    RETURN QUERY
      WITH alloc AS (
        SELECT a.direction AS dir, a.amount_centimes AS amt,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               (SELECT min(h.on_day) FROM public.payment_status_history h
                 WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared') AS cd,
               CASE WHEN a.released_at IS NULL THEN NULL
                    ELSE coalesce(a.released_on, (a.released_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS rd
          FROM public.payment_allocations a
         WHERE a.company_id = v_company
      ),
      counted AS (
        SELECT al.dir, al.amt, al.doc, al.cd, al.rd
          FROM alloc al
         WHERE al.cd IS NOT NULL AND (al.rd IS NULL OR al.rd > al.cd)
      ),
      cn AS (
        SELECT i.corrects_invoice_id AS doc, 'in'::text AS dir, i.invoice_date AS day, i.ttc_centimes AS ttc, i.vat_centimes AS vat
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'credit_note' AND i.status = 'posted'
        UNION ALL
        SELECT s.corrects_id, 'out', s.invoice_date, s.total_centimes, s.vat_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'credit_note' AND s.status = 'confirmed'
      ),
      docs AS (
        SELECT i.id, 'in'::text AS dir, i.ttc_centimes AS ttc, i.vat_centimes AS vat
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'invoice' AND i.status = 'posted'
        UNION ALL
        SELECT s.id, 'out', s.total_centimes, s.vat_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'invoice' AND s.status = 'confirmed'
      ),
      -- Documents with an event in the month; by_alloc: an allocation counted or released in it.
      touched AS (
        SELECT ev.doc, ev.dir, bool_or(ev.by_alloc) AS by_alloc
          FROM (
            SELECT c.doc, c.dir, true AS by_alloc FROM counted c
             WHERE (c.cd >= v_from AND c.cd < v_to) OR (c.rd >= v_from AND c.rd < v_to)
            UNION ALL
            SELECT x.doc, x.dir, false FROM cn x WHERE x.day >= v_from AND x.day < v_to
          ) ev
         GROUP BY ev.doc, ev.dir
      ),
      net AS (
        SELECT dc.id, dc.dir, tc.by_alloc, ad.d,
               dc.ttc - coalesce((SELECT sum(x.ttc) FROM cn x WHERE x.doc = dc.id AND x.dir = dc.dir AND x.day <= ad.d), 0) AS t,
               dc.vat - coalesce((SELECT sum(x.vat) FROM cn x WHERE x.doc = dc.id AND x.dir = dc.dir AND x.day <= ad.d), 0) AS v
          FROM docs dc
          JOIN touched tc ON tc.doc = dc.id AND tc.dir = dc.dir
         CROSS JOIN unnest(ARRAY[v_prev, v_last]) AS ad (d)
      ),
      settled_at AS (
        SELECT n.id, n.dir, n.by_alloc, n.d,
               CASE WHEN coalesce(sum(c.amt), 0) = 0 THEN 0::numeric
                    WHEN sum(c.amt) >= n.t THEN n.v::numeric
                    ELSE sum(round(c.amt::numeric * n.v / nullif(n.t, 0)))
               END AS s
          FROM net n
          LEFT JOIN counted c ON c.doc = n.id AND c.dir = n.dir AND c.cd <= n.d AND (c.rd IS NULL OR c.rd > n.d)
         GROUP BY n.id, n.dir, n.by_alloc, n.d, n.t, n.v
      ),
      delta AS (
        SELECT sa.dir, sa.by_alloc, sum(CASE WHEN sa.d = v_last THEN sa.s ELSE -sa.s END) AS share
          FROM settled_at sa
         GROUP BY sa.id, sa.dir, sa.by_alloc
      ),
      final AS (
        SELECT CASE dl.dir WHEN 'in' THEN 'collected' ELSE 'deductible' END AS side, dl.share
          FROM delta dl
         WHERE dl.by_alloc OR dl.share <> 0
        UNION ALL
        SELECT 'deductible', e.vat_centimes::numeric
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status::text IN ('confirmed', 'cancelled')
           AND e.expense_date >= v_from AND e.expense_date < v_to
        UNION ALL
        SELECT 'deductible', -e.vat_centimes::numeric
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status::text = 'cancelled'
           AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date >= v_from
           AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date < v_to
      )
      SELECT f.side, sum(f.share)::bigint
        FROM final f
       GROUP BY f.side
       ORDER BY f.side;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants (CREATE OR REPLACE keeps those of the replaced functions)
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._invoice_format_locked(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_invoice_format_lock() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._invoice_format_locked(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_invoice_format_lock() FROM PUBLIC;
