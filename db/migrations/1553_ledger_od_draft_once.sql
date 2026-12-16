-- A balanced OD suggestion has one shared amount. Only the existing manual
-- entry command may post it, using the draft id as its separate client event.
CREATE TABLE IF NOT EXISTS public.ledger_od_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  entry_date date NOT NULL,
  debit_account_id uuid NOT NULL,
  credit_account_id uuid NOT NULL,
  amount_centimes bigint NOT NULL CHECK (amount_centimes BETWEEN 1 AND 9999999999999),
  CHECK (debit_account_id <> credit_account_id),
  FOREIGN KEY (company_id, debit_account_id) REFERENCES public.ledger_accounts(company_id, id),
  FOREIGN KEY (company_id, credit_account_id) REFERENCES public.ledger_accounts(company_id, id)
);
CREATE OR REPLACE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ledger_od_drafts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE INDEX IF NOT EXISTS ledger_od_drafts_recent ON public.ledger_od_drafts(company_id, created_at DESC, id);
ALTER TABLE public.ledger_od_drafts OWNER TO app_owner;
ALTER TABLE public.ledger_od_drafts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ledger_od_drafts_select ON public.ledger_od_drafts;
CREATE POLICY ledger_od_drafts_select ON public.ledger_od_drafts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('ledger.view'))
    AND (SELECT app.has_permission('ledger.post_manual')));
REVOKE ALL ON public.ledger_od_drafts FROM PUBLIC, app_user;
GRANT SELECT ON public.ledger_od_drafts TO app_user;

CREATE OR REPLACE FUNCTION app.ledger_od_draft_once(p_event uuid, p_date date, p_debit uuid, p_credit uuid, p_amount bigint)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  actor uuid := app.current_user_id();
  account_count integer;
  h text;
  v uuid;
BEGIN
  PERFORM app.require_permission('ledger.view');
  PERFORM app.require_permission('ledger.post_manual');
  h := md5(jsonb_build_array(actor, p_date, p_debit, p_credit, p_amount)::text);
  v := app._event_begin(p_event, 'ledger_od_draft', h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF p_amount IS NULL OR p_amount NOT BETWEEN 1 AND 9999999999999 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  PERFORM 1 FROM public.ledger_settings s WHERE s.company_id = c AND s.live AND p_date >= s.books_start FOR SHARE;
  IF NOT FOUND OR p_date > app.today() OR NOT EXISTS (
    SELECT 1 FROM public.ledger_journals j WHERE j.company_id = c AND j.code = 'OD'
  ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  PERFORM 1 FROM public.fiscal_periods p
    JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
    WHERE p.company_id = c AND p_date BETWEEN p.start_date AND p.end_date
      AND p.status = 'open' AND y.status = 'open' FOR SHARE OF p, y;
  IF NOT FOUND THEN RAISE EXCEPTION 'period_locked'; END IF;
  PERFORM 1 FROM public.ledger_accounts a
    WHERE a.company_id = c AND a.id IN (p_debit, p_credit)
      AND a.active AND NOT a.is_group AND NOT a.technical AND a.from_template AND a.partner_kind IS NULL
      AND a.code ~ '^(6125[1-4]|6131[1-6])$'
      AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules r
        WHERE r.company_id = c AND r.account_id = a.id AND r.key NOT IN ('expense_default', 'expense_category'))
    ORDER BY a.id FOR SHARE;
  GET DIAGNOSTICS account_count = ROW_COUNT;
  IF account_count <> 2 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  INSERT INTO public.ledger_od_drafts(company_id, created_by, entry_date, debit_account_id, credit_account_id, amount_centimes)
    VALUES (c, actor, p_date, p_debit, p_credit, p_amount) RETURNING id INTO v;
  RETURN app._event_end(p_event, 'ledger_od_draft', h, v);
END
$$;
ALTER FUNCTION app.ledger_od_draft_once(uuid,date,uuid,uuid,bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_od_draft_once(uuid,date,uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_od_draft_once(uuid,date,uuid,uuid,bigint) TO app_user;
