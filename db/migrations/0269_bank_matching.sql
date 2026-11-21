-- Date is a ranking/filter setting. Exact signed centimes remain mandatory.
ALTER TABLE public.companies ADD COLUMN bank_match_window_days integer NOT NULL DEFAULT 7
  CHECK (bank_match_window_days BETWEEN 0 AND 366);

-- A deposit confirmation can allocate one row to each constituent payment.
-- Composite FKs enforce the tenant for every target and preserve its history.
CREATE TABLE public.bank_matches (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  line_id uuid NOT NULL,
  payment_id uuid,
  expense_id uuid,
  movement_id uuid,
  deposit_id uuid,
  amount_centimes bigint NOT NULL CHECK (amount_centimes>0),
  action text NOT NULL CHECK (action IN ('link','clear','bounce')),
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  undone_by uuid,
  undone_at timestamptz,
  CHECK (num_nonnulls(payment_id,expense_id,movement_id)=1),
  CHECK (deposit_id IS NULL OR payment_id IS NOT NULL),
  CHECK (payment_id IS NOT NULL OR action='link'),
  CHECK ((undone_at IS NULL)=(undone_by IS NULL)),
  PRIMARY KEY (company_id,id),
  FOREIGN KEY (company_id,line_id) REFERENCES public.bank_statement_lines(company_id,id),
  FOREIGN KEY (company_id,payment_id) REFERENCES public.payments(company_id,id),
  FOREIGN KEY (company_id,deposit_id) REFERENCES public.bank_deposits(company_id,id),
  FOREIGN KEY (company_id,expense_id) REFERENCES public.expenses(company_id,id),
  FOREIGN KEY (company_id,movement_id) REFERENCES public.cash_movements(company_id,id),
  FOREIGN KEY (company_id,confirmed_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY (company_id,undone_by) REFERENCES public.memberships(company_id,user_id)
);
CREATE INDEX bank_matches_line ON public.bank_matches(company_id,line_id) WHERE undone_at IS NULL;
CREATE INDEX bank_matches_payment ON public.bank_matches(company_id,payment_id) WHERE undone_at IS NULL;
CREATE INDEX bank_matches_expense ON public.bank_matches(company_id,expense_id) WHERE undone_at IS NULL;
CREATE INDEX bank_matches_movement ON public.bank_matches(company_id,movement_id) WHERE undone_at IS NULL;
ALTER TABLE public.bank_matches OWNER TO app_owner;
ALTER TABLE public.bank_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_matches FORCE ROW LEVEL SECURITY;
CREATE POLICY company_bank ON public.bank_matches TO app_owner USING
  (company_id=(SELECT app.current_company_id()) AND (SELECT app.has_permission('bank.view')));
REVOKE ALL ON public.bank_matches FROM PUBLIC,app_user;
INSERT INTO public.audit_read_rules VALUES ('bank_matches','bank.view');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.bank_matches FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER immutable_match BEFORE UPDATE OR DELETE ON public.bank_matches FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('undone_by','undone_at');
CREATE TRIGGER immutable_match_truncate BEFORE TRUNCATE ON public.bank_matches FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- Only masked/public line text may contribute to ranking. Never return the raw
-- line, a partner name, or an instrument number as a match signal.
CREATE FUNCTION app.bank_proposals(p_line uuid) RETURNS TABLE
  (target_kind text,target_id uuid,amount_centimes bigint,reference_hit boolean,partner_hit boolean,days_apart integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  l public.bank_statement_lines;
  remaining numeric;
  window_days integer;
  tokens text[];
BEGIN
  PERFORM app.require_permission('bank.view');
  SELECT bl.* INTO l FROM public.bank_statement_lines bl JOIN public.bank_statements bs
    ON (bs.company_id,bs.id)=(bl.company_id,bl.statement_id)
    WHERE bl.company_id=c AND bl.id=p_line AND bs.status='balanced';
  IF NOT FOUND OR l.personal THEN RETURN; END IF;
  SELECT abs(l.amount_centimes::numeric)-coalesce(sum(m.amount_centimes),0) INTO remaining
    FROM public.bank_matches m WHERE m.company_id=c AND m.line_id=p_line AND m.undone_at IS NULL;
  IF remaining<=0 THEN RETURN; END IF;
  SELECT bank_match_window_days INTO window_days FROM public.companies WHERE id=c;
  tokens := regexp_split_to_array(lower(l.label),'[^[:alnum:]]+');
  RETURN QUERY
  WITH candidates(kind,id,amount,day,ref,name) AS (
    SELECT 'payment',p.id,p.amount_centimes-coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
      WHERE m.company_id=c AND m.payment_id=p.id AND m.action<>'bounce' AND m.undone_at IS NULL),0),
      coalesce(p.due_date,p.paid_on),p.instrument_number,coalesce(buyer.name,seller.name)
      FROM public.payments p
      LEFT JOIN public.customers buyer ON (buyer.company_id,buyer.id)=(c,p.customer_id)
      LEFT JOIN public.suppliers seller ON (seller.company_id,seller.id)=(c,p.supplier_id)
      WHERE p.company_id=c AND p.method<>'cash' AND p.status NOT IN ('bounced','cancelled')
        AND (p.direction='in')=(l.amount_centimes>0)
        AND (p.status='cleared' OR (p.status_changed_on<=l.booked_on AND NOT EXISTS (
          SELECT FROM public.bank_matches prior JOIN public.bank_statement_lines line
            ON (line.company_id,line.id)=(prior.company_id,prior.line_id)
          WHERE prior.company_id=c AND prior.payment_id=p.id AND prior.undone_at IS NULL AND line.booked_on>l.booked_on
        )))
    UNION ALL
    SELECT 'deposit',d.id,d.total_centimes,d.deposited_on,d.display_number,NULL
      FROM public.bank_deposits d WHERE d.company_id=c AND d.status='done' AND l.amount_centimes>0
        AND NOT EXISTS (SELECT FROM public.bank_deposit_lines dl
          JOIN public.payments p ON (p.company_id,p.id)=(c,dl.payment_id)
          WHERE dl.company_id=c AND dl.bank_deposit_id=d.id AND (dl.released OR p.status<>'deposited' OR EXISTS (
            SELECT FROM public.bank_matches m WHERE m.company_id=c AND m.payment_id=p.id AND m.undone_at IS NULL)))
    UNION ALL
    SELECT 'cash_movement',x.id,abs(x.amount_centimes::numeric)-coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id=c AND m.movement_id=x.id AND m.undone_at IS NULL),0),
      x.occurred_on,NULL,NULL FROM public.cash_movements x WHERE x.company_id=c AND x.kind IN ('to_bank','from_bank')
      AND (x.kind='to_bank')=(l.amount_centimes>0)
    UNION ALL
    SELECT 'expense',e.id,e.total_centimes-coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id=c AND m.expense_id=e.id AND m.undone_at IS NULL),0),
      e.expense_date,NULL,NULL FROM public.expenses e WHERE e.company_id=c AND e.status='confirmed'
      AND e.paid_from='bank' AND l.amount_centimes<0 AND app.has_permission('expenses.view')
  )
  SELECT x.kind,x.id,x.amount::bigint,
    coalesce(strpos(' '||array_to_string(tokens,' ')||' ',' '||array_to_string(regexp_split_to_array(lower(x.ref),'[^[:alnum:]]+'),' ')||' ')>0,false),
    coalesce(tokens && regexp_split_to_array(lower(x.name),'[^[:alnum:]]+'),false),
    abs(l.booked_on-x.day)
    FROM candidates x WHERE x.amount=remaining AND abs(l.booked_on-x.day)<=window_days
    ORDER BY 4 DESC,5 DESC,6,1,2;
END $$;
ALTER FUNCTION app.bank_proposals(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.bank_proposals(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bank_proposals(uuid) TO app_user;
