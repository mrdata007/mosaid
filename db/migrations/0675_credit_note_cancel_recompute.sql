-- 0675: a cancelled credit-note draft no longer shapes the amounts of the other drafts (EPI-008).
--
-- The trade swarm (Épicerie, 2026-11-26) credited 1 bottle at 81,00 DH TTC, 10 % (invoice line of
-- 2 bottles: TTC 162,00, VAT round(16200 x 1000 / 11000) = 1473, HT 14727). Draft A (with a return to
-- stock) showed 73,64 HT / 7,36 TVA = app._line_amounts(1, 8100, 1000, TTC), the invoice rule. Its
-- posting was refused (lot-tracked item), a second draft B was made while A was still a draft, then
-- A was cancelled and B posted at 73,63 HT / 7,37 TVA.
--
-- Cause: app.create_credit_note (0031, lead decision 2) prices a line on the quantity already
-- credited by POSTED AND DRAFT credit notes: B saw A's bottle, so B "completed" the line and took its
-- remainder (14727 - 7364 = 7363, 1473 - 736 = 737). Cancelling A then left B with amounts that only
-- made sense next to A. Nothing rounds differently between draft and posted (posting never rewrites
-- the lines); the remainder was computed against a draft that later disappeared.
--
-- Rule kept (0031): a credit line = amounts(quantity already credited + this quantity) minus what is
-- already credited, and the note that completes the line takes what remains (sum = the invoice line
-- to the centime). Drafts still count when a credit note is created.
-- Added here: when a credit-note DRAFT is cancelled, every other draft that corrects one of its
-- invoice lines is priced again on the credit notes (draft or posted, not cancelled) created before
-- it, in creation order — exactly what create_credit_note would have computed had the cancelled
-- draft never existed. In the swarm case B goes back to 73,64 / 7,36 before anyone confirms it, and
-- posts at 73,64 / 7,36. Posted credit notes are never touched; the header of a re-priced draft is
-- the sum of its lines again (post_credit_note's totals_mismatch check stays true).
--
-- A trigger rather than a restated create_credit_note / post_credit_note / cancel_draft_invoice, so
-- the lanes that restate those bodies (lot returns on credit notes) do not overwrite each other.

CREATE FUNCTION app.tg_credit_note_cancel_reprice() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d record;
    il public.invoice_lines%ROWTYPE;
    prev record;
    a record;
    v_incl boolean;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_touched uuid[] := '{}';
  BEGIN
    FOR d IN
      SELECT l.id, l.invoice_id, l.corrects_line_id, l.qty, l.ht_centimes, l.vat_centimes, l.ttc_centimes, i.created_at
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND i.kind = 'credit_note' AND i.status = 'draft' AND i.id <> NEW.id
         AND l.corrects_line_id IN (SELECT x.corrects_line_id FROM public.invoice_lines x
                                     WHERE x.company_id = NEW.company_id AND x.invoice_id = NEW.id AND x.corrects_line_id IS NOT NULL)
       ORDER BY i.created_at, i.id, l.position
    LOOP
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = NEW.company_id AND x.id = d.corrects_line_id;
      SELECT x.prices_include_vat INTO v_incl FROM public.invoices x WHERE x.company_id = NEW.company_id AND x.id = il.invoice_id;
      -- What create_credit_note counted for this draft, without the cancelled ones (values already re-priced above).
      SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.ht_centimes), 0)::bigint AS ht,
             coalesce(sum(l.vat_centimes), 0)::bigint AS vat, coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
        INTO prev
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND l.corrects_line_id = d.corrects_line_id
         AND i.kind = 'credit_note' AND i.status IN ('draft', 'posted')
         AND (i.created_at, i.id) < (d.created_at, d.invoice_id);
      IF prev.qty + d.qty = il.qty THEN
        v_ht := il.ht_centimes - prev.ht;
        v_vat := il.vat_centimes - prev.vat;
        v_ttc := il.ttc_centimes - prev.ttc;
      ELSE
        SELECT * INTO a FROM app._line_amounts(prev.qty + d.qty, il.unit_price_centimes, il.vat_rate_bp, v_incl);
        v_ht := a.ht - prev.ht;
        v_vat := a.vat - prev.vat;
        v_ttc := a.ttc - prev.ttc;
      END IF;
      -- Never below zero (cannot happen: the amounts grow with the quantity); then the draft is kept as it was.
      IF v_ht >= 0 AND v_vat >= 0 AND v_ttc >= 0
         AND (v_ht, v_vat, v_ttc) IS DISTINCT FROM (d.ht_centimes, d.vat_centimes, d.ttc_centimes) THEN
        UPDATE public.invoice_lines SET ht_centimes = v_ht, vat_centimes = v_vat, ttc_centimes = v_ttc
         WHERE company_id = NEW.company_id AND id = d.id;
        v_touched := v_touched || d.invoice_id;
      END IF;
    END LOOP;
    IF cardinality(v_touched) > 0 THEN
      UPDATE public.invoices x
         SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
        FROM (SELECT l.invoice_id, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                FROM public.invoice_lines l
               WHERE l.company_id = NEW.company_id AND l.invoice_id = ANY (v_touched)
               GROUP BY l.invoice_id) s
       WHERE x.company_id = NEW.company_id AND x.id = s.invoice_id;
    END IF;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.tg_credit_note_cancel_reprice() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_credit_note_cancel_reprice() FROM PUBLIC;

CREATE TRIGGER credit_note_cancel_reprice AFTER UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'cancelled' AND NEW.kind = 'credit_note')
  EXECUTE FUNCTION app.tg_credit_note_cancel_reprice();
