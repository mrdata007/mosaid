-- 1418: Calculateur de devis, phase 2b: the filed annex follows its link (Fable review of #387, A-1).
--
-- The customer-safe annex (1417) is filed with the quote as a Drive document (doc_type calc_annex). When the quote is
-- detached from its calculation (« Détacher du calcul », calc.detach_quote 1403) or its draft is cancelled (the link is
-- released), the quote is edited freely in Ventes and nothing refreshes the annex any more: it would contradict the
-- quote. So the moment the link is released the quote's calc_annex documents go to the Drive bin (restorable, logged),
-- whoever released it and whatever Drive rights that person holds: a trigger, not a client call.
-- No existing function is restated. Only the quote's own calc_annex documents are touched.

CREATE FUNCTION app.tg_calc_annex_detach() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  d record;
BEGIN
  IF OLD.detached_at IS NULL AND NEW.detached_at IS NOT NULL THEN
    FOR d IN
      UPDATE public.drive_documents x
         SET trashed_at = now(), trashed_by = app.current_user_id(), updated_at = now()
       WHERE x.company_id = NEW.company_id AND x.linked_type = 'quote' AND x.linked_id = NEW.quote_id
         AND x.doc_type = 'calc_annex' AND x.trashed_at IS NULL
      RETURNING x.id, x.folder_id
    LOOP
      PERFORM app._drive_log('trash', d.id, d.folder_id, NULL, jsonb_build_object('reason', 'calc_detached'));
    END LOOP;
  END IF;
  RETURN NEW;
END $$;

ALTER FUNCTION app.tg_calc_annex_detach() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_calc_annex_detach() FROM PUBLIC;

CREATE TRIGGER calc_quote_links_annex_detach
  AFTER UPDATE OF detached_at ON public.calc_quote_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_annex_detach();
