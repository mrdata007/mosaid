-- 0662 (W2-B, BTP-010): the Vérification queue's "Objet" for the subjects without a partner.
--
-- app.text_checks_page (0581) filled partnerName for customers / suppliers and the bill for a supplier
-- invoice only: a worker identity, a bid, a caution, a qualification, contract terms, a décompte or a
-- first invoice showed an empty "Objet". Each row now carries subjectLabel:
--   worker_identity        the worker's name in the check's snapshot (what the Checker compares)
--   tender_bid             snapshot reference — object
--   guarantee              its tender's reference (tenders.view) or its contract's number
--                          (contracts.view) — snapshot bank
--   company_qualification  snapshot qualification label — certificate number
--   contract_terms         snapshot number — object
--   decompte_approved      contract number — n° (snapshot number); NULL without contracts.view
--   invoice                the snapshot customer's name (partners.view, as partnerName)
-- 160 characters at most; NULL when nothing is known. The function is SECURITY DEFINER (0581), so every
-- live read above is gated on the caller's own permission code. checks.waiting (api registry) computes
-- the same label as app_user (row security). Body of 0581 otherwise unchanged.

CREATE FUNCTION app._text_check_subject_label(k public.text_checks) RETURNS text
LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT nullif(left(CASE k.subject_type
    WHEN 'worker_identity' THEN k.snapshot ->> 'display_name'
    WHEN 'tender_bid' THEN concat_ws(' — ', k.snapshot ->> 'reference', k.snapshot ->> 'object')
    WHEN 'guarantee' THEN concat_ws(' — ',
      coalesce(
        (SELECT t.reference FROM public.guarantees g JOIN public.tenders t ON t.company_id = g.company_id AND t.id = g.tender_id
          WHERE g.company_id = k.company_id AND g.id = k.subject_id AND app.has_permission('tenders.view')),
        (SELECT c.number FROM public.guarantees g JOIN public.contracts c ON c.company_id = g.company_id AND c.id = g.contract_id
          WHERE g.company_id = k.company_id AND g.id = k.subject_id AND app.has_permission('contracts.view'))),
      k.snapshot ->> 'bank')
    WHEN 'company_qualification' THEN concat_ws(' — ', k.snapshot ->> 'qualification_label', k.snapshot ->> 'certificate_no')
    WHEN 'contract_terms' THEN concat_ws(' — ', k.snapshot ->> 'number', k.snapshot ->> 'object')
    WHEN 'decompte_approved' THEN
      (SELECT c.number || ' — n° ' || (k.snapshot ->> 'number')
         FROM public.decomptes d JOIN public.contracts c ON c.company_id = d.company_id AND c.id = d.contract_id
        WHERE d.company_id = k.company_id AND d.id = k.subject_id AND app.has_permission('contracts.view'))
    WHEN 'invoice' THEN
      (SELECT cu.name FROM public.customers cu
        WHERE cu.company_id = k.company_id AND cu.id::text = k.snapshot ->> 'customer_id' AND app.has_permission('partners.view'))
  END, 160), '')
$$;
ALTER FUNCTION app._text_check_subject_label(public.text_checks) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._text_check_subject_label(public.text_checks) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.text_checks_page(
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
      'subjectLabel', app._text_check_subject_label(k),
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
