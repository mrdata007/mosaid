-- B3: no PDF bytes or clear RIB are stored. Coordinates are tenths of a millimetre.
-- The existing migration-login CLI records the immutable signer, timestamp and document (0951).
INSERT INTO public.legal_parameters(code,valid_from,value,source_url,source_date)
VALUES ('cheque_words_ar_confirmed',DATE '2026-12-01','{"speller":"0990"}',
  'https://github.com/mrdata007/mosaid/blob/main/docs/reviews/cheque-mots-arabe-echantillon.md',DATE '2026-12-01');

CREATE FUNCTION app.cheque_words_ar_confirmed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
  SELECT EXISTS (SELECT FROM public.legal_parameter_signoffs
    WHERE code='cheque_words_ar_confirmed' AND valid_from=DATE '2026-12-01' AND verified_at<=statement_timestamp())
$$;
ALTER FUNCTION app.cheque_words_ar_confirmed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.cheque_words_ar_confirmed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cheque_words_ar_confirmed() TO app_user;

-- All preparation paths, including callers of the original 0991 function, use this gate.
CREATE FUNCTION app._issued_words_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF NEW.words_lang='ar' AND NOT app.cheque_words_ar_confirmed() THEN RAISE EXCEPTION 'arabic_words_unconfirmed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER issued_words_approval BEFORE INSERT OR UPDATE OF words_lang ON public.issued_instruments
  FOR EACH ROW EXECUTE FUNCTION app._issued_words_guard();

CREATE TABLE public.instrument_layouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid REFERENCES public.companies(id),
  kind text NOT NULL CHECK (kind IN ('cheque','lcn')),
  bank_code text CHECK (bank_code ~ '^[0-9]{3}$'),
  form_w smallint GENERATED ALWAYS AS (CASE kind WHEN 'cheque' THEN 1750 ELSE 2000 END) STORED,
  form_h smallint GENERATED ALWAYS AS (CASE kind WHEN 'cheque' THEN 800 ELSE 1050 END) STORED,
  label text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('draft','measured','field_tested')),
  measured_from text NOT NULL,
  layout jsonb NOT NULL CHECK (layout->>'kind' = kind AND layout ?& ARRAY['kind','fields','protectedZones']),
  UNIQUE NULLS NOT DISTINCT (company_id,kind,bank_code,version)
);
INSERT INTO public.instrument_layouts(kind,label,version,status,measured_from,layout) VALUES
  ('cheque','Modèle BAM générique',1,'draft','BAM 12/G/06 p. 9, annex body outline (excluding stub), normalized to 175 × 80 mm',
    $bam${"kind":"cheque","fields":{"amount_digits":{"box":[1360,37,302,60], "fontSize":10,"minFontSize":7,"maxLines":1},
        "amount_words":{"box":[350,153,1130,104], "fontSize":10,"minFontSize":7,"maxLines":2,"line2X":70,"line2Right":1690},
        "payee":{"box":[235,280,1340,54], "fontSize":10,"minFontSize":7,"maxLines":1},
        "place":{"box":[1080,393,210,54], "fontSize":9,"minFontSize":7,"maxLines":1},
        "date":{"box":[1340,391,317,55], "fontSize":9,"minFontSize":7,"maxLines":1}},
        "protectedZones":{"10":[1280,459,458,155]}}$bam$::jsonb),
  ('lcn','Modèle BAM générique',1,'draft','BAM LC 41/DOMC/2007 p. 6, annex body outline excluding stub, normalized to 200 × 105 mm',
    $bam${"kind":"lcn","fields":{"drawer_name":{"box":[310,340,300,45], "fontSize":8,"minFontSize":6,"maxLines":1},
        "drawer_address":{"box":[300,389,305,75], "fontSize":8,"minFontSize":6,"maxLines":2},
        "payee":{"box":[1080,319,635,47], "fontSize":9,"minFontSize":7,"maxLines":1},
        "place_date":{"box":[832,408,595,52], "fontSize":9,"minFontSize":7,"maxLines":1},
        "due_date":{"box":[1470,405,465,57], "fontSize":9,"minFontSize":7,"maxLines":1},
        "amount_digits":{"box":[1500,510,360,55], "fontSize":10,"minFontSize":7,"maxLines":1},
        "amount_words":{"box":[1468,611,467,132], "fontSize":9,"minFontSize":7,"maxLines":3},
        "cause":{"box":[830,506,590,52], "fontSize":9,"minFontSize":7,"maxLines":1}},
        "protectedZones":{"10":[44,518,760,167], "14":[1455,778,505,170], "17":[595,45,1360,200]}}$bam$::jsonb);

CREATE TABLE public.printer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  kind text NOT NULL CHECK (kind IN ('cheque','lcn')),
  bank_scope text NOT NULL, printer text NOT NULL CHECK (length(btrim(printer)) BETWEEN 1 AND 80),
  layout_id uuid NOT NULL REFERENCES public.instrument_layouts(id),
  settings jsonb NOT NULL, accounts jsonb NOT NULL DEFAULT '{}', revision integer NOT NULL DEFAULT 1,
  scale_ok_at timestamptz, position_leaf_ok_at timestamptz,
  CHECK (position_leaf_ok_at IS NULL OR scale_ok_at IS NOT NULL),
  UNIQUE(company_id,id), UNIQUE(company_id,kind,bank_scope,printer)
);
CREATE TABLE public.print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  issued_instrument_id uuid, leaf_id uuid, book_id uuid,
  layout_id uuid NOT NULL REFERENCES public.instrument_layouts(id), layout_version integer NOT NULL,
  printer_profile_id uuid NOT NULL, profile_revision integer NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object' AND snapshot ?& ARRAY['mode','layout','profile','paper']),
  sha256 text CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  result text NOT NULL CHECK (result IN ('pending','ok','nothing_out','spoiled','test')),
  requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
  answered_by uuid, answered_at timestamptz, reprint_reason text,
  CHECK ((answered_at IS NULL)=(answered_by IS NULL)),
  CHECK (layout_version>0 AND profile_revision>0),
  CHECK (result<>'ok' OR sha256 IS NOT NULL),
  CHECK ((result='test' AND snapshot->>'mode' IN ('position','scale') AND issued_instrument_id IS NULL AND leaf_id IS NULL AND book_id IS NULL)
    OR (result<>'test' AND snapshot->>'mode'='live' AND issued_instrument_id IS NOT NULL AND leaf_id IS NOT NULL AND book_id IS NOT NULL)),
  FOREIGN KEY(company_id,requested_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY(company_id,answered_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY(company_id,printer_profile_id) REFERENCES public.printer_profiles(company_id,id),
  FOREIGN KEY(company_id,issued_instrument_id) REFERENCES public.issued_instruments(company_id,id),
  FOREIGN KEY(company_id,book_id,leaf_id) REFERENCES public.instrument_leaves(company_id,book_id,id),
  FOREIGN KEY(company_id,book_id) REFERENCES public.instrument_books(company_id,id)
);
CREATE INDEX print_jobs_paper ON public.print_jobs(company_id,issued_instrument_id,requested_at);
CREATE UNIQUE INDEX print_jobs_one_pending_leaf ON public.print_jobs(company_id,leaf_id) WHERE result='pending';

ALTER TABLE public.instrument_layouts OWNER TO app_owner;
ALTER TABLE public.instrument_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instrument_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY read_layout ON public.instrument_layouts FOR SELECT TO app_owner
  USING (company_id IS NULL OR company_id=app.current_company_id());
CREATE POLICY write_layout ON public.instrument_layouts FOR ALL TO app_owner
  USING (company_id=app.current_company_id()) WITH CHECK (company_id=app.current_company_id());
REVOKE ALL ON public.instrument_layouts FROM PUBLIC,app_user;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['printer_profiles','print_jobs'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner',t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY company_wall ON public.%I FOR ALL TO app_owner USING (company_id=app.current_company_id()) WITH CHECK (company_id=app.current_company_id())',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,app_user',t);
  END LOOP;
END $$;

-- A bank edit waits for in-flight profile users and invalidates even outstanding specimen confirmations.
-- Keep the old fingerprint until the issuer explicitly saves the new binding.
CREATE FUNCTION app._instrument_rib_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  UPDATE public.printer_profiles SET revision=revision+1, scale_ok_at=NULL, position_leaf_ok_at=NULL
    WHERE company_id=NEW.company_id AND accounts ? NEW.id::text;
  RETURN NEW;
END $$;
CREATE TRIGGER invalidate_instrument_calibration AFTER UPDATE OF rib_enc ON public.bank_accounts
  FOR EACH ROW WHEN (OLD.rib_enc IS DISTINCT FROM NEW.rib_enc) EXECUTE FUNCTION app._instrument_rib_changed();

-- Classify only 0991's cheque date rejection; validation, idempotency and money stay in 0991.
CREATE FUNCTION app.issued_save_for_api(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('cheques.prepare');
  BEGIN
    RETURN app.issued_save(p);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM='invalid_date' AND app._j_date(p,'issue_date')>app.today()
      AND EXISTS (SELECT 1 FROM public.instrument_books WHERE company_id=app.current_company_id()
        AND id=app._j_uuid(p,'book_id') AND kind='cheque') THEN
      RAISE EXCEPTION 'cheque_future_date';
    END IF;
    RAISE;
  END;
END $$;

-- Preparation needs only the company's city, including for a member without company.edit.
CREATE FUNCTION app.instrument_issue_place() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('cheques.prepare');
  RETURN (SELECT city FROM public.company_legal_details WHERE company_id=app.current_company_id());
END $$;

-- Only the API opens the envelope. Neither the key nor the RIB is in a registry op, profile or job.
CREATE FUNCTION app.instrument_print_account(p_book uuid)
RETURNS TABLE(account_id uuid, key_id uuid, wrapped_key text, cipher bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  RETURN QUERY SELECT a.id,k.id,k.wrapped_key,a.rib_enc FROM public.instrument_books b
    JOIN public.bank_accounts a ON (a.company_id,a.id)=(b.company_id,b.bank_account_id)
    JOIN public.company_file_keys k ON (k.company_id,k.id)=(a.company_id,a.rib_key_id)
    WHERE b.company_id=app.current_company_id() AND b.id=p_book AND a.active AND b.status<>'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
END $$;

-- New measurements are inserted as a new layout version. Both calibration and live booking select it the same way.
CREATE FUNCTION app._instrument_layout(p_kind text,p_code text) RETURNS public.instrument_layouts
LANGUAGE sql STABLE SET search_path=pg_catalog,app,public,pg_temp AS $$
  SELECT l FROM public.instrument_layouts l WHERE kind=p_kind AND (company_id IS NULL OR company_id=app.current_company_id())
    AND (bank_code IS NULL OR bank_code=p_code)
    ORDER BY (bank_code IS NOT NULL) DESC,(company_id IS NOT NULL) DESC,version DESC LIMIT 1
$$;
CREATE FUNCTION app.instrument_print_profile(p_book uuid,p_printer text,p_code text,p_rib_hash text,p_settings jsonb,p_default jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); b public.instrument_books; l public.instrument_layouts; p public.printer_profiles;
  scope text; fingerprint jsonb; family text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF length(btrim(p_printer)) NOT BETWEEN 1 AND 80 OR p_code !~ '^[0-9]{3}$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  SELECT * INTO b FROM public.instrument_books WHERE company_id=c AND id=p_book AND status<>'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT jsonb_build_object(a.id::text,encode(sha256(a.rib_enc),'hex')) INTO fingerprint
    FROM public.bank_accounts a WHERE a.company_id=c AND a.id=b.bank_account_id AND a.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF (fingerprint->>b.bank_account_id::text) IS DISTINCT FROM p_rib_hash THEN RAISE EXCEPTION 'stale'; END IF;
  scope:=coalesce(p_code,b.bank_account_id::text);
  family:=CASE WHEN p_code BETWEEN '101' AND '197' THEN 'Banque Populaire'
               WHEN p_code BETWEEN '360' AND '366' THEN 'Participative'
               ELSE (jsonb_build_object('007','Attijariwafa','011','Bank of Africa','013','BMCI','021','Crédit du Maroc',
                 '022','SGMB','225','CAM','230','CIH','350','Al Barid')->>p_code) END;
  l:=app._instrument_layout(b.kind,p_code);
  IF p_settings IS NOT NULL THEN
    INSERT INTO public.printer_profiles AS old(company_id,kind,bank_scope,printer,layout_id,settings,accounts)
      VALUES(c,b.kind,scope,btrim(p_printer),l.id,p_settings,fingerprint)
      ON CONFLICT(company_id,kind,bank_scope,printer) DO UPDATE SET
        revision=old.revision+((old.layout_id,old.settings) IS DISTINCT FROM (excluded.layout_id,excluded.settings)
          OR NOT old.accounts @> excluded.accounts)::int,
        scale_ok_at=CASE WHEN old.accounts @> excluded.accounts AND old.layout_id=excluded.layout_id
          AND (old.settings-ARRAY['dx','dy','nudges','nonEndossable'])=(excluded.settings-ARRAY['dx','dy','nudges','nonEndossable'])
          THEN old.scale_ok_at END,
        position_leaf_ok_at=CASE WHEN old.accounts @> excluded.accounts AND old.layout_id=excluded.layout_id
          AND old.settings=excluded.settings THEN old.position_leaf_ok_at END,
        accounts=old.accounts||excluded.accounts, settings=excluded.settings, layout_id=excluded.layout_id
      RETURNING * INTO p;
  ELSE
    SELECT * INTO p FROM public.printer_profiles WHERE company_id=c AND kind=b.kind AND bank_scope=scope AND printer=btrim(p_printer);
    -- A lookup never acknowledges a new RIB. Only an explicit save can bind it for fresh specimens.
  END IF;
  RETURN jsonb_build_object('id',p.id,'layoutId',l.id,'version',l.version,'layout',l.layout,'bankCode',p_code,'bankFamily',family,
    'settings',CASE WHEN p.layout_id=l.id THEN p.settings ELSE p_default END,
    'generic',l.bank_code IS NULL,
    'scaleOk',p.scale_ok_at IS NOT NULL AND p.layout_id=l.id AND p.accounts @> fingerprint,
    'calibrated',p.position_leaf_ok_at IS NOT NULL AND p.layout_id=l.id AND p.accounts @> fingerprint);
END $$;

CREATE FUNCTION app.instrument_specimen(p_profile uuid,p_mode text,p_lang text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); p public.printer_profiles; l public.instrument_layouts; paper jsonb; job uuid;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_mode NOT IN ('scale','position') OR p_lang NOT IN ('fr','ar') THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF p_lang='ar' AND NOT app.cheque_words_ar_confirmed() THEN RAISE EXCEPTION 'arabic_words_unconfirmed'; END IF;
  SELECT * INTO p FROM public.printer_profiles WHERE company_id=c AND id=p_profile FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF p_mode='position' AND p.scale_ok_at IS NULL THEN RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  SELECT * INTO STRICT l FROM public.instrument_layouts WHERE id=p.layout_id;
  paper:=jsonb_build_object('kind',p.kind,'lang',p_lang,'amountCentimes',123456,'words',app.cheque_amount_in_words(123456,p_lang),
    'arabicWordsConfirmed',p_lang='ar' AND app.cheque_words_ar_confirmed(),
    'payee',CASE p_lang WHEN 'ar' THEN 'نموذج' ELSE 'SPÉCIMEN' END,'place',CASE p_lang WHEN 'ar' THEN 'الرباط' ELSE 'Rabat' END,
    'issueDate',app.today(),'dueDate',app.today()+30,'drawerName',CASE p_lang WHEN 'ar' THEN 'نموذج' ELSE 'SPÉCIMEN' END,
    'drawerAddress',CASE p_lang WHEN 'ar' THEN 'عنوان تجريبي' ELSE 'Rue exemple' END,
    'cause',CASE p_lang WHEN 'ar' THEN 'بضائع' ELSE 'Marchandises' END,
    'draweeName',CASE p_lang WHEN 'ar' THEN 'نموذج' ELSE 'SPÉCIMEN' END,
    'draweeAddress',CASE p_lang WHEN 'ar' THEN 'عنوان تجريبي' ELSE 'Rue exemple' END,
    'draweeBranch',CASE p_lang WHEN 'ar' THEN 'وكالة تجريبية' ELSE 'Agence exemple' END);
  INSERT INTO public.print_jobs(company_id,layout_id,layout_version,printer_profile_id,profile_revision,snapshot,result,requested_by)
    VALUES(c,l.id,l.version,p.id,p.revision,jsonb_build_object('layout',l.layout,'profile',p.settings,'paper',paper,'mode',p_mode),
      'test',app.current_user_id()) RETURNING id INTO job;
  RETURN job;
END $$;

-- Called inside B4's authorized print_begin transaction, after its checks and leaf transition.
-- A person cannot manufacture a live job by submitting words, amount, a leaf number or render coordinates.
CREATE FUNCTION app._instrument_live_job(p_paper uuid,p_profile uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); i public.issued_instruments; p public.printer_profiles; l public.instrument_layouts;
  paper jsonb; job uuid;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  SELECT * INTO i FROM public.issued_instruments WHERE company_id=c AND id=p_paper FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF i.state<>'prepared' OR i.handwritten OR NOT EXISTS (SELECT 1 FROM public.instrument_leaves
      WHERE company_id=c AND book_id=i.book_id AND id=i.leaf_id AND issued_instrument_id=i.id AND state='printing' FOR UPDATE)
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF i.words_lang='ar' AND NOT app.cheque_words_ar_confirmed() THEN RAISE EXCEPTION 'arabic_words_unconfirmed'; END IF;
  SELECT pp.* INTO p FROM public.printer_profiles pp JOIN public.bank_accounts a ON a.company_id=pp.company_id
    AND a.id=i.bank_account_id AND a.active
    WHERE pp.company_id=c AND pp.id=p_profile AND pp.kind=i.kind
      AND pp.scale_ok_at IS NOT NULL AND pp.position_leaf_ok_at IS NOT NULL
      AND pp.accounts->>a.id::text=encode(sha256(a.rib_enc),'hex') FOR SHARE OF pp;
  IF NOT FOUND THEN RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  l:=app._instrument_layout(i.kind,p.bank_scope);
  IF l.id IS DISTINCT FROM p.layout_id THEN RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  paper:=jsonb_build_object('kind',i.kind,'lang',i.words_lang,'amountCentimes',i.amount_centimes,
    'arabicWordsConfirmed',i.words_lang='ar' AND app.cheque_words_ar_confirmed(),
    'words',app.cheque_amount_in_words(i.amount_centimes,i.words_lang),'payee',i.payee_name,'place',i.place,
    'issueDate',i.issue_date,'dueDate',i.due_date,'drawerName',i.drawer_name,'drawerAddress',i.drawer_address,'cause',i.cause);
  INSERT INTO public.print_jobs(company_id,issued_instrument_id,leaf_id,book_id,layout_id,layout_version,printer_profile_id,
    profile_revision,snapshot,result,requested_by)
    VALUES(c,i.id,i.leaf_id,i.book_id,l.id,l.version,p.id,p.revision,
      jsonb_build_object('layout',l.layout,'profile',p.settings,'paper',paper,'mode','live'),'pending',app.current_user_id())
    RETURNING id INTO job;
  RETURN job;
END $$;

-- Single or batch delivery locks a pending attempt until the rendered PDF digest is recorded.
CREATE FUNCTION app.instrument_print_open(p_job uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); j public.print_jobs; n text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  SELECT * INTO j FROM public.print_jobs WHERE company_id=c AND id=p_job AND requested_by=app.current_user_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF j.result NOT IN ('pending','test') OR j.sha256 IS NOT NULL THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF j.snapshot#>>'{paper,lang}'='ar' AND NOT app.cheque_words_ar_confirmed() THEN RAISE EXCEPTION 'arabic_words_unconfirmed'; END IF;
  IF j.result='pending' THEN
    SELECT f.number INTO n FROM public.instrument_leaves f JOIN public.issued_instruments i
      ON (i.company_id,i.id,i.leaf_id)=(f.company_id,f.issued_instrument_id,f.id)
      WHERE f.company_id=c AND f.id=j.leaf_id AND f.issued_instrument_id=j.issued_instrument_id AND f.book_id=j.book_id
        AND f.state='printing' AND i.state IN ('prepared','printed') FOR SHARE OF f,i;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  END IF;
  RETURN jsonb_build_object('snapshot',j.snapshot,'bookId',j.book_id,'number',n,'layoutId',j.layout_id,
    'profileId',j.printer_profile_id,'revision',j.profile_revision);
END $$;

CREATE FUNCTION app.instrument_print_delivered(p_job uuid,p_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  PERFORM app.instrument_print_open(p_job);
  UPDATE public.print_jobs SET sha256=p_hash WHERE company_id=app.current_company_id() AND id=p_job;
END $$;
CREATE FUNCTION app.instrument_specimen_confirm(p_job uuid,p_real_leaf boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); j public.print_jobs; p public.printer_profiles;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  SELECT * INTO j FROM public.print_jobs WHERE company_id=c AND id=p_job AND requested_by=app.current_user_id() AND result='test' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO STRICT p FROM public.printer_profiles WHERE company_id=c AND id=j.printer_profile_id FOR UPDATE;
  IF j.sha256 IS NULL OR p.revision<>j.profile_revision THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF j.snapshot->>'mode'='position' AND p_real_leaf IS NOT TRUE THEN RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  IF j.answered_at IS NOT NULL THEN RETURN; END IF;
  IF j.snapshot->>'mode'='scale' THEN
    UPDATE public.printer_profiles SET scale_ok_at=now() WHERE id=p.id;
  ELSIF p.scale_ok_at IS NOT NULL AND j.snapshot->>'mode'='position' THEN
    UPDATE public.printer_profiles SET position_leaf_ok_at=now() WHERE id=p.id;
  ELSE RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  UPDATE public.print_jobs SET answered_by=app.current_user_id(),answered_at=now() WHERE id=j.id;
END $$;

CREATE FUNCTION app._print_job_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF (to_jsonb(OLD)-ARRAY['result','sha256','answered_by','answered_at']) IS DISTINCT FROM
      (to_jsonb(NEW)-ARRAY['result','sha256','answered_by','answered_at'])
     OR (OLD.sha256 IS NOT NULL AND NEW.sha256 IS DISTINCT FROM OLD.sha256)
     OR (OLD.answered_at IS NOT NULL AND NEW IS DISTINCT FROM OLD)
     OR (OLD.result<>NEW.result AND (OLD.result<>'pending' OR NEW.result NOT IN ('ok','nothing_out','spoiled')))
    THEN RAISE EXCEPTION 'immutable_row'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER frozen BEFORE UPDATE ON public.print_jobs FOR EACH ROW EXECUTE FUNCTION app._print_job_immutable();
CREATE TRIGGER immutable_version BEFORE UPDATE ON public.instrument_layouts FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.instrument_layouts FOR EACH ROW
  WHEN (NEW.company_id IS NOT NULL) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.printer_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('accounts');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.print_jobs FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('snapshot');
DO $$
DECLARE t text; signature regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY['instrument_layouts','printer_profiles','print_jobs'] LOOP
    EXECUTE format('CREATE TRIGGER no_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable()',t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable()',t);
    INSERT INTO public.audit_read_rules(table_name,permission_code) VALUES(t,'cheques.issue');
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['app._instrument_layout(text,text)'::regprocedure,'app._instrument_live_job(uuid,uuid)'::regprocedure,
    'app._print_job_immutable()'::regprocedure,'app._issued_words_guard()'::regprocedure,'app._instrument_rib_changed()'::regprocedure] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,app_user',signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['app.issued_save_for_api(jsonb)'::regprocedure,'app.instrument_print_account(uuid)'::regprocedure,
    'app.instrument_issue_place()'::regprocedure,'app.instrument_print_profile(uuid,text,text,text,jsonb,jsonb)'::regprocedure,
    'app.instrument_specimen(uuid,text,text)'::regprocedure,
    'app.instrument_print_open(uuid)'::regprocedure,'app.instrument_print_delivered(uuid,text)'::regprocedure,
    'app.instrument_specimen_confirm(uuid,boolean)'::regprocedure] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user',signature);
  END LOOP;
END $$;
