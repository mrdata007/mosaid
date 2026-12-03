-- 1150 (#97): allow 0 MAD avenants (e.g. time-extension only) on contracts with null revision_vat_rate_bp.
--
-- Migration 0661 made revision_vat_rate_bp optional on non-revisable contracts (revisable = false).
-- Restated from LAST-APPLIED definition: db/migrations/0131_contract_events.sql:375-447.
-- Only change: when amount_change_ht_centimes = 0, no VAT rate is needed (amount_change_vat_centimes = 0,
-- consistent with 0652 tg_contract_amendment_vat_2026); when amount_change_ht_centimes <> 0,
-- coalesce(a.vat_rate_bp, k.revision_vat_rate_bp) IS NOT NULL is still enforced (terms_incomplete).
CREATE OR REPLACE FUNCTION app.amendment_save(p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    a public.contract_amendments%ROWTYPE;
    v_rate integer;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    PERFORM app._json_keys(p_fields, ARRAY['reason', 'amount_change_ht_centimes', 'vat_rate_bp', 'days_change', 'status', 'document_id']);
    IF p_id IS NULL THEN
      a.id := gen_random_uuid();
      a.status := 'projet';
      a.amount_change_ht_centimes := 0;
      a.days_change := 0;
    ELSE
      SELECT * INTO a FROM public.contract_amendments x WHERE x.company_id = c AND x.contract_id = k.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF a.status = 'approuve' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    IF p_fields ? 'reason' THEN a.reason := app._j_text(p_fields, 'reason'); END IF;
    IF p_fields ? 'amount_change_ht_centimes' THEN a.amount_change_ht_centimes := app._j_bigint(p_fields, 'amount_change_ht_centimes'); END IF;
    IF p_fields ? 'vat_rate_bp' THEN
      a.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp');
      IF a.vat_rate_bp IS NOT NULL AND NOT app._rate_active(a.vat_rate_bp) THEN RAISE EXCEPTION 'invalid_rate'; END IF;
    END IF;
    IF p_fields ? 'days_change' THEN a.days_change := app._j_int(p_fields, 'days_change'); END IF;
    IF p_fields ? 'status' THEN a.status := app._j_text(p_fields, 'status'); END IF;
    IF p_fields ? 'document_id' THEN
      a.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(a.document_id);
    END IF;
    IF a.reason IS NULL OR length(a.reason) > 2000 OR a.days_change IS NULL OR a.days_change NOT BETWEEN -36500 AND 36500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF a.status IS NULL OR a.status NOT IN ('projet', 'signe') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF a.amount_change_ht_centimes IS NULL OR a.amount_change_ht_centimes NOT BETWEEN -100000000000000 AND 100000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF a.amount_change_ht_centimes = 0 THEN
      a.amount_change_vat_centimes := 0;
    ELSE
      v_rate := coalesce(a.vat_rate_bp, k.revision_vat_rate_bp);
      IF v_rate IS NULL THEN
        RAISE EXCEPTION 'terms_incomplete';
      END IF;
      a.amount_change_vat_centimes := round(a.amount_change_ht_centimes::numeric * v_rate / 10000)::bigint;
    END IF;
    a.amount_change_ttc_centimes := a.amount_change_ht_centimes + a.amount_change_vat_centimes;
    IF p_id IS NULL THEN
      INSERT INTO public.contract_amendments (id, company_id, contract_id, number, reason, amount_change_ht_centimes, vat_rate_bp,
                                              amount_change_vat_centimes, amount_change_ttc_centimes, days_change, status, document_id,
                                              created_by)
      VALUES (a.id, c, k.id, coalesce((SELECT max(x.number) FROM public.contract_amendments x WHERE x.contract_id = k.id), 0) + 1,
              a.reason, a.amount_change_ht_centimes, a.vat_rate_bp, a.amount_change_vat_centimes, a.amount_change_ttc_centimes,
              a.days_change, a.status, a.document_id, app.current_user_id());
    ELSE
      UPDATE public.contract_amendments
         SET reason = a.reason, amount_change_ht_centimes = a.amount_change_ht_centimes, vat_rate_bp = a.vat_rate_bp,
             amount_change_vat_centimes = a.amount_change_vat_centimes, amount_change_ttc_centimes = a.amount_change_ttc_centimes,
             days_change = a.days_change, status = a.status, document_id = a.document_id
       WHERE id = a.id;
    END IF;
    RETURN a.id;
  END
  $$;

ALTER FUNCTION app.amendment_save(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.amendment_save(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.amendment_save(uuid, uuid, jsonb) TO app_user;
