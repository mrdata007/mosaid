-- The private, inlinable query keeps pages, facet counts and bulk selection on the same filters.
CREATE FUNCTION app._text_checks_filtered(
  p_status text, p_types text[], p_requester uuid, p_age text, p_decision text, p_decider uuid,
  p_from date, p_to date, p_search text
) RETURNS TABLE (k public.text_checks, partner_name text)
LANGUAGE sql STABLE AS $$
  SELECT k, coalesce(c.name, s.name)
  FROM public.text_checks k
  LEFT JOIN public.customers c ON k.subject_type = 'customer' AND c.company_id = k.company_id AND c.id = k.subject_id
    AND (SELECT app.has_permission('partners.view'))
  LEFT JOIN public.suppliers s ON k.subject_type = 'supplier' AND s.company_id = k.company_id AND s.id = k.subject_id
    AND (SELECT app.has_permission('partners.view'))
  WHERE k.company_id = (SELECT app.current_company_id())
    AND (k.subject_type NOT IN ('tender_bid','guarantee','company_qualification','contract_terms','decompte_approved')
         OR ((SELECT app.construction_pack_on()) AND (SELECT app.company_plan_tier()) = 'marches'))
    AND ((p_status = 'waiting' AND k.status = 'waiting')
         OR (p_status = 'decided' AND k.status <> 'waiting' AND k.decided_at IS NOT NULL))
    AND (p_types IS NULL OR k.subject_type = ANY(p_types)
         OR ('unknown' = ANY(p_types) AND k.subject_type NOT IN ('customer','supplier','invoice','supplier_invoice',
           'company_legal','worker_identity','tender_bid','guarantee','company_qualification','contract_terms','decompte_approved')))
    AND (p_requester IS NULL OR k.requested_by = p_requester)
    AND (p_age IS NULL OR CASE p_age
         WHEN 'today' THEN k.requested_at > now() - interval '24 hours'
         WHEN 'over3' THEN k.requested_at <= now() - interval '72 hours'
         WHEN 'over7' THEN k.requested_at <= now() - interval '168 hours' ELSE false END)
    AND (p_decision IS NULL OR k.status::text = p_decision)
    AND (p_decider IS NULL OR k.decided_by = p_decider)
    AND (p_from IS NULL OR k.decided_at >= (p_from::timestamp AT TIME ZONE 'Africa/Casablanca'))
    AND (p_to IS NULL OR k.decided_at < ((p_to + 1)::timestamp AT TIME ZONE 'Africa/Casablanca'))
    AND (nullif(btrim(p_search), '') IS NULL OR
         strpos(lower(coalesce(c.name, s.name, '')), lower(btrim(p_search))) > 0 OR
         (k.subject_type = 'supplier_invoice' AND
          strpos(lower(coalesce(k.snapshot ->> 'supplier_ref','')), lower(btrim(p_search))) > 0))
$$;

-- Only the selected page carries bill snapshots. A checker can compare them with checks.get.
CREATE FUNCTION app._text_check_page_bill(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = app, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'supplierName', s->>'supplier_name', 'supplierRef', s->>'supplier_ref', 'invoiceDate', s->>'invoice_date',
    'totalCentimes', (s->>'total_centimes')::bigint, 'vatCentimes', (s->>'vat_centimes')::bigint,
    'fileAttached', coalesce((s->>'file_attached')::boolean,false),
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'description', l->>'description', 'qty', l->>'qty', 'unitPriceCentimes', (l->>'unit_price_centimes')::bigint,
      'vatCentimes', (l->>'vat_centimes')::bigint, 'vatRateBp', (l->>'vat_rate_bp')::int,
      'lineTotalCentimes', (l->>'line_total_centimes')::bigint) ORDER BY n)
      FROM jsonb_array_elements(s->'lines') WITH ORDINALITY AS e(l,n)), '[]'::jsonb))
    || CASE WHEN s->>'kind' = 'credit_note' AND s->>'credit_note_reason' IS NOT NULL
       THEN jsonb_build_object('creditNoteReason', s->>'credit_note_reason') ELSE '{}'::jsonb END
$$;

CREATE FUNCTION app.text_checks_page(
  p_status text, p_types text[], p_requester uuid, p_age text, p_decision text, p_decider uuid,
  p_from date, p_to date, p_search text, p_sort text, p_offset integer, p_limit integer
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  answer jsonb;
BEGIN
  PERFORM app.require_permission('text.check');
  IF p_status NOT IN ('waiting','decided') OR p_sort NOT IN ('asc','desc')
     OR p_offset < 0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 80 OR length(p_search) > 100 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  WITH matches AS MATERIALIZED (
    SELECT (f.k).id, (f.k).subject_type, (f.k).requested_by, (f.k).decided_by, f.partner_name,
           CASE WHEN p_status = 'waiting' THEN (f.k).requested_at ELSE (f.k).decided_at END AS sort_at
      FROM app._text_checks_filtered(p_status,p_types,p_requester,p_age,p_decision,p_decider,p_from,p_to,p_search) f
  ), slice AS (
    SELECT * FROM matches ORDER BY CASE WHEN p_sort = 'asc' THEN sort_at END ASC,
      CASE WHEN p_sort = 'desc' THEN sort_at END DESC, id LIMIT p_limit OFFSET p_offset
  ), page_rows AS (
    SELECT m.sort_at, m.id, jsonb_build_object(
      'id', k.id, 'subjectType', k.subject_type, 'subjectId', k.subject_id, 'subjectRev', k.subject_rev,
      'status', k.status, 'requestedAt', k.requested_at, 'requestedBy', k.requested_by, 'requestedByName', u.display_name,
      'decidedAt', k.decided_at, 'decidedBy', k.decided_by, 'decidedByName', d.display_name, 'note', k.note,
      'batchSize', b.asked, 'partnerName', m.partner_name,
      'selfApproved', k.decided_by IS NOT NULL AND (k.decided_by = k.requested_by OR (k.subject_type = 'supplier_invoice' AND EXISTS (
        SELECT 1 FROM public.supplier_invoices si WHERE si.company_id=k.company_id AND si.id=k.subject_id AND si.proposed_by=k.decided_by))),
      'bill', CASE WHEN k.subject_type = 'supplier_invoice' THEN app._text_check_page_bill(k.snapshot) END
    ) AS row
    FROM slice m JOIN public.text_checks k ON k.id = m.id
    LEFT JOIN public.memberships um ON um.company_id = k.company_id AND um.user_id = k.requested_by
    LEFT JOIN public.users u ON u.id = um.user_id
    LEFT JOIN public.memberships dm ON dm.company_id = k.company_id AND dm.user_id = k.decided_by
    LEFT JOIN public.users d ON d.id = dm.user_id
    LEFT JOIN public.text_check_batches b ON b.company_id = k.company_id AND b.id = k.batch_id
  ), types AS (
    SELECT subject_type AS type, count(*) AS count FROM matches GROUP BY subject_type
  ), requesters AS (
    SELECT requested_by AS id, count(*) AS count FROM matches GROUP BY requested_by
  ), deciders AS (
    SELECT decided_by AS id, count(*) AS count FROM matches WHERE decided_by IS NOT NULL GROUP BY decided_by
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM matches),
    'rows', coalesce((SELECT jsonb_agg(row ORDER BY CASE WHEN p_sort='asc' THEN sort_at END ASC,
      CASE WHEN p_sort='desc' THEN sort_at END DESC, id) FROM page_rows), '[]'::jsonb),
    'facets', jsonb_build_object(
      'types', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.type) FROM types t), '[]'::jsonb),
      'requesters', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', u.display_name, 'count', t.count)
         ORDER BY u.display_name, t.id) FROM requesters t LEFT JOIN public.memberships m ON m.company_id = app.current_company_id() AND m.user_id = t.id
         LEFT JOIN public.users u ON u.id = m.user_id), '[]'::jsonb),
      'deciders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', u.display_name, 'count', t.count)
         ORDER BY u.display_name, t.id) FROM deciders t LEFT JOIN public.memberships m ON m.company_id = app.current_company_id() AND m.user_id = t.id
         LEFT JOIN public.users u ON u.id = m.user_id), '[]'::jsonb)))
    INTO answer;
  RETURN answer;
END
$$;

CREATE FUNCTION app.text_checks_count() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('text.check');
  RETURN (SELECT count(*) FROM app._text_checks_filtered('waiting',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL));
END
$$;

CREATE FUNCTION app.text_checks_bulk_ids(
  p_status text, p_types text[], p_requester uuid, p_age text, p_decision text, p_decider uuid,
  p_from date, p_to date, p_search text, p_sort text
) RETURNS TABLE (id uuid, subject_rev integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('text.check');
  RETURN QUERY SELECT (f.k).id, (f.k).subject_rev
    FROM app._text_checks_filtered(p_status,p_types,p_requester,p_age,p_decision,p_decider,p_from,p_to,p_search) f
    WHERE (f.k).status = 'waiting' AND (f.k).subject_type IN ('customer','supplier')
    ORDER BY CASE WHEN p_sort='asc' THEN (f.k).requested_at END ASC,
      CASE WHEN p_sort='desc' THEN (f.k).requested_at END DESC, (f.k).id LIMIT 2000;
END
$$;

ALTER FUNCTION app._text_check_page_bill(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._text_check_page_bill(jsonb) FROM PUBLIC;
ALTER FUNCTION app._text_checks_filtered(text,text[],uuid,text,text,uuid,date,date,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._text_checks_filtered(text,text[],uuid,text,text,uuid,date,date,text) FROM PUBLIC;
ALTER FUNCTION app.text_checks_page(text,text[],uuid,text,text,uuid,date,date,text,text,integer,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.text_checks_page(text,text[],uuid,text,text,uuid,date,date,text,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_checks_page(text,text[],uuid,text,text,uuid,date,date,text,text,integer,integer) TO app_user;
ALTER FUNCTION app.text_checks_count() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.text_checks_count() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_checks_count() TO app_user;
ALTER FUNCTION app.text_checks_bulk_ids(text,text[],uuid,text,text,uuid,date,date,text,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.text_checks_bulk_ids(text,text[],uuid,text,text,uuid,date,date,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_checks_bulk_ids(text,text[],uuid,text,text,uuid,date,date,text,text) TO app_user;
