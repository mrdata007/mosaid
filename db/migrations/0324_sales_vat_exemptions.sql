-- L2 depends on the issued evidence in 0543. A statutory article or an
-- explicit hors champ decision, with its reference, is the legal basis.
ALTER TABLE public.invoice_lines
  ADD COLUMN IF NOT EXISTS vat_out_of_scope boolean NOT NULL DEFAULT false;
ALTER TABLE public.invoice_lines DROP CONSTRAINT IF EXISTS invoice_line_vat_exemption_check;
ALTER TABLE public.invoice_lines ADD CONSTRAINT invoice_line_vat_exemption_check CHECK (
  (vat_exemption_article IS NULL AND NOT vat_out_of_scope AND vat_exemption_reference IS NULL)
  OR (vat_rate_bp = 0 AND vat_exemption_reference IS NOT NULL
      AND length(vat_exemption_reference) <= 300 AND vat_exemption_reference ~ '[^[:space:]]'
      AND ((vat_out_of_scope AND vat_exemption_article IS NULL)
           OR (NOT vat_out_of_scope AND vat_exemption_article IS NOT NULL AND vat_exemption_article IN ('91', '92', '94'))))
);

CREATE OR REPLACE FUNCTION app._invoice_text(p_invoice_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=app,public,pg_temp AS $$
  SELECT coalesce(jsonb_agg((jsonb_build_object('position',l.position,'description',l.description,
    'vat_rate_bp',l.vat_rate_bp,'vat_exemption_note',l.vat_exemption_note) ||
    CASE WHEN l.vat_out_of_scope THEN jsonb_build_object(
      'vat_out_of_scope', true, 'vat_exemption_reference', l.vat_exemption_reference)
    WHEN l.vat_exemption_article IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'vat_exemption_article',l.vat_exemption_article,'vat_exemption_reference',l.vat_exemption_reference) END)
    ORDER BY l.position),'[]'::jsonb)
  FROM public.invoice_lines l WHERE l.company_id=app.current_company_id() AND l.invoice_id=p_invoice_id
$$;

CREATE OR REPLACE FUNCTION app.require_invoice_vat_evidence(p_company uuid,p_invoice uuid)
RETURNS void LANGUAGE plpgsql STABLE SET search_path=app,public,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT FROM public.invoice_lines l WHERE l.company_id=p_company
    AND l.invoice_id=p_invoice AND l.vat_rate_bp=0 AND l.vat_exemption_article IS NULL AND NOT l.vat_out_of_scope)
  THEN RAISE EXCEPTION 'vat_exemption_required'; END IF;
END $$;
ALTER FUNCTION app.require_invoice_vat_evidence(uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.require_invoice_vat_evidence(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.tg_credit_note_copy_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    SELECT l.vat_exemption_article, l.vat_exemption_reference, l.vat_out_of_scope, l.vat_exemption_note
      INTO NEW.vat_exemption_article, NEW.vat_exemption_reference, NEW.vat_out_of_scope, NEW.vat_exemption_note
      FROM public.invoice_lines l
     WHERE l.company_id = NEW.company_id AND l.id = NEW.corrects_line_id;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_credit_note_copy_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_credit_note_copy_vat_exemption() FROM PUBLIC;

-- A décompte's frozen commercial amounts still cannot change. An authorized draft
-- metadata save can add the VAT proof without rewriting the décompte or its figures.
CREATE OR REPLACE FUNCTION app.tg_decompte_invoice_locked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_inv uuid := CASE WHEN TG_TABLE_NAME = 'invoices' THEN OLD.id WHEN TG_OP = 'INSERT' THEN NEW.invoice_id ELSE OLD.invoice_id END;
    v_vat_fields text[] := ARRAY['vat_exemption_article', 'vat_exemption_reference', 'vat_exemption_note', 'vat_out_of_scope'];
  BEGIN
    IF TG_TABLE_NAME = 'invoice_lines' AND TG_OP = 'UPDATE'
       AND (to_jsonb(NEW) - v_vat_fields) = (to_jsonb(OLD) - v_vat_fields)
       AND (to_jsonb(NEW) ->> 'vat_exemption_article' IS NOT NULL OR to_jsonb(NEW) -> 'vat_out_of_scope' = 'true'::jsonb) THEN
      RETURN NEW; -- invoice_lines_immutable separately refuses updates to booked lines
    END IF;
    IF EXISTS (SELECT 1 FROM public.decomptes d WHERE d.invoice_id = v_inv) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;

CREATE OR REPLACE FUNCTION app._invoice_vat_exemption_entries(p_exemptions jsonb)
  RETURNS TABLE (line_id uuid, article text, reference text)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_entry jsonb;
    v_seen uuid[] := '{}';
  BEGIN
    PERFORM app._json_array(p_exemptions);
    IF jsonb_array_length(p_exemptions) = 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_array_elements(p_exemptions) LOOP
      PERFORM app._json_keys(v_entry, ARRAY['line_id', 'article', 'out_of_scope', 'reference']);
      line_id := app._j_uuid(v_entry, 'line_id');
      article := app._j_text(v_entry, 'article');
      reference := nullif(regexp_replace(app._j_text(v_entry, 'reference'), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
      IF line_id IS NULL OR line_id = ANY(v_seen) OR NOT (
           (v_entry ? 'article' AND NOT (v_entry ? 'out_of_scope') AND article IS NOT NULL AND article IN ('91', '92', '94'))
           OR (NOT (v_entry ? 'article') AND v_entry @> '{"out_of_scope":true}'::jsonb)
         )
         OR reference IS NULL OR length(reference) > 300 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := array_append(v_seen, line_id);
      RETURN NEXT;
    END LOOP;
  END
  $$;
ALTER FUNCTION app._invoice_vat_exemption_entries(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._invoice_vat_exemption_entries(jsonb) FROM PUBLIC;

-- Draft-only proof save through the ordinary invoices.update operation. The note forms
-- part of the existing Checker snapshot. Change the revision once per real proof change.
CREATE OR REPLACE FUNCTION app.update_invoice_draft(p_invoice_id uuid, p_header jsonb, p_lines jsonb, p_exemptions jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_entry record;
    v_before jsonb;
    v_note text;
  BEGIN
    IF p_exemptions IS NOT NULL AND p_lines IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event'; -- replacements receive new line ids
    END IF;
    PERFORM app.update_invoice_draft(p_invoice_id, p_header, p_lines);
    IF p_exemptions IS NULL THEN
      RETURN;
    END IF;

    -- update_invoice_draft has already checked sales.manage and locked this company draft.
    v_company := app.current_company_id();
    v_before := app._invoice_text(p_invoice_id);
    FOR v_entry IN SELECT * FROM app._invoice_vat_exemption_entries(p_exemptions) LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.invoice_lines l
         WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.id = v_entry.line_id AND l.vat_rate_bp = 0
      ) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;

      v_note := CASE WHEN v_entry.article IS NULL THEN format('Hors champ de TVA — %s', v_entry.reference)
                     ELSE format('Art. %s CGI — %s', v_entry.article, v_entry.reference) END;
      UPDATE public.invoice_lines l
         SET vat_out_of_scope = (v_entry.article IS NULL),
             vat_exemption_article = v_entry.article,
             vat_exemption_reference = v_entry.reference,
             vat_exemption_note = v_note
       WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.id = v_entry.line_id
         AND (l.vat_out_of_scope, l.vat_exemption_article, l.vat_exemption_reference, l.vat_exemption_note)
             IS DISTINCT FROM ((v_entry.article IS NULL), v_entry.article, v_entry.reference, v_note);
    END LOOP;
    IF app._invoice_text(p_invoice_id) IS DISTINCT FROM v_before THEN
      UPDATE public.invoices SET text_rev = text_rev + 1 WHERE company_id = v_company AND id = p_invoice_id;
      UPDATE public.text_checks SET status = 'superseded'
       WHERE company_id = v_company AND subject_type = 'invoice' AND subject_id = p_invoice_id AND status = 'waiting';
    END IF;
  END
  $$;
ALTER FUNCTION app.update_invoice_draft(uuid, jsonb, jsonb, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.update_invoice_draft(uuid, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_invoice_draft(uuid, jsonb, jsonb, jsonb) TO app_user;

-- Posting can confirm identical proof supplied by the client, but cannot alter a draft's
-- checked text. The original posting function remains the authority for the approval.
CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid, p_vat_exemptions jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_entry record;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    PERFORM app.require_invoice_vat_evidence(v_company, i.id);

    IF p_vat_exemptions IS NOT NULL THEN
      FOR v_entry IN SELECT * FROM app._invoice_vat_exemption_entries(p_vat_exemptions) LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.invoice_lines l
           WHERE l.company_id = v_company AND l.invoice_id = i.id AND l.id = v_entry.line_id AND l.vat_rate_bp = 0
             AND (l.vat_exemption_article, l.vat_out_of_scope, l.vat_exemption_reference)
                 IS NOT DISTINCT FROM (v_entry.article, (v_entry.article IS NULL), v_entry.reference)
        ) THEN
          RAISE EXCEPTION 'vat_exemption_required';
        END IF;
      END LOOP;
    END IF;
    RETURN app.post_invoice(p_invoice_id, p_deliver_location_id);
  END
  $$;
ALTER FUNCTION app.post_invoice(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_invoice(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_invoice(uuid, uuid, jsonb) TO app_user;

-- Historical evidence remains ledger-only. The reference and its attribution are
-- separate from the immutable invoice and its Checker snapshot.
ALTER TABLE public.ledger_document_options
  ADD COLUMN IF NOT EXISTS exemption_reference text,
  ADD COLUMN IF NOT EXISTS exemption_recorded_by uuid,
  ADD COLUMN IF NOT EXISTS exemption_recorded_at timestamptz;
ALTER TABLE public.ledger_document_options DROP CONSTRAINT IF EXISTS ledger_sales_exemption_reference_check;
ALTER TABLE public.ledger_document_options ADD CONSTRAINT ledger_sales_exemption_reference_check CHECK (
    (exemption_reference IS NULL AND exemption_recorded_by IS NULL AND exemption_recorded_at IS NULL)
    OR (target_type = 'invoice_line' AND exemption_kind IN ('art91_without_deduction', 'art92_with_deduction', 'art94_suspension', 'out_of_scope')
        AND exemption_reference IS NOT NULL AND length(exemption_reference) <= 300
        AND exemption_reference ~ '[^[:space:]]' AND exemption_recorded_by IS NOT NULL AND exemption_recorded_at IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION app._sales_vat_exemption_kind(p_article text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_article WHEN '91' THEN 'art91_without_deduction'
                          WHEN '92' THEN 'art92_with_deduction'
                          WHEN '94' THEN 'art94_suspension' END
  $$;
ALTER FUNCTION app._sales_vat_exemption_kind(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._sales_vat_exemption_kind(text) FROM PUBLIC;

-- Older returns freeze one signed base per kind, without line IDs. Use the
-- archived amounts, including when a backdated receipt arrived after filing.
CREATE TEMP TABLE l2_filed_sales ON COMMIT DROP AS
  SELECT DISTINCT ON (r.company_id) r.company_id, r.id, r.period_end, r.declared_at,
         (SELECT e.id FROM public.audit_log e WHERE e.company_id=r.company_id AND e.table_name='vat_returns'
           AND e.row_id=r.id::text AND e.action='insert' LIMIT 1) AS audit_id
    FROM public.vat_returns r
   -- Already-reviewed L2 installations froze this conversion on their first run.
   WHERE to_regclass('app.vat_sales_basis_carry') IS NULL
     AND EXISTS (SELECT FROM public.invoice_lines l WHERE l.company_id=r.company_id AND l.vat_exemption_article IS NOT NULL)
   ORDER BY r.company_id, r.period_end DESC;

CREATE TEMP TABLE l2_sales_sources ON COMMIT DROP AS
  SELECT f.company_id, f.id AS return_id, f.period_end, l.id AS line_id,
         coalesce(i.corrects_invoice_id, i.id) AS original_id, i.kind='credit_note' AS credit,
         c.vat_regime AS regime, l.ht_centimes AS base,
         coalesce(app._ledger_vat_exempt_kind(l.company_id,l.id,l.invoice_id,l.position,l.description), c.default_exemption_kind) AS old_kind,
         app._sales_vat_exemption_kind(l.vat_exemption_article) AS issued_kind
    FROM l2_filed_sales f
    JOIN public.invoices i ON i.company_id=f.company_id AND i.status='posted' AND i.kind IN ('invoice','credit_note') AND i.invoice_date<=f.period_end
    JOIN public.invoice_lines l ON l.company_id=i.company_id AND l.invoice_id=i.id AND l.vat_rate_bp=0
    JOIN public.ledger_settings st ON st.company_id=f.company_id
    LEFT JOIN public.invoices original ON original.company_id=i.company_id AND original.id=i.corrects_invoice_id
    CROSS JOIN LATERAL app._ledger_vat_cfgs(f.company_id) c
   WHERE ((c.vat_regime='debit' AND i.invoice_date>=st.books_start AND i.invoice_date>=c.f AND i.invoice_date<c.t)
       OR (c.vat_regime='encaissement' AND coalesce(original.invoice_date,i.invoice_date)>=c.f AND coalesce(original.invoice_date,i.invoice_date)<c.t))
     AND app._ledger_vat_event_before_filing(f.company_id,'invoices',i.id,'status','posted',i.posted_at,f.declared_at,f.audit_id);

-- For a cash invoice containing only zero-rate lines in one old bucket, every
-- allocated transfer centime is one recognized base centime. With no reversals,
-- credits or holdbacks, these per-invoice amounts are upper bounds as of filing:
-- the audit can include a concurrent transaction the filing had not yet seen.
-- Equality with the filed sum proves every invoice's share without guessing.
CREATE TEMP TABLE l2_traceable_receipts ON COMMIT DROP AS
  WITH eligible AS (
    SELECT s.company_id,s.original_id,min(s.old_kind) AS old_kind
      FROM l2_sales_sources s GROUP BY 1,2
     HAVING bool_and(s.regime='encaissement' AND NOT s.credit) AND count(DISTINCT s.old_kind)=1
  )
  SELECT d.*,i.ttc_centimes,least(i.ttc_centimes,coalesce((
    SELECT sum(a.amount_centimes) FROM public.payment_allocations a
      JOIN public.payments p ON p.company_id=a.company_id AND p.id=a.payment_id
     WHERE a.company_id=d.company_id AND a.invoice_id=d.original_id AND p.paid_on BETWEEN st.books_start AND f.period_end
       AND app._ledger_vat_event_before_filing(f.company_id,'payment_allocations',a.id,NULL,NULL,a.created_at,f.declared_at,f.audit_id)
       AND app._ledger_vat_event_before_filing(f.company_id,'payments',p.id,NULL,NULL,p.created_at,f.declared_at,f.audit_id)
  ),0))::bigint AS paid
    FROM eligible d JOIN l2_filed_sales f USING(company_id) JOIN public.ledger_settings st USING(company_id)
    JOIN public.invoices i ON i.company_id=d.company_id AND i.id=d.original_id
   WHERE i.ttc_centimes>0
     AND NOT EXISTS (SELECT FROM public.invoice_lines l WHERE l.company_id=d.company_id AND l.invoice_id=d.original_id AND l.vat_rate_bp<>0)
     AND NOT EXISTS (SELECT FROM public.invoices k WHERE k.company_id=d.company_id AND k.corrects_invoice_id=d.original_id AND k.status='posted' AND k.invoice_date<=f.period_end)
     AND NOT EXISTS (SELECT FROM public.invoice_holdbacks h WHERE h.company_id=d.company_id AND h.invoice_id=d.original_id)
     AND NOT EXISTS (SELECT FROM public.ledger_vat_withholdings w WHERE w.company_id=d.company_id AND w.invoice_id=d.original_id)
     AND NOT EXISTS (
       SELECT FROM public.payment_allocations a JOIN public.payments p ON p.company_id=a.company_id AND p.id=a.payment_id
        WHERE a.company_id=d.company_id AND a.invoice_id=d.original_id AND p.paid_on<=f.period_end
          AND (a.released_at IS NOT NULL OR p.method<>'transfer' OR p.status<>'cleared')
     );

CREATE TEMP TABLE l2_sales_buckets ON COMMIT DROP AS
  WITH archived AS (
    SELECT r.company_id, substr(x.line,8) AS old_kind, sum(x.base_centimes)::bigint AS filed
      FROM public.vat_returns r JOIN l2_filed_sales f ON f.company_id=r.company_id AND r.period_end<=f.period_end
      CROSS JOIN LATERAL jsonb_to_recordset(r.lines) AS x(side text, line text, base_centimes bigint)
     WHERE x.side='collected' AND x.line LIKE 'exempt:%' GROUP BY 1,2
  ), bucket AS (
    SELECT company_id, old_kind, count(DISTINCT coalesce(issued_kind,old_kind)) AS destinations,
           min(coalesce(issued_kind,old_kind)) AS destination, bool_and(regime='debit') AS debit_only,
           bool_and(NOT credit) AS positive_only, sum(CASE WHEN credit THEN -base ELSE base END)::bigint AS full_base
      FROM l2_sales_sources GROUP BY company_id,old_kind
  ), merging AS (
    -- Rounded cash bases grouped separately in a filed invoice cannot simply
    -- be added together under a new kind while that invoice is partially paid.
    SELECT s.company_id,s.original_id,coalesce(s.issued_kind,s.old_kind) AS destination
      FROM l2_sales_sources s WHERE regime='encaissement'
     GROUP BY 1,2,3 HAVING count(DISTINCT s.old_kind)>1
  )
  SELECT b.*, coalesce(a.filed,0) AS filed,
         CASE WHEN b.full_base=coalesce(a.filed,0) AND (b.positive_only OR b.debit_only) THEN 'full'
              WHEN NOT EXISTS (
                SELECT FROM l2_sales_sources s WHERE s.company_id=b.company_id AND s.old_kind=b.old_kind AND NOT EXISTS (
                  SELECT FROM l2_traceable_receipts t WHERE t.company_id=s.company_id AND t.original_id=s.original_id
                )
              ) AND coalesce(a.filed,0)=(SELECT sum(t.paid) FROM l2_traceable_receipts t WHERE t.company_id=b.company_id AND t.old_kind=b.old_kind)
              THEN 'traced'
              -- A sum of nonnegative filed bases can only be zero if every
              -- contribution was zero. Recombining rounded buckets may still gain a centime.
              WHEN (b.destinations=1 OR (b.positive_only AND coalesce(a.filed,0)=0)) AND NOT EXISTS (
                SELECT FROM l2_sales_sources s JOIN merging m ON m.company_id=s.company_id AND m.original_id=s.original_id
                 AND m.destination=coalesce(s.issued_kind,s.old_kind) WHERE s.company_id=b.company_id AND s.old_kind=b.old_kind
              ) THEN CASE WHEN b.destinations=1 THEN 'unique' ELSE 'empty' END
              ELSE 'review' END AS allocation
    FROM bucket b LEFT JOIN archived a USING(company_id,old_kind);

-- Only ambiguous legacy sources keep their original bucket. Store the exception
-- per line so later invoices can use the issued treatment even for the same company.
CREATE TABLE IF NOT EXISTS app.vat_sales_basis_review (
  company_id uuid NOT NULL, line_id uuid NOT NULL, return_id uuid NOT NULL, period_end date NOT NULL,
  old_kind text NOT NULL, PRIMARY KEY(company_id,line_id),
  FOREIGN KEY(company_id,line_id) REFERENCES public.invoice_lines(company_id,id),
  FOREIGN KEY(company_id,return_id) REFERENCES public.vat_returns(company_id,id)
);
ALTER TABLE app.vat_sales_basis_review OWNER TO app_owner;
ALTER TABLE app.vat_sales_basis_review ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.vat_sales_basis_review FROM PUBLIC, app_user;
INSERT INTO app.vat_sales_basis_review(company_id,line_id,return_id,period_end,old_kind)
SELECT DISTINCT ON (s.company_id,s.line_id) s.company_id,s.line_id,s.return_id,s.period_end,s.old_kind
  FROM l2_sales_sources s JOIN l2_sales_buckets b USING(company_id,old_kind)
 WHERE b.allocation='review' AND s.issued_kind IS NOT NULL AND s.issued_kind<>s.old_kind
 ORDER BY s.company_id,s.line_id,(s.regime='debit') DESC
ON CONFLICT DO NOTHING;

-- D7 (both regimes) reads the issued line first. Existing options and company
-- defaults are relevant only for documents issued before structured evidence.
CREATE OR REPLACE FUNCTION app._ledger_vat_exempt_kind(p_company uuid, p_line uuid, p_invoice uuid, p_position integer, p_desc text)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp AS $$
    SELECT coalesce(
      (SELECT coalesce(
                (SELECT r.old_kind FROM app.vat_sales_basis_review r WHERE r.company_id=l.company_id
                  AND r.line_id IN (l.id,l.corrects_line_id) ORDER BY (r.line_id=l.id) DESC LIMIT 1),
                CASE WHEN l.vat_out_of_scope THEN 'out_of_scope' ELSE app._sales_vat_exemption_kind(l.vat_exemption_article) END)
         FROM public.invoice_lines l WHERE l.company_id = p_company AND l.id = p_line),
      (SELECT o.exemption_kind FROM public.ledger_document_options o
        WHERE o.company_id = p_company AND o.target_type = 'invoice_line'
          AND (o.target_id = p_line OR (o.invoice_id = p_invoice AND o.line_position = p_position AND o.line_desc = p_desc))
        ORDER BY (o.target_id = p_line) DESC, o.created_at DESC LIMIT 1)
    )
  $$;

-- Keep filed bases in their original buckets. Only the change caused by the
-- new classification is carried; subsequent receipts and credits use issued evidence.
CREATE TABLE IF NOT EXISTS app.vat_sales_basis_carry (
  company_id uuid NOT NULL, return_id uuid NOT NULL, period_end date NOT NULL,
  line text NOT NULL CHECK (line LIKE 'exempt:%'), delta_centimes bigint NOT NULL CHECK (delta_centimes <> 0),
  PRIMARY KEY (company_id, line),
  FOREIGN KEY (company_id, return_id) REFERENCES public.vat_returns(company_id, id)
);
ALTER TABLE app.vat_sales_basis_carry OWNER TO app_owner;
REVOKE ALL ON app.vat_sales_basis_carry FROM PUBLIC, app_user;
ALTER TABLE app.vat_sales_basis_carry ENABLE ROW LEVEL SECURITY;

WITH transfers AS (
  SELECT b.company_id,b.old_kind,b.destination AS new_kind,b.filed AS amount
    FROM l2_sales_buckets b WHERE b.allocation='unique' AND b.old_kind<>b.destination
  UNION ALL
  SELECT s.company_id,s.old_kind,s.issued_kind,CASE WHEN s.credit THEN -s.base ELSE s.base END
    FROM l2_sales_sources s JOIN l2_sales_buckets b USING(company_id,old_kind)
   WHERE b.allocation='full' AND s.issued_kind<>s.old_kind
), traced AS (
  SELECT s.company_id,s.original_id,coalesce(s.issued_kind,s.old_kind) AS new_kind,
         round(sum(s.base)*t.paid/t.ttc_centimes)::bigint AS new_base
    FROM l2_sales_sources s JOIN l2_sales_buckets b USING(company_id,old_kind)
    JOIN l2_traceable_receipts t USING(company_id,original_id)
   WHERE b.allocation='traced' GROUP BY 1,2,3,t.paid,t.ttc_centimes
), adjustments AS (
  SELECT t.company_id,v.kind,v.amount FROM transfers t
    CROSS JOIN LATERAL (VALUES(t.old_kind,t.amount),(t.new_kind,-t.amount)) v(kind,amount)
  UNION ALL SELECT company_id,old_kind,filed FROM l2_sales_buckets WHERE allocation='traced'
  UNION ALL SELECT company_id,new_kind,-new_base FROM traced
), changes AS (
  SELECT company_id,kind,sum(amount)::bigint AS delta FROM adjustments GROUP BY company_id,kind HAVING sum(amount)<>0
)
INSERT INTO app.vat_sales_basis_carry (company_id, return_id, period_end, line, delta_centimes)
SELECT f.company_id,f.id,f.period_end,'exempt:' || c.kind,c.delta FROM changes c JOIN l2_filed_sales f USING(company_id)
ON CONFLICT (company_id, line) DO NOTHING;

CREATE OR REPLACE FUNCTION app._ledger_vat_cum(p_company uuid, p_as_of date, p_ded jsonb)
  RETURNS TABLE (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ded jsonb := coalesce(p_ded, '[]'::jsonb);
  BEGIN
    RETURN QUERY
      SELECT CASE WHEN x.r_line = 'withheld' THEN 'withheld' WHEN x.r_line LIKE 'flag:%' THEN 'flag' ELSE 'collected' END, x.r_line, x.r_rate,
             sum(x.r_base)::bigint, sum(x.r_vat)::bigint, nullif(string_agg(DISTINCT x.r_flag, ','), '')
        FROM app._ledger_vat_sales(p_company, p_as_of) x
       GROUP BY 1, 2, 3;
    RETURN QUERY
      SELECT 'collected'::text, b.line, 0, b.delta_centimes, 0::bigint, NULL::text
        FROM app.vat_sales_basis_carry b WHERE b.company_id=p_company AND b.period_end<=p_as_of;
    -- Deductible: per (rate, class, prorata in force on the day it counts): cash loss first, then the prorata.
    RETURN QUERY
      SELECT 'deductible'::text, CASE WHEN k.assets THEN 'assets' ELSE 'charges' END, k.rate, k.base,
             round((k.vat - k.lost)::numeric * k.p / 10000)::bigint, k.flag
        FROM (SELECT x.r_rate AS rate, x.r_assets AS assets, x.r_prorata AS p, sum(x.r_base)::bigint AS base, sum(x.r_vat)::bigint AS vat,
                     sum(x.r_lost)::bigint AS lost, nullif(string_agg(DISTINCT x.r_flag, ','), '') AS flag
                FROM jsonb_to_recordset(v_ded) AS x (r_rate integer, r_assets boolean, r_prorata integer, r_base bigint, r_vat bigint,
                                                     r_lost bigint, r_flag text, r_excluded text)
               WHERE x.r_excluded IS NULL
               GROUP BY x.r_rate, x.r_assets, x.r_prorata) k;
    RETURN QUERY
      SELECT 'lost'::text, 'cash:' || CASE WHEN k.assets THEN 'assets' ELSE 'charges' END, k.rate, 0::bigint, sum(k.lost)::bigint, NULL::text
        FROM (SELECT x.r_rate AS rate, x.r_assets AS assets, sum(x.r_lost)::bigint AS lost
                FROM jsonb_to_recordset(v_ded) AS x (r_rate integer, r_assets boolean, r_lost bigint, r_excluded text)
               WHERE x.r_excluded IS NULL
               GROUP BY x.r_rate, x.r_assets) k
       GROUP BY k.rate, k.assets;
    RETURN QUERY
      SELECT 'lost'::text, 'prorata:' || CASE WHEN k.assets THEN 'assets' ELSE 'charges' END, k.rate, 0::bigint,
             sum((k.vat - k.lost) - round((k.vat - k.lost)::numeric * k.p / 10000)::bigint)::bigint, NULL::text
        FROM (SELECT x.r_rate AS rate, x.r_assets AS assets, x.r_prorata AS p, sum(x.r_vat)::bigint AS vat, sum(x.r_lost)::bigint AS lost
                FROM jsonb_to_recordset(v_ded) AS x (r_rate integer, r_assets boolean, r_prorata integer, r_vat bigint, r_lost bigint,
                                                     r_excluded text)
               WHERE x.r_excluded IS NULL
               GROUP BY x.r_rate, x.r_assets, x.r_prorata) k
       GROUP BY k.rate, k.assets;
    -- VAT of a bill / expense the relevé refuses (no ICE / IF / number): it leaves 3455x for vat_lost_charge in the settlement, and the
    -- catch-up brings it back the month the data is typed. Old opening bills never put VAT on 3455x: not here.
    RETURN QUERY
      SELECT 'lost'::text, 'excluded:' || CASE WHEN x.r_assets THEN 'assets' ELSE 'charges' END, x.r_rate, 0::bigint, sum(x.r_vat)::bigint, NULL::text
        FROM jsonb_to_recordset(v_ded) AS x (r_kind text, r_rate integer, r_assets boolean, r_vat bigint, r_excluded text)
       WHERE x.r_excluded IS NOT NULL AND x.r_kind IN ('bill', 'expense')
       GROUP BY x.r_rate, x.r_assets;
    RETURN QUERY
      SELECT 'excluded'::text, 'documents'::text, 0, sum(x.r_base)::bigint, sum(x.r_vat)::bigint, 'missing_fields'::text
        FROM jsonb_to_recordset(v_ded) AS x (r_base bigint, r_vat bigint, r_excluded text) WHERE x.r_excluded IS NOT NULL
      HAVING sum(x.r_base) <> 0 OR sum(x.r_vat) <> 0;
  END
  $$;

-- Display the warning on the affected invoice and any linked credit to a ledger
-- reader. The main invoice query independently enforces sales.view and tenancy.
CREATE OR REPLACE FUNCTION app.ledger_sales_basis_review(p_line uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
    SELECT r.old_kind FROM public.invoice_lines l JOIN app.vat_sales_basis_review r
      ON r.company_id=l.company_id AND r.line_id IN (l.id,l.corrects_line_id)
     WHERE l.company_id=app.current_company_id() AND l.id=p_line AND app.has_permission('ledger.view')
     ORDER BY (r.line_id=l.id) DESC LIMIT 1
  $$;
ALTER FUNCTION app.ledger_sales_basis_review(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ledger_sales_basis_review(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_sales_basis_review(uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.ledger_vat_return(p_year integer,p_period integer,p_kind text DEFAULT NULL)
  RETURNS TABLE (side text,line text,vat_rate_bp integer,base_centimes bigint,vat_centimes bigint,flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
  DECLARE v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN QUERY SELECT f.* FROM app._ledger_vat_figures(v_company,p_year,p_period,p_kind) f;
    RETURN QUERY
      SELECT DISTINCT 'flag'::text,'exempt:' || r.old_kind,0,0::bigint,0::bigint,'sales_exemption_history_review'::text
        FROM app.vat_sales_basis_review r JOIN public.ledger_settings s ON s.company_id=r.company_id
       WHERE r.company_id=v_company AND s.live AND r.period_end<app._ledger_vat_pstart(coalesce(p_kind,s.vat_period),p_year,p_period);
  END
  $$;

-- Remove the preview's draft veto. The sales team can revise the evidence
-- while drafting; the new revision goes through Checker approval.
DROP TRIGGER IF EXISTS ledger_guard_sales_vat_scope ON public.invoice_lines;
DROP FUNCTION IF EXISTS app.tg_ledger_guard_sales_vat_scope();

CREATE OR REPLACE FUNCTION app.tg_require_sales_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    IF NEW.kind = 'invoice' AND EXISTS (
      SELECT FROM public.invoice_lines l WHERE l.company_id=NEW.company_id AND l.invoice_id=NEW.id AND l.vat_rate_bp=0
    ) AND EXISTS (
      SELECT FROM public.text_checks c WHERE c.company_id=NEW.company_id AND c.subject_type='invoice' AND c.subject_id=NEW.id
    ) AND NOT app._text_approved('invoice', NEW.id, NEW.text_rev) THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    IF NEW.kind = 'credit_note' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || NEW.company_id::text, 41));
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
      IF v_live AND EXISTS (
        SELECT 1
          FROM public.invoice_lines credit
          LEFT JOIN public.invoice_lines original ON original.company_id = credit.company_id AND original.id = credit.corrects_line_id
          LEFT JOIN public.ledger_document_options proof
            ON proof.company_id = original.company_id AND proof.target_type = 'invoice_line' AND proof.target_id = original.id
         WHERE credit.company_id = NEW.company_id AND credit.invoice_id = NEW.id AND credit.vat_rate_bp = 0
           AND original.vat_exemption_article IS NULL AND NOT coalesce(original.vat_out_of_scope, false) AND proof.exemption_reference IS NULL
      ) THEN
        RAISE EXCEPTION 'vat_exemption_credit_source_required';
      END IF;

      -- A credit against a legacy line uses the original paper evidence in the
      -- ledger while its own issued text remains governed by the source document.
      INSERT INTO public.ledger_document_options
        (company_id, target_type, target_id, exemption_kind, invoice_id, line_position, line_desc,
         exemption_reference, exemption_recorded_by, exemption_recorded_at)
      SELECT l.company_id, 'invoice_line', l.id, o.exemption_kind, l.invoice_id, l.position, l.description,
             o.exemption_reference, o.exemption_recorded_by, o.exemption_recorded_at
        FROM public.invoice_lines l
        JOIN public.ledger_document_options o
          ON o.company_id = l.company_id AND o.target_type = 'invoice_line' AND o.target_id = l.corrects_line_id
       WHERE l.company_id = NEW.company_id AND l.invoice_id = NEW.id AND l.vat_rate_bp = 0
         AND l.vat_exemption_article IS NULL AND NOT l.vat_out_of_scope AND o.exemption_reference IS NOT NULL
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET
        exemption_kind = EXCLUDED.exemption_kind, exemption_reference = EXCLUDED.exemption_reference,
        exemption_recorded_by = EXCLUDED.exemption_recorded_by, exemption_recorded_at = EXCLUDED.exemption_recorded_at;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_require_sales_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_require_sales_vat_exemption() FROM PUBLIC;

DROP TRIGGER IF EXISTS invoice_vat_exemption_required ON public.invoices;
CREATE TRIGGER invoice_vat_exemption_required BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted' AND NEW.kind IN ('invoice', 'credit_note'))
  EXECUTE FUNCTION app.tg_require_sales_vat_exemption();


-- The generic option setter never overwrites a protected legal classification,
-- including a fallback option tied to the same position and description.
CREATE OR REPLACE FUNCTION app.tg_guard_frozen_sales_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_line public.invoice_lines%ROWTYPE;
    v_existing record;
  BEGIN
    SELECT l.* INTO v_line
      FROM public.invoice_lines l
      JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
     WHERE l.company_id = NEW.company_id AND l.id = NEW.target_id AND i.status = 'posted';
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF (v_line.vat_exemption_article IS NOT NULL OR v_line.vat_out_of_scope)
       AND NEW.exemption_kind IS DISTINCT FROM
           (CASE WHEN v_line.vat_out_of_scope THEN 'out_of_scope' ELSE app._sales_vat_exemption_kind(v_line.vat_exemption_article) END) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;

    SELECT o.target_id, o.exemption_kind, o.exemption_reference INTO v_existing
      FROM public.ledger_document_options o
     WHERE o.company_id = NEW.company_id AND o.target_type = 'invoice_line'
       AND (o.target_id = NEW.target_id OR (o.invoice_id = v_line.invoice_id
            AND o.line_position = v_line.position AND o.line_desc = v_line.description))
     ORDER BY (o.target_id = NEW.target_id) DESC, o.created_at DESC
     LIMIT 1;
    IF FOUND AND (v_existing.exemption_kind = 'out_of_scope' OR v_existing.exemption_reference IS NOT NULL) THEN
      IF TG_OP = 'INSERT' AND v_existing.target_id <> NEW.target_id AND NEW.exemption_reference IS NULL THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      IF TG_OP = 'UPDATE' AND (NEW.exemption_kind IS DISTINCT FROM OLD.exemption_kind
         OR NEW.exemption_reference IS DISTINCT FROM OLD.exemption_reference)
         AND (NEW.exemption_reference IS NULL OR NEW.exemption_reference IS NOT DISTINCT FROM OLD.exemption_reference) THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_guard_frozen_sales_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_guard_frozen_sales_vat_exemption() FROM PUBLIC;

DROP TRIGGER IF EXISTS ledger_option_frozen_sales_vat_exemption ON public.ledger_document_options;
CREATE TRIGGER ledger_option_frozen_sales_vat_exemption BEFORE INSERT OR UPDATE ON public.ledger_document_options
  FOR EACH ROW WHEN (NEW.target_type = 'invoice_line')
  EXECUTE FUNCTION app.tg_guard_frozen_sales_vat_exemption();

-- Look only at issued, in-period sales. Keep an explicit out-of-scope decision
-- separate from a legacy line whose article and supporting paper are unknown.
CREATE OR REPLACE FUNCTION app._ledger_sales_vat_history(p_company uuid, p_start date, p_as_of date)
  RETURNS TABLE (invoice_id uuid, line_id uuid, line_position integer, ht_centimes bigint, out_of_scope boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT i.id, l.id, l.position, l.ht_centimes, k.kind IS NOT DISTINCT FROM 'out_of_scope'
      FROM public.invoices i
      JOIN public.invoice_lines l ON (l.company_id,l.invoice_id)=(i.company_id,i.id)
      CROSS JOIN LATERAL (
        SELECT app._ledger_vat_exempt_kind(l.company_id,l.id,l.invoice_id,l.position,l.description) AS kind
      ) k
     WHERE i.company_id=p_company AND i.status='posted' AND i.kind IN ('invoice','credit_note')
       AND i.invoice_date >= p_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of) AND l.vat_rate_bp=0
       AND l.vat_exemption_article IS NULL AND NOT l.vat_out_of_scope
       AND NOT EXISTS (
         SELECT FROM public.ledger_document_options o
          WHERE (o.company_id,o.target_type,o.target_id)=(l.company_id,'invoice_line',l.id)
            AND o.exemption_reference IS NOT NULL
       )
  $$;
ALTER FUNCTION app._ledger_sales_vat_history(uuid,date,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_sales_vat_history(uuid,date,date) FROM PUBLIC;

-- Activation, dry-run and resume share this locked transition. Surface every
-- ambiguous line in the checks below and give SQL callers a warning during replay.
CREATE OR REPLACE FUNCTION app.tg_ledger_sales_exemption_activation_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  DECLARE
    issue record;
  BEGIN
    SELECT h.* INTO issue FROM app._ledger_sales_vat_history(NEW.company_id,NEW.books_start,NULL) h
      JOIN app._ledger_pending_events(NEW.company_id) p ON p.source_id=h.invoice_id
     WHERE p.source_type='invoice' AND p.source_event='post'
     ORDER BY h.out_of_scope DESC, p.event_date, h.invoice_id, h.line_position
     LIMIT 1;
    IF FOUND THEN
      IF issue.out_of_scope THEN
        RAISE EXCEPTION 'vat_exemption_activation_out_of_scope'
          USING DETAIL=format('invoice_id=%s invoice_line_id=%s',issue.invoice_id,issue.line_id);
      END IF;
      RAISE WARNING 'vat_exemption_history_ambiguous'
        USING DETAIL=format('invoice_id=%s invoice_line_id=%s',issue.invoice_id,issue.line_id);
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_ledger_sales_exemption_activation_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_sales_exemption_activation_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS ledger_sales_exemption_activation_guard ON public.ledger_settings;
CREATE TRIGGER ledger_sales_exemption_activation_guard BEFORE UPDATE OF live ON public.ledger_settings
  FOR EACH ROW WHEN (NEW.live AND NOT OLD.live AND NEW.books_start IS NOT NULL)
  EXECUTE FUNCTION app.tg_ledger_sales_exemption_activation_guard();

-- The activation preview, stored result and regular ledger checks use this same report.
CREATE OR REPLACE FUNCTION app._ledger_checks_activation(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_n       bigint;
    v_bal     bigint;
    v_open    uuid;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR v_set.books_start IS NULL THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_n FROM app._ledger_pending_events(v_company) p WHERE p_as_of IS NULL OR p.event_date <= p_as_of;
    RETURN QUERY SELECT 'events_posted'::text, 'Documents sans écriture ni raison de saut'::text, 0::bigint, v_n, v_n, true;
    v_open := (app._ledger_rule(v_company, 'opening_balance')).account_id;
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_bal
      FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = v_open AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    RETURN QUERY SELECT 'opening_account'::text, 'Bilan d''ouverture déséquilibré (compte 8900)'::text, 0::bigint, v_bal, v_bal, false;
    RETURN QUERY
      SELECT 'vat_exemption_history_ambiguous:' || h.line_id::text,
             format('Justificatif de TVA manquant sur la facture %s, ligne %s', h.invoice_id, h.line_position),
             0::bigint, h.ht_centimes, h.ht_centimes, false
        FROM app._ledger_sales_vat_history(v_company,v_set.books_start,p_as_of) h
       WHERE NOT h.out_of_scope;
  END
  $$;

-- Accountant-only supplementary proof or deliberate correction of an issued 0% line.
-- The ledger options audit trigger records the former classification and reference.
CREATE OR REPLACE FUNCTION app.set_ledger_document_option_once(
  p_event uuid, p_target_type text, p_target_id uuid, p_option text, p_value text, p_reference text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_line public.invoice_lines%ROWTYPE;
    v_invoice public.invoices%ROWTYPE;
    v_id uuid;
    v_reference text;
    v_hash text;
    v_decl date;
    v_reg text;
  BEGIN
    IF p_reference IS NULL THEN
      RETURN app.set_ledger_document_option_once(p_event, p_target_type, p_target_id, p_option, p_value);
    END IF;
    PERFORM app.require_permission('ledger.setup');
    v_company := app.current_company_id();
    v_reference := nullif(regexp_replace(p_reference, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
    IF p_target_type IS DISTINCT FROM 'invoice_line' OR p_option IS DISTINCT FROM 'exemption_kind'
       OR p_value IS NULL OR p_value NOT IN ('art91_without_deduction', 'art92_with_deduction', 'art94_suspension', 'out_of_scope')
       OR v_reference IS NULL OR length(v_reference) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_hash := md5(jsonb_build_array(p_target_id, p_value, v_reference)::text);
    v_id := app._event_begin(p_event, 'ledger_sales_exemption_reference', v_hash);
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    SELECT * INTO v_line FROM public.invoice_lines l WHERE l.company_id = v_company AND l.id = p_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO v_invoice FROM public.invoices i WHERE i.company_id = v_company AND i.id = v_line.invoice_id FOR UPDATE;
    IF v_invoice.status <> 'posted' OR v_line.vat_rate_bp <> 0 OR v_line.vat_exemption_article IS NOT NULL OR v_line.vat_out_of_scope THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Posting takes the invoice lock before this declaration lock as well.
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || v_company::text, 41));
    -- The same freeze as the existing invoice-line option setter (0311).
    v_decl := app._ledger_vat_declared_through(v_company);
    v_reg := (app._ledger_vat_cfg(v_company, v_invoice.invoice_date)).vat_regime;
    IF v_decl IS NOT NULL AND (
         (v_reg = 'debit' AND v_invoice.invoice_date <= v_decl)
         OR (v_reg <> 'debit' AND EXISTS (
           SELECT 1 FROM public.payment_allocations al
            WHERE al.company_id = v_company AND al.invoice_id = coalesce(v_invoice.corrects_invoice_id, v_invoice.id) AND v_invoice.invoice_date <= v_decl
              AND app._ledger_vat_pay_eff(al.company_id, al.payment_id) <= v_decl
         ))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    -- A legacy credit can only repeat the documented basis of its original.
    IF v_line.corrects_line_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.ledger_document_options o WHERE o.company_id=v_company AND o.target_type='invoice_line'
        AND o.target_id=v_line.corrects_line_id AND o.exemption_kind=p_value AND o.exemption_reference=v_reference
    ) THEN RAISE EXCEPTION 'vat_exemption_credit_source_required'; END IF;
    -- A posted credit already uses this paper evidence. It must still reverse
    -- the same bucket if the accountant subsequently revisits the original.
    IF EXISTS (
      SELECT FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id=l.company_id AND i.id=l.invoice_id AND i.status='posted'
        JOIN public.ledger_document_options o ON o.company_id=l.company_id AND o.target_type='invoice_line' AND o.target_id=l.id
       WHERE l.company_id=v_company AND l.corrects_line_id=v_line.id AND o.exemption_reference IS NOT NULL
         AND (o.exemption_kind, o.exemption_reference) IS DISTINCT FROM (p_value, v_reference)
    ) THEN RAISE EXCEPTION 'immutable_row'; END IF;

    INSERT INTO public.ledger_document_options
      (company_id, target_type, target_id, exemption_kind, invoice_id, line_position, line_desc,
       exemption_reference, exemption_recorded_by, exemption_recorded_at)
    VALUES (v_company, 'invoice_line', p_target_id, p_value, v_line.invoice_id, v_line.position, v_line.description,
            v_reference, app.current_user_id(), now())
    ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET
      exemption_kind = EXCLUDED.exemption_kind, invoice_id = EXCLUDED.invoice_id,
      line_position = EXCLUDED.line_position, line_desc = EXCLUDED.line_desc,
      exemption_reference = EXCLUDED.exemption_reference, exemption_recorded_by = EXCLUDED.exemption_recorded_by,
      exemption_recorded_at = EXCLUDED.exemption_recorded_at, created_at = now()
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'ledger_sales_exemption_reference', v_hash, v_id);
  END
  $$;
ALTER FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text, text) TO app_user;

-- Carry the issued treatment to the local UBL renderer for invoices and credits.
CREATE OR REPLACE FUNCTION app.invoice_ubl_source(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('sales.view');
  RETURN (
    SELECT jsonb_build_object(
      'kind',i.kind,'status',i.status,'number',i.number,'year',i.year,'displayNumber',i.display_number,
      'invoiceDate',i.invoice_date,'dueDate',i.due_date,'deliveryDate',i.delivery_date,'currency',i.currency,
      'paymentTermsText',i.payment_terms_text,'sellerLegal',i.seller_legal,'buyerLegal',i.buyer_legal,
      'htCentimes',i.ht_centimes,'vatCentimes',i.vat_centimes,'ttcCentimes',i.ttc_centimes,
      'correctsInvoiceId',i.corrects_invoice_id,'correctedInvoiceDisplayNumber',original.display_number,'correctedInvoiceDate',original.invoice_date,
      'lines',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'lineId',l.id,'position',l.position,'description',l.description,'qty',l.qty::text,'unitUblCode',u.ubl_code,
        'unitPriceCentimes',l.unit_price_centimes,'vatRateBp',l.vat_rate_bp,'htCentimes',l.ht_centimes,'vatCentimes',l.vat_centimes,
        'ttcCentimes',l.ttc_centimes,'vatOutOfScope',l.vat_out_of_scope,'vatExemptionCode','CGI-' || (to_jsonb(l)->>'vat_exemption_article'),
        'vatExemptionNote',CASE WHEN l.vat_rate_bp=0 THEN coalesce(to_jsonb(l)->>'vat_exemption_reference',l.vat_exemption_note) END) ORDER BY l.position)
        FROM public.invoice_lines l LEFT JOIN public.units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=i.company_id AND l.invoice_id=i.id),'[]'),
      'vatTotals',coalesce((SELECT jsonb_agg(jsonb_build_object('vatRateBp',t.vat_rate_bp,'htCentimes',t.ht_centimes,'vatCentimes',t.vat_centimes) ORDER BY t.vat_rate_bp)
        FROM public.invoice_vat_totals t WHERE t.invoice_id=i.id),'[]'),
      'hasUnmappedHoldback',app.ubl_has_holdback(i.id),'rasWithholdings',app.ubl_ras_certificates(i.id))
    FROM public.invoices i LEFT JOIN public.invoices original ON original.company_id=i.company_id AND original.id=i.corrects_invoice_id
    WHERE i.company_id=app.current_company_id() AND i.id=p_id
  );
END $$;
