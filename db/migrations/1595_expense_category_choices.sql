-- 1595: expense categories for the "Dépenses" screen of Mosaid Finance (confirm a receipt approved in Capture).
--
-- Why a migration: an expense approved in Capture stays 'proposed' until app.confirm_expense, and with the books on
-- (ledger_settings.live) 0321 refuses the confirmation unless its category is linked to an active, postable account
-- (expense_category_account_required). Categories (0034) are never seeded and nothing can make one: no function, no op,
-- no screen. A write op must call one app.* function (api/test/registry-meta.test.ts), so the function is made here.
--
-- 1. app.expense_category_choices() (expenses.view): the active categories by name, whether the books are on, and for
--    each category whether 0321 would accept it. A definer read, because the person who confirms expenses does not always
--    hold ledger.view (admin): the answer says yes / no only, never which account.
-- 2. app.create_expense_category(name) (expenses.confirm, the right the 0034 policies already ask to write a category):
--    the same name again (letter case and extra spaces ignored) answers the same category, so a second tap or a retry never
--    makes a twin; an inactive one of that name becomes active again. It moves no money and links no account: the link
--    stays app.save_ledger_rule (ledger.setup, PIN).
--
-- Nothing else changes: app.confirm_expense, its PIN gate (1320) and the 0321 triggers are not touched. No row is
-- written, rewritten or deleted by this migration. Rollback: a new migration that drops the two functions.

CREATE FUNCTION app.expense_category_choices() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('expenses.view');
    RETURN jsonb_build_object(
      'accounting', coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company), false),
      'categories', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'hasAccount', EXISTS (
                 -- the rule app._require_expense_category_account (0321) looks for at confirmation
                 SELECT 1
                   FROM public.ledger_account_rules r
                   JOIN public.ledger_accounts a ON a.company_id = r.company_id AND a.id = r.account_id
                  WHERE r.company_id = v_company AND r.key = 'expense_default' AND r.scope_type = 'expense_category'
                    AND r.scope_id = c.id AND r.vat_rate_bp IS NULL AND a.active AND NOT a.is_group))
               ORDER BY lower(c.name), c.id)
          FROM public.expense_categories c
         WHERE c.company_id = v_company AND c.active), '[]'::jsonb));
  END
  $$;
ALTER FUNCTION app.expense_category_choices() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.expense_category_choices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.expense_category_choices() TO app_user;

CREATE FUNCTION app.create_expense_category(p_name text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_name    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    v_id      uuid;
    v_active  boolean;
  BEGIN
    PERFORM app.require_permission('expenses.confirm');
    IF v_name = '' OR length(v_name) > 80 OR v_name ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- One creation at a time per company: two taps with the same name find the first one's row.
    PERFORM pg_advisory_xact_lock(hashtextextended('expense_category:' || v_company::text, 0));
    SELECT c.id, c.active INTO v_id, v_active
      FROM public.expense_categories c
     WHERE c.company_id = v_company AND lower(btrim(regexp_replace(c.name, '\s+', ' ', 'g'))) = lower(v_name)
     ORDER BY c.active DESC, c.id
     LIMIT 1;
    IF v_id IS NULL THEN
      INSERT INTO public.expense_categories (company_id, name, icon)
      VALUES (v_company, v_name, 'icons/box.svg')
      RETURNING id INTO v_id;
    ELSIF NOT v_active THEN
      UPDATE public.expense_categories SET active = true WHERE company_id = v_company AND id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.create_expense_category(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_expense_category(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_expense_category(text) TO app_user;
