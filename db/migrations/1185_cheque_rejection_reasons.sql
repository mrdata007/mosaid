-- 1185 (W4-7b, MONEY - Fable review): structured rejection reasons for cheques and LCN.
--
-- 1. Reference table `public.instrument_rejection_reasons`:
--    Official Bank Al-Maghrib circular 5/G/97 cheque rejection reasons + common Moroccan LCN
--    rejection reasons + 'autre' (requires free-text detail). Global read-only reference data
--    (RLS enabled, owned by app_owner, immutable trigger, read via app.instrument_rejection_reasons_list).
-- 2. Columns added:
--    - public.issued_instruments.reject_reason_code (FK to instrument_rejection_reasons)
--    - public.payments.reject_reason_code (FK to instrument_rejection_reasons)
--    - public.payments.reject_reason (free-text detail or canonical label)
--    Trigger `payments_immutable` updated to allow reject_reason_code and reject_reason alongside
--    status and status_changed_on.
-- 3. Restated functions (APPLIED LAST rule):
--    - app.set_payment_status           <- 0035_plan3_final_fixes.sql:531
--      (+ optional p_reason_code, p_reason_detail; old 3-arg signature replaced with defaulted 5-arg)
--    - app.set_payment_status_once      <- 1170_issued_paper_generic_status_guard.sql:20 (PR #292)
--      (PRESERVES PR #292 `issued_paper_managed` guard verbatim; + optional p_reason_code, p_reason_detail)
--    - app.instruments_portfolio        <- 0167_instrument_portfolio.sql:303
--      (+ reject_reason_code, reject_reason columns)

CREATE TABLE public.instrument_rejection_reasons (
  code            text PRIMARY KEY CHECK (code ~ '^[a-z0-9_]{2,60}$'),
  applies_to      text NOT NULL CHECK (applies_to IN ('cheque', 'lcn', 'both')),
  circular_ref    text CHECK (circular_ref IS NULL OR char_length(circular_ref) <= 60),
  label_fr        text NOT NULL CHECK (char_length(label_fr) BETWEEN 1 AND 200),
  label_ar        text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 200),
  requires_detail boolean NOT NULL DEFAULT false,
  sort_order      integer NOT NULL
);

ALTER TABLE public.instrument_rejection_reasons OWNER TO app_owner;
ALTER TABLE public.instrument_rejection_reasons ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.instrument_rejection_reasons FROM PUBLIC, app_user;

INSERT INTO public.instrument_rejection_reasons (code, applies_to, circular_ref, label_fr, label_ar, sort_order, requires_detail) VALUES
  -- BAM circular 5/G/97 cheque rejection reasons
  ('absence_ou_insuffisance_provision',   'cheque', 'BAM 5/G/97', 'Absence ou insuffisance de provision',                                   'انعدام أو عدم كفاية المؤونة',                                     10, false),
  ('opposition_perte',                    'cheque', 'BAM 5/G/97', 'Opposition pour perte',                                                  'التعرض بسبب الضياع',                                              20, false),
  ('opposition_vol',                      'cheque', 'BAM 5/G/97', 'Opposition pour vol',                                                    'التعرض بسبب السرقة',                                              30, false),
  ('opposition_utilisation_frauduleuse',  'cheque', 'BAM 5/G/97', 'Opposition pour utilisation frauduleuse ou falsification',               'التعرض بسبب الاستعمال التدليسي أو التزوير',                       40, false),
  ('opposition_redressement_liquidation', 'cheque', 'BAM 5/G/97', 'Opposition pour redressement ou liquidation judiciaire du porteur',      'التعرض بسبب التسوية أو التصفية القضائية للحامل',                  50, false),
  ('compte_cloture',                      'both',   'BAM 5/G/97', 'Compte clôturé',                                                         'حساب مغلق',                                                       60, false),
  ('compte_bloque_saisie',                'both',   'BAM 5/G/97', 'Compte bloqué ou saisie-arrêt',                                          'حساب مجمد أو محجوز عليه',                                         70, false),
  ('signature_non_conforme',              'cheque', 'BAM 5/G/97', 'Signature non conforme ou absente',                                      'توقيع غير مطابق أو غائب',                                         80, false),
  ('vice_forme',                          'both',   'BAM 5/G/97', 'Vice de forme ou mention obligatoire manquante',                         'عيب شكلي أو بيان إلزامي ناقص',                                    90, false),
  ('prescrit',                            'cheque', 'BAM 5/G/97', 'Chèque prescrit',                                                        'شيك متقادم',                                                     100, false),
  ('endossement_irregulier',              'both',   'BAM 5/G/97', 'Endossement irrégulier',                                                 'تظهير غير نظامي',                                                110, false),
  -- Common Moroccan LCN (lettre de change normalisée) rejection reasons
  ('lcn_provision_insuffisante',          'lcn',    'LCN',        'Provision insuffisante à l''échéance',                                   'عدم كفاية المؤونة عند الاستحقاق',                                120, false),
  ('lcn_non_domiciliee',                  'lcn',    'LCN',        'LCN non domiciliée ou domiciliation erronée',                            'كمبيالة غير موطّنة أو توطين خاطئ',                               130, false),
  ('lcn_ordre_non_payer',                 'lcn',    'LCN',        'Ordre de ne pas payer ou contestation du tiré',                          'أمر بعدم الأداء أو منازعة المسحوب عليه',                         140, false),
  ('lcn_non_acceptee',                    'lcn',    'LCN',        'Effet non accepté',                                                      'ورقة تجارية غير مقبولة',                                         150, false),
  ('lcn_echeance_inexacte',               'lcn',    'LCN',        'Échéance inexacte ou non échue',                                         'تاريخ استحقاق غير صحيح أو غير حالّ',                             160, false),
  ('lcn_signature_tire_non_conforme',     'lcn',    'LCN',        'Signature du tiré non conforme',                                         'توقيع المسحوب عليه غير مطابق',                                   170, false),
  -- Free-text "Autre"
  ('autre',                               'both',   NULL,         'Autre motif (préciser)',                                                 'سبب آخر (يرجى التحديد)',                                         999, true);

CREATE TRIGGER instrument_rejection_reasons_immutable
  BEFORE UPDATE OR DELETE ON public.instrument_rejection_reasons
  FOR EACH ROW EXECUTE FUNCTION app.tg_rule_defaults_immutable();

CREATE FUNCTION app.instrument_rejection_reasons_list(p_kind text DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF p_kind IS NOT NULL AND p_kind NOT IN ('cheque', 'lcn') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'code', r.code,
        'appliesTo', r.applies_to,
        'circularRef', r.circular_ref,
        'labelFr', r.label_fr,
        'labelAr', r.label_ar,
        'requiresDetail', r.requires_detail
      ) ORDER BY r.sort_order, r.code), '[]'::jsonb)
      FROM public.instrument_rejection_reasons r
      WHERE p_kind IS NULL OR r.applies_to IN ('both', p_kind)
    );
  END
  $$;

-- Helper: validate a structured rejection reason code + free-text detail for a given instrument kind.
-- Returns the normalized display reason text (never NULL when a code or detail is provided).
CREATE FUNCTION app._resolve_rejection_reason(p_kind text, p_code text, p_detail text) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    r public.instrument_rejection_reasons;
    v_detail text := nullif(btrim(p_detail), '');
  BEGIN
    IF char_length(v_detail) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_code IS NULL THEN
      RETURN v_detail;
    END IF;
    SELECT * INTO r FROM public.instrument_rejection_reasons x WHERE x.code = p_code;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind IS NOT NULL AND r.applies_to NOT IN ('both', p_kind) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.requires_detail AND v_detail IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.requires_detail THEN
      RETURN v_detail;
    END IF;
    IF v_detail IS NOT NULL
       AND v_detail <> r.label_fr
       AND left(v_detail, char_length(r.label_fr) + 3) <> r.label_fr || ' — ' THEN
      RETURN left(r.label_fr || ' — ' || v_detail, 500);
    END IF;
    RETURN coalesce(v_detail, r.label_fr);
  END
  $$;

ALTER TABLE public.issued_instruments
  ADD COLUMN reject_reason_code text REFERENCES public.instrument_rejection_reasons (code),
  ADD CHECK (reject_reason_code IS NULL OR outcome = 'rejected' OR payment_id IS NOT NULL),
  ADD CHECK (reject_reason_code <> 'autre' OR nullif(btrim(reject_reason), '') IS NOT NULL);

ALTER TABLE public.payments
  ADD COLUMN reject_reason_code text REFERENCES public.instrument_rejection_reasons (code),
  ADD COLUMN reject_reason text CHECK (reject_reason IS NULL OR (btrim(reject_reason) <> '' AND char_length(reject_reason) <= 500)),
  ADD CHECK ((reject_reason_code IS NULL AND reject_reason IS NULL) OR status = 'bounced'),
  ADD CHECK (reject_reason_code <> 'autre' OR nullif(btrim(reject_reason), '') IS NOT NULL);

DROP TRIGGER payments_immutable ON public.payments;
CREATE TRIGGER payments_immutable BEFORE UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('status', 'status_changed_on', 'reject_reason_code', 'reject_reason');

-- Restated from 0035_plan3_final_fixes.sql:531 (APPLIED LAST definition of app.set_payment_status).
-- Replaced 3-arg signature with 5-arg defaulted signature so existing 3-arg callers (0167, 0270) stay valid.
DROP FUNCTION app.set_payment_status(uuid, app.payment_status, date);
CREATE FUNCTION app.set_payment_status(
  p_payment_id uuid,
  p_status app.payment_status,
  p_on date,
  p_reason_code text DEFAULT NULL,
  p_reason_detail text DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
    v_ok boolean;
    v_reason text;
  BEGIN
    p := app._payment_for(p_payment_id);
    IF p_status IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_ok := CASE
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'recorded' THEN p_status IN ('deposited', 'cleared', 'bounced', 'cancelled')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'deposited' THEN p_status IN ('cleared', 'bounced')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'cleared' THEN p_status = 'bounced'
      WHEN p.method IN ('cash', 'transfer') AND p.status = 'cleared' THEN p_status = 'cancelled'
      ELSE false
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_on IS NULL OR p_on < p.status_changed_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_status <> 'bounced' AND (p_reason_code IS NOT NULL OR nullif(btrim(p_reason_detail), '') IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_status = 'bounced' THEN
      v_reason := app._resolve_rejection_reason(p.method::text, p_reason_code, p_reason_detail);
    END IF;
    UPDATE public.payments
       SET status = p_status,
           status_changed_on = p_on,
           reject_reason_code = CASE WHEN p_status = 'bounced' THEN p_reason_code ELSE reject_reason_code END,
           reject_reason = CASE WHEN p_status = 'bounced' THEN v_reason ELSE reject_reason END
     WHERE id = p.id;
    IF p_status IN ('bounced', 'cancelled') THEN
      UPDATE public.payment_allocations
         SET released_at = now(), released_by = app.current_user_id(), released_on = p_on
       WHERE company_id = p.company_id AND payment_id = p.id AND released_at IS NULL;
    END IF;
    IF p_status = 'cancelled' AND p.method = 'cash' THEN
      PERFORM app._post_cash(p.cash_register_id, 'reversal',
                             CASE p.direction WHEN 'in' THEN -p.amount_centimes ELSE p.amount_centimes END,
                             p_on, 'payment', p.id);
    END IF;
  END
  $$;

-- Restated from 1170_issued_paper_generic_status_guard.sql:20 (APPLIED LAST definition of app.set_payment_status_once, PR #292).
-- PRESERVES the PR #292 `issued_paper_managed` guard verbatim; adds optional p_reason_code and p_reason_detail.
DROP FUNCTION app.set_payment_status_once(uuid, uuid, text, app.payment_status, date);
CREATE FUNCTION app.set_payment_status_once(
  p_event uuid,
  p_payment_id uuid,
  p_direction text,
  p_status app.payment_status,
  p_on date,
  p_reason_code text DEFAULT NULL,
  p_reason_detail text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d text;
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM app.require_permission('payments.record');
    ELSIF p_direction = 'out' THEN
      PERFORM app.require_permission('supplier_payments.record');
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := CASE
      WHEN p_reason_code IS NULL AND nullif(btrim(p_reason_detail), '') IS NULL
        THEN md5(jsonb_build_array(p_payment_id, p_direction, p_status, p_on)::text)
      ELSE md5(jsonb_build_array(p_payment_id, p_direction, p_status, p_on, p_reason_code, nullif(btrim(p_reason_detail), ''))::text)
    END;
    v := app._event_begin(p_event, 'payment_status', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.direction INTO d FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id;
    IF d IS DISTINCT FROM p_direction THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1170 (P0-2): a handed-over paper's open outcome belongs to the cheque module.
    IF p_status IN ('bounced', 'cancelled') AND EXISTS (
         SELECT 1
           FROM public.issued_instruments i
           JOIN public.payments x ON x.company_id = i.company_id AND x.id = i.payment_id
          WHERE i.company_id = app.current_company_id() AND i.payment_id = p_payment_id
            AND i.state = 'given' AND x.status = ANY ('{recorded,deposited,cleared}'::app.payment_status[])) THEN
      RAISE EXCEPTION 'issued_paper_managed';
    END IF;
    PERFORM app.set_payment_status(p_payment_id, p_status, p_on, p_reason_code, p_reason_detail);
    RETURN app._event_end(p_event, 'payment_status', h, p_payment_id);
  END
  $$;

-- Restated from 0167_instrument_portfolio.sql:303 (APPLIED LAST definition of app.instruments_portfolio).
-- Adds reject_reason_code and reject_reason columns for bounced instruments.
DROP FUNCTION app.instruments_portfolio(jsonb);
CREATE FUNCTION app.instruments_portfolio(p jsonb)
  RETURNS TABLE (payment_id uuid, direction text, method app.payment_method, year integer, number integer,
                 instrument_number text, bank_name text, drawer_name text, amount_centimes bigint, paid_on date,
                 due_date date, agreed_due_date date, status app.payment_status, status_changed_on date,
                 partner_id uuid, partner_name text, days_late integer, bank_deposit_id uuid,
                 bank_deposit_status text, bank_deposit_number text,
                 reject_reason_code text, reject_reason text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_dir text;
    v_due text;
    v_as_of date;
    v_statuses app.payment_status[];
    v_customer uuid;
    v_supplier uuid;
    v_depositable boolean;
    v_week_end date;
  BEGIN
    PERFORM app.require_member();
    IF p IS NULL OR jsonb_typeof(p) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k
                   WHERE k NOT IN ('direction', 'statuses', 'due', 'customer_id', 'supplier_id', 'depositable', 'as_of')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_dir := coalesce(p ->> 'direction', 'in');
    IF v_dir = 'in' THEN
      PERFORM app.require_permission('payments.view');
    ELSIF v_dir = 'out' THEN
      PERFORM app.require_permission('supplier_payments.view');
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_due := p ->> 'due';
    IF v_due IS NOT NULL AND v_due NOT IN ('week', 'late', 'bounced') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v_as_of := coalesce((p ->> 'as_of')::date, app.today());
      v_customer := (p ->> 'customer_id')::uuid;
      v_supplier := (p ->> 'supplier_id')::uuid;
      v_depositable := coalesce((p ->> 'depositable')::boolean, false);
      IF p ? 'statuses' AND jsonb_typeof(p -> 'statuses') = 'array' THEN
        v_statuses := ARRAY(SELECT x::app.payment_status FROM jsonb_array_elements_text(p -> 'statuses') x);
      ELSIF p ? 'statuses' AND jsonb_typeof(p -> 'statuses') <> 'null' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format OR invalid_parameter_value THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    v_week_end := v_as_of + (7 - extract(isodow FROM v_as_of)::integer);
    RETURN QUERY
      SELECT x.id, x.direction, x.method, x.year, x.number, x.instrument_number, x.bank_name, x.drawer_name,
             x.amount_centimes, x.paid_on, coalesce(x.due_date, x.paid_on), x.due_date, x.status, x.status_changed_on,
             coalesce(x.customer_id, x.supplier_id), coalesce(c.name, s.name),
             CASE WHEN x.status IN ('recorded', 'deposited') AND coalesce(x.due_date, x.paid_on) < v_as_of
                  THEN v_as_of - coalesce(x.due_date, x.paid_on) END,
             b.id, b.status, b.display_number,
             coalesce(x.reject_reason_code, ii.reject_reason_code),
             coalesce(x.reject_reason, ii.reject_reason)
        FROM public.payments x
        LEFT JOIN public.customers c ON c.company_id = x.company_id AND c.id = x.customer_id
        LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
        LEFT JOIN public.bank_deposit_lines bl ON bl.company_id = x.company_id AND bl.payment_id = x.id AND NOT bl.released
        LEFT JOIN public.bank_deposits b ON b.company_id = bl.company_id AND b.id = bl.bank_deposit_id
        LEFT JOIN public.issued_instruments ii ON ii.company_id = x.company_id AND ii.payment_id = x.id
       WHERE x.company_id = app.current_company_id() AND x.direction = v_dir AND x.method IN ('cheque', 'lcn')
         AND (v_statuses IS NULL OR x.status = ANY (v_statuses))
         AND (v_customer IS NULL OR x.customer_id = v_customer)
         AND (v_supplier IS NULL OR x.supplier_id = v_supplier)
         AND (NOT v_depositable OR (x.direction = 'in' AND x.status = 'recorded' AND bl.id IS NULL))
         AND (v_due IS NULL
              OR (v_due = 'week' AND x.status IN ('recorded', 'deposited') AND coalesce(x.due_date, x.paid_on) BETWEEN v_as_of AND v_week_end)
              OR (v_due = 'late' AND x.status IN ('recorded', 'deposited') AND coalesce(x.due_date, x.paid_on) < v_as_of)
              OR (v_due = 'bounced' AND x.status = 'bounced'))
       ORDER BY coalesce(x.due_date, x.paid_on), x.year, x.number;
  END
  $$;

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY['app._resolve_rejection_reason(text,text,text)'::regprocedure] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', sig);
  END LOOP;
  FOREACH sig IN ARRAY ARRAY[
    'app.instrument_rejection_reasons_list(text)'::regprocedure,
    'app.set_payment_status(uuid,app.payment_status,date,text,text)'::regprocedure,
    'app.set_payment_status_once(uuid,uuid,text,app.payment_status,date,text,text)'::regprocedure,
    'app.instruments_portfolio(jsonb)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;
