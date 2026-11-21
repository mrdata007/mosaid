-- Only reconciliation facts are written here. The existing payment function
-- owns the state transition, status history and allocation releases.
ALTER TABLE public.bank_matches ADD COLUMN signals text[] NOT NULL DEFAULT '{}';

ALTER TABLE public.bank_statement_lines ADD COLUMN accountant_review boolean NOT NULL DEFAULT false;
DROP TRIGGER immutable_line ON public.bank_statement_lines;
CREATE TRIGGER immutable_line BEFORE UPDATE ON public.bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('personal','accountant_review');

-- Recognizable non-B1 transactions are set aside at import. An unrecognized
-- label can still be sent to the accountant by a person.
CREATE FUNCTION app._bank_accountant_label(p_label text) RETURNS boolean
  LANGUAGE sql IMMUTABLE STRICT SET search_path=app,public,pg_temp AS $$
  SELECT translate(lower(p_label),'àâéèêëîïôùûç','aaeeeeiiouuc') ~
    '\m(agios|cnss|impots?|taxe[s]?|escompte|echeance[[:space:]]+(de[[:space:]]+)?(pret|credit|emprunt))\M'
$$;
CREATE FUNCTION app._bank_classify_line() RETURNS trigger
  LANGUAGE plpgsql SET search_path=app,public,pg_temp AS $$
BEGIN
  NEW.accountant_review := app._bank_accountant_label(NEW.label);
  RETURN NEW;
END $$;
ALTER FUNCTION app._bank_accountant_label(text) OWNER TO app_owner;
ALTER FUNCTION app._bank_classify_line() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._bank_accountant_label(text),app._bank_classify_line() FROM PUBLIC;
CREATE TRIGGER classify_bank_line BEFORE INSERT ON public.bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION app._bank_classify_line();

CREATE FUNCTION app._bank_apply_item(l public.bank_statement_lines,p_kind text,p_id uuid,p_amount bigint,p_action text,p_deposit uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=app,public,pg_temp AS $$
DECLARE
  p public.payments;
  face bigint;
  available numeric;
  incoming boolean;
  c uuid := app.current_company_id();
BEGIN
  IF p_id IS NULL OR p_amount IS NULL OR p_amount<=0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  CASE p_kind
  WHEN 'payment' THEN
    p := app._payment_for(p_id);
    face := p.amount_centimes;
    incoming := p.direction='in';
    IF p.method='cash' OR p.status IN ('cancelled','bounced') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    CASE p_action
    WHEN 'link' THEN
      IF p.status<>'cleared' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    WHEN 'clear','bounce' THEN
      IF p.method NOT IN ('cheque','lcn') OR p_amount<>face THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      IF p_action='bounce' THEN incoming := NOT incoming; END IF;
    ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
  WHEN 'cash_movement' THEN
    SELECT abs(x.amount_centimes),x.kind='to_bank' INTO face,incoming FROM public.cash_movements x
      WHERE x.company_id=c AND x.id=p_id AND x.kind IN ('to_bank','from_bank');
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  WHEN 'expense' THEN
    PERFORM app.require_permission('expenses.view');
    SELECT e.total_centimes,false INTO face,incoming FROM public.expenses e
      WHERE e.company_id=c AND e.id=p_id AND e.status='confirmed' AND e.paid_from='bank';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  ELSE RAISE EXCEPTION 'invalid_input';
  END CASE;
  IF p_kind<>'payment' AND p_action IS DISTINCT FROM 'link' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF incoming<>(l.amount_centimes>0) THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  SELECT face-coalesce(sum(m.amount_centimes),0) INTO available FROM public.bank_matches m WHERE m.company_id=c
    AND m.undone_at IS NULL AND (m.action='bounce')=(p_action='bounce')
    AND ((p_kind='payment' AND m.payment_id=p_id) OR (p_kind='expense' AND m.expense_id=p_id)
      OR (p_kind='cash_movement' AND m.movement_id=p_id));
  IF p_amount>available THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_action IN ('clear','bounce') THEN
    PERFORM app.set_payment_status(p_id,CASE WHEN p_action='clear' THEN 'cleared'::app.payment_status ELSE 'bounced'::app.payment_status END,l.booked_on);
  END IF;
  INSERT INTO public.bank_matches(company_id,line_id,payment_id,expense_id,movement_id,deposit_id,
    amount_centimes,action,confirmed_by,signals)
    VALUES(c,l.id,CASE WHEN p_kind='payment' THEN p_id END,CASE WHEN p_kind='expense' THEN p_id END,
      CASE WHEN p_kind='cash_movement' THEN p_id END,p_deposit,p_amount,p_action,app.current_user_id(),
      ARRAY[CASE WHEN p_amount=available THEN 'full_remaining_amount' ELSE 'partial_amount' END]);
END $$;

CREATE FUNCTION app.bank_confirm_once(p_event uuid,p_line uuid,p_items jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  h text := encode(sha256(convert_to(jsonb_build_array(p_line,p_items)::text,'UTF8')),'hex');
  result uuid;
  l public.bank_statement_lines;
  s public.bank_statements;
  remaining numeric;
  item jsonb;
  amount bigint;
  target uuid;
  d public.bank_deposits;
  member record;
  n integer := 0;
  slip_total numeric;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  result := app._event_begin(p_event,'bank_confirm',h);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
  -- Serializes competing lines using the same target, including a payment
  -- reached through a slip. External payment operations use _payment_for.
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO l FROM public.bank_statement_lines x WHERE x.company_id=c AND x.id=p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO s FROM public.bank_statements x WHERE x.company_id=c AND x.id=l.statement_id FOR UPDATE;
  IF s.status<>'balanced' OR l.accountant_review THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  SELECT abs(l.amount_centimes::numeric)-coalesce(sum(m.amount_centimes),0) INTO remaining
    FROM public.bank_matches m WHERE m.company_id=c AND m.line_id=l.id AND m.undone_at IS NULL;
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR coalesce(item->>'amount','') !~ '^[1-9][0-9]{0,18}$'
       OR (item->>'id') IS NULL OR (item->>'action') IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
    target := (item->>'id')::uuid; amount := (item->>'amount')::bigint;
    IF amount>remaining THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    remaining := remaining-amount;
    IF item->>'kind'='deposit' THEN
      SELECT * INTO d FROM public.bank_deposits x WHERE x.company_id=c AND x.id=target AND x.status='done';
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      IF item->>'action'<>'clear' OR amount<>d.total_centimes THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      slip_total:=0;
      FOR member IN SELECT dl.payment_id,dl.amount_centimes FROM public.bank_deposit_lines dl
        WHERE dl.company_id=c AND dl.bank_deposit_id=d.id AND NOT dl.released ORDER BY dl.payment_id LOOP
        n:=n+1;
        IF n>50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        slip_total:=slip_total+member.amount_centimes;
        PERFORM app._bank_apply_item(l,'payment',member.payment_id,member.amount_centimes,'clear',d.id);
      END LOOP;
      IF slip_total<>amount THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    ELSE
      n:=n+1;
      IF n>50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
      PERFORM app._bank_apply_item(l,item->>'kind',target,amount,item->>'action',NULL);
    END IF;
  END LOOP;
  IF remaining=0 AND NOT EXISTS (SELECT FROM public.bank_statement_lines x WHERE x.company_id=c AND x.statement_id=s.id
    AND abs(x.amount_centimes::numeric)<>(SELECT coalesce(sum(m.amount_centimes),0) FROM public.bank_matches m
      WHERE m.company_id=c AND m.line_id=x.id AND m.undone_at IS NULL)) THEN
    UPDATE public.bank_statements SET status='reconciled' WHERE company_id=c AND id=s.id;
  END IF;
  RETURN app._event_end(p_event,'bank_confirm',h,l.id);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'invalid_input';
END $$;

CREATE FUNCTION app.bank_undo_once(p_event uuid,p_match uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  h text := md5(p_match::text);
  v uuid;
  m public.bank_matches;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  v:=app._event_begin(p_event,'bank_undo',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO m FROM public.bank_matches WHERE company_id=c AND id=p_match FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  -- A status-changing undo needs a money decision. Never silently leave a
  -- posted clearance or a released allocation behind a successful undo.
  IF m.undone_at IS NOT NULL OR m.action<>'link' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  UPDATE public.bank_matches SET undone_at=now(),undone_by=app.current_user_id() WHERE company_id=c AND id=p_match;
  UPDATE public.bank_statements s SET status='balanced' FROM public.bank_statement_lines l
    WHERE l.company_id=c AND l.id=m.line_id AND s.company_id=c AND s.id=l.statement_id AND s.status='reconciled';
  RETURN app._event_end(p_event,'bank_undo',h,p_match);
END $$;

ALTER FUNCTION app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid) FROM PUBLIC;
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.bank_confirm_once(uuid,uuid,jsonb)','app.bank_undo_once(uuid,uuid)'] LOOP
    EXECUTE 'ALTER FUNCTION '||fn||' OWNER TO app_owner';
    EXECUTE 'REVOKE ALL ON FUNCTION '||fn||' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION '||fn||' TO app_user';
  END LOOP;
END $$;

-- Display-only account projection also available to bank readers who cannot
-- manage an account. No key, ciphertext or account number enters the grid.
CREATE FUNCTION app.statement_accounts() RETURNS TABLE(id uuid,label text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('bank.view');
  RETURN QUERY SELECT a.id,a.label FROM public.bank_accounts a WHERE a.company_id=app.current_company_id() AND a.active ORDER BY a.label,a.id;
END $$;

CREATE FUNCTION app.bank_line_choices(p_line uuid) RETURNS TABLE(target_kind text,target_id uuid,amount_centimes bigint,
  reference_hit boolean,partner_hit boolean,days_apart integer,action text,reference text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id();
BEGIN
  PERFORM app.require_permission('bank.view');
  IF EXISTS (SELECT FROM public.bank_statement_lines l WHERE l.company_id=c AND l.id=p_line AND l.accountant_review) THEN RETURN; END IF;
  RETURN QUERY SELECT x.*,CASE WHEN x.target_kind='deposit' OR
    (p.method IN ('cheque','lcn') AND p.status IN ('recorded','deposited')) THEN 'clear' ELSE 'link' END,
    coalesce(d.display_number,p.year||'/'||p.number,e.year||'/'||e.number,m.seq::text)
    FROM app.bank_proposals(p_line) x
    LEFT JOIN public.payments p ON p.company_id=c AND x.target_kind='payment' AND p.id=x.target_id
    LEFT JOIN public.bank_deposits d ON d.company_id=c AND x.target_kind='deposit' AND d.id=x.target_id
    LEFT JOIN public.expenses e ON e.company_id=c AND x.target_kind='expense' AND e.id=x.target_id
    LEFT JOIN public.cash_movements m ON m.company_id=c AND x.target_kind='cash_movement' AND m.id=x.target_id
    ORDER BY x.reference_hit DESC,x.partner_hit DESC,x.days_apart,x.target_kind,x.target_id;
  -- A returned instrument on the opposite side must have an exact amount,
  -- an explicit rejection and its instrument reference on a non-private line.
  RETURN QUERY SELECT 'payment'::text,p.id,p.amount_centimes,true,false,abs(p.status_changed_on-l.booked_on),
    'bounce'::text,p.year||'/'||p.number
    FROM public.bank_statement_lines l JOIN public.bank_statements s ON (s.company_id,s.id)=(c,l.statement_id)
    JOIN public.payments p ON p.company_id=c AND p.method IN ('cheque','lcn') AND p.status IN ('recorded','deposited','cleared')
    JOIN public.companies co ON co.id=c
    WHERE l.company_id=c AND l.id=p_line AND NOT l.personal AND s.status='balanced'
      AND (p.direction='out')=(l.amount_centimes>0) AND abs(l.amount_centimes::numeric)=p.amount_centimes
      AND l.label ~* '\m(rejet|impayé|impaye|retour)\M'
      AND lower(p.instrument_number)=ANY(regexp_split_to_array(lower(l.label),'[^[:alnum:]]+'))
      AND l.booked_on BETWEEN p.status_changed_on AND p.status_changed_on+co.bank_match_window_days
      AND NOT EXISTS(SELECT FROM public.bank_matches bm WHERE bm.company_id=c AND bm.line_id=l.id AND bm.undone_at IS NULL)
    ORDER BY p.id;
END $$;

CREATE FUNCTION app.bank_line_matches(p_line uuid) RETURNS TABLE(id uuid,target_kind text,target_id uuid,amount_centimes bigint,action text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('bank.view');
  RETURN QUERY SELECT m.id,CASE WHEN m.payment_id IS NOT NULL THEN 'payment' WHEN m.expense_id IS NOT NULL THEN 'expense' ELSE 'cash_movement' END,
    coalesce(m.payment_id,m.expense_id,m.movement_id),m.amount_centimes,m.action FROM public.bank_matches m
    WHERE m.company_id=app.current_company_id() AND m.line_id=p_line AND m.undone_at IS NULL
      AND (m.expense_id IS NULL OR app.has_permission('expenses.view')) ORDER BY m.confirmed_at,m.id;
END $$;

CREATE FUNCTION app.bank_mark_personal_once(p_event uuid,p_line uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE h text:=md5(p_line::text); v uuid;
BEGIN
  PERFORM app.require_permission('bank.import');
  v:=app._event_begin(p_event,'bank_mark_personal',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  UPDATE public.bank_statement_lines SET personal=true WHERE company_id=app.current_company_id() AND id=p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN app._event_end(p_event,'bank_mark_personal',h,p_line);
END $$;

CREATE FUNCTION app.bank_void_once(p_event uuid,p_statement uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); h text:=md5(p_statement::text); v uuid; s public.bank_statements;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  v:=app._event_begin(p_event,'bank_void',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO s FROM public.bank_statements WHERE company_id=c AND id=p_statement FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text||s.account_id::text,268));
  IF s.status='void' OR EXISTS(SELECT FROM public.bank_statement_lines l JOIN public.bank_matches m ON (m.company_id,m.line_id)=(c,l.id)
    WHERE l.company_id=c AND l.statement_id=s.id AND m.undone_at IS NULL) OR
    (s.status IN ('balanced','reconciled') AND EXISTS(SELECT FROM public.bank_statements other WHERE other.company_id=c AND other.account_id=s.account_id
      AND other.id<>s.id AND other.period_start>s.period_end AND other.status IN ('balanced','reconciled'))) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  UPDATE public.bank_statements SET status='void' WHERE company_id=c AND id=s.id;
  RETURN app._event_end(p_event,'bank_void',h,s.id);
END $$;
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.statement_accounts()','app.bank_line_choices(uuid)','app.bank_line_matches(uuid)',
    'app.bank_mark_personal_once(uuid,uuid)','app.bank_void_once(uuid,uuid)'] LOOP
    EXECUTE 'ALTER FUNCTION '||fn||' OWNER TO app_owner';
    EXECUTE 'REVOKE ALL ON FUNCTION '||fn||' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION '||fn||' TO app_user';
  END LOOP;
END $$;

CREATE FUNCTION app.bank_accountant_once(p_event uuid,p_line uuid,p_flag boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); h text:=md5(jsonb_build_array(p_line,p_flag)::text); v uuid;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  v:=app._event_begin(p_event,'bank_accountant',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF p_flag IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  IF EXISTS (SELECT FROM public.bank_matches m WHERE m.company_id=c AND m.line_id=p_line AND m.undone_at IS NULL) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF NOT p_flag AND EXISTS (SELECT FROM public.bank_statement_lines l WHERE l.company_id=c AND l.id=p_line
    AND app._bank_accountant_label(l.label)) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  UPDATE public.bank_statement_lines SET accountant_review=p_flag WHERE company_id=c AND id=p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN app._event_end(p_event,'bank_accountant',h,p_line);
END $$;

CREATE FUNCTION app.bank_accountant_flag(p_line uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
  SELECT EXISTS (SELECT FROM public.bank_statement_lines WHERE company_id=app.current_company_id() AND id=p_line
    AND accountant_review AND app.has_permission('bank.view'))
$$;

CREATE FUNCTION app.bank_window_once(p_event uuid,p_days integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); h text:=md5(p_days::text); v uuid;
BEGIN
  PERFORM app.require_permission('company.edit');
  IF p_days IS NULL OR p_days NOT BETWEEN 0 AND 366 THEN RAISE EXCEPTION 'invalid_input'; END IF;
  v:=app._event_begin(p_event,'bank_window',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  UPDATE public.companies SET bank_match_window_days=p_days WHERE id=c;
  RETURN app._event_end(p_event,'bank_window',h,c);
END $$;

DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.bank_accountant_once(uuid,uuid,boolean)','app.bank_accountant_flag(uuid)','app.bank_window_once(uuid,integer)'] LOOP
    EXECUTE 'ALTER FUNCTION '||fn||' OWNER TO app_owner';
    EXECUTE 'REVOKE ALL ON FUNCTION '||fn||' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION '||fn||' TO app_user';
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION app.bank_proposals(uuid) FROM app_user;
