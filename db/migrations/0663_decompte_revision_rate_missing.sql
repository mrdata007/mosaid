-- 0663 (W2-B review, after 0661): a price revision on a contract without a "TVA de la révision" is
-- refused WHEN IT IS TYPED, in its own words (revision_rate_missing, 409), not later as terms_incomplete.
--
-- 0661 lets a contract whose prices are not revisable have complete terms without that rate. A
-- non-zero revision_prix on such a contract cannot be computed (no VAT rate for it): 0132 / 0239
-- _decompte_cum still refuses it (terms_incomplete) at the next computation, but the person saving the
-- décompte only learnt it then. decomptes.save now refuses the adjustment itself:
--   revision_prix with amount_cum_ours <> 0 and the contract's revision_vat_rate_bp NULL ->
--   revision_rate_missing, nothing written (the whole save rolls back).
-- A zero revision line is still accepted. Body of 0132 otherwise unchanged (same signature, owner and
-- grants: CREATE OR REPLACE keeps them).
CREATE OR REPLACE FUNCTION app._decompte_write_adjustments(d public.decomptes, p_adj jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l jsonb;
    v_code text;
    v_label text;
    v_sign integer;
    v_amt bigint;
  BEGIN
    PERFORM app._json_array(p_adj);
    IF (SELECT count(*) FROM jsonb_array_elements(p_adj) e) <> (SELECT count(DISTINCT e ->> 'code') FROM jsonb_array_elements(p_adj) e) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    DELETE FROM public.decompte_adjustments a WHERE a.decompte_id = d.id AND a.basis = 'manual';
    FOR l IN SELECT e FROM jsonb_array_elements(p_adj) e LOOP
      IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      PERFORM app._json_keys(l, ARRAY['code', 'label', 'sign', 'amount_cum_ours']);
      v_code := app._j_text(l, 'code');
      IF v_code IS NULL OR v_code NOT IN ('avance_remboursement', 'revision_prix', 'retenue_source', 'autre') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_label := coalesce(app._j_text(l, 'label'), CASE v_code WHEN 'avance_remboursement' THEN 'Remboursement de l''avance'
                                                                WHEN 'revision_prix' THEN 'Révision des prix'
                                                                WHEN 'retenue_source' THEN 'Retenue à la source' ELSE 'Autre' END);
      v_sign := coalesce(app._j_int(l, 'sign'), CASE WHEN v_code = 'revision_prix' THEN 1 ELSE -1 END);
      v_amt := app._j_bigint(l, 'amount_cum_ours');
      IF length(v_label) > 200 OR v_sign NOT IN (-1, 1) OR (v_code NOT IN ('revision_prix', 'autre') AND v_sign <> -1) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_amt IS NULL OR v_amt NOT BETWEEN 0 AND 100000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      IF v_code = 'revision_prix' AND v_amt <> 0
         AND (SELECT k.revision_vat_rate_bp FROM public.contracts k WHERE k.id = d.contract_id) IS NULL THEN
        RAISE EXCEPTION 'revision_rate_missing';
      END IF;
      INSERT INTO public.decompte_adjustments (company_id, contract_id, decompte_id, code, label, sign, basis, amount_cum_ours_centimes)
      VALUES (d.company_id, d.contract_id, d.id, v_code, v_label, v_sign, 'manual', v_amt);
    END LOOP;
  END
  $$;
