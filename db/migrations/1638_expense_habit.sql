-- 1638: "comme les dernières fois": what the company did with the last receipts of the same shop.
--
-- Third step of "make mosaid do what agent F does" (learning habits). When a person opens a receipt to confirm it, the dialog
-- shows the category and the way of paying of the last expenses of that shop, already chosen. The person still checks and
-- presses « Confirmer »: nothing is confirmed, booked or paid by this function. No AI, no cost.
--
-- Nothing is stored: the habit IS the confirmed expenses, so changing one's mind is enough to change it (twice the new way),
-- a cancelled expense teaches nothing, and there is no list to keep or to clean.
--
-- app.expense_habit(expense) (expenses.view + expenses.confirm):
--   the same shop = the same supplier, or the same ICE on the receipt, or (when one of the two has no ICE) the same name
--   apart from capitals, accents and punctuation. A shop that cannot be recognised for certain gives nothing.
--   A value is given only when the last two or more confirmed expenses of that shop, within a year, all have it; `times` says
--   how many in a row (5 at most). An inactive category is never given. The ids of the cash box and of the bank account are
--   given as they are: the dialog only uses one that its own lists show to this person.
-- The answer is null when there is no habit. Refused to an AI session, like Capture.
--
-- Rollback: a new migration that drops the function and the index.

CREATE INDEX capture_results_expense_idx ON public.capture_results (company_id, linked_expense_id) WHERE linked_expense_id IS NOT NULL;

CREATE FUNCTION app._shop_name(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    -- letters of every alphabet and digits are kept (Arabic names too); under 3 characters it names nobody
    SELECT CASE WHEN length(n) >= 3 THEN n END
      FROM (SELECT btrim(regexp_replace(app.search_fold(p), '[[:space:][:punct:]]+', ' ', 'g')) AS n) x
  $$;

CREATE FUNCTION app.expense_habit(p_expense_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_supplier uuid;
    v_shown text;
    v_name text;
    v_ice text;
    v_category jsonb;
    v_paid jsonb;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('expenses.view');
    PERFORM app.require_permission('expenses.confirm');
    SELECT e.supplier_id, coalesce(s.name, nullif(btrim(r.reading ->> 'merchantName'), '')), app._shop_name(r.reading ->> 'merchantName'),
           nullif(r.reading ->> 'ice', '')
      INTO v_supplier, v_shown, v_name, v_ice
      FROM public.expenses e
      LEFT JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
      LEFT JOIN public.capture_results r ON r.company_id = e.company_id AND r.linked_expense_id = e.id
     WHERE e.company_id = c AND e.id = p_expense_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_supplier IS NULL AND v_name IS NULL AND v_ice IS NULL THEN
      RETURN NULL;
    END IF;

    WITH last AS MATERIALIZED (
      SELECT row_number() OVER (ORDER BY e.decided_at DESC, e.id) AS n, e.category_id, e.paid_from, e.cash_register_id, e.bank_account_id
        FROM public.expenses e
        LEFT JOIN public.capture_results r ON r.company_id = e.company_id AND r.linked_expense_id = e.id
       WHERE e.company_id = c AND e.status = 'confirmed' AND e.id <> p_expense_id AND e.decided_at > now() - interval '1 year'
         AND ((v_supplier IS NOT NULL AND e.supplier_id = v_supplier)
              OR (v_ice IS NOT NULL AND r.reading ->> 'ice' = v_ice)
              OR (v_name IS NOT NULL AND (v_ice IS NULL OR nullif(r.reading ->> 'ice', '') IS NULL)
                  AND app._shop_name(r.reading ->> 'merchantName') = v_name))
       ORDER BY e.decided_at DESC, e.id
       LIMIT 5
    ), first AS (SELECT * FROM last WHERE n = 1),
    streak AS (
      -- how many in a row, from the latest: up to the first one that differs
      SELECT (SELECT coalesce(min(l.n) - 1, (SELECT count(*) FROM last)) FROM last l WHERE l.category_id IS DISTINCT FROM f.category_id) AS category,
             (SELECT coalesce(min(l.n) - 1, (SELECT count(*) FROM last)) FROM last l
               WHERE (l.paid_from, l.cash_register_id, l.bank_account_id) IS DISTINCT FROM (f.paid_from, f.cash_register_id, f.bank_account_id)) AS paid
        FROM first f
    )
    SELECT CASE WHEN s.category >= 2 AND EXISTS (SELECT 1 FROM public.expense_categories k WHERE k.company_id = c AND k.id = f.category_id AND k.active)
                THEN jsonb_build_object('id', f.category_id, 'times', s.category) END,
           CASE WHEN s.paid >= 2
                THEN jsonb_build_object('from', f.paid_from, 'cashRegisterId', f.cash_register_id, 'bankAccountId', f.bank_account_id, 'times', s.paid) END
      INTO v_category, v_paid
      FROM first f CROSS JOIN streak s;
    IF v_category IS NULL AND v_paid IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('shop', v_shown, 'category', v_category, 'paid', v_paid);
  END
  $$;

ALTER FUNCTION app._shop_name(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._shop_name(text) FROM PUBLIC;
ALTER FUNCTION app.expense_habit(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.expense_habit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.expense_habit(uuid) TO app_user;
