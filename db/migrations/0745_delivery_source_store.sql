-- 0745: W3-D (GA-07) — Delivery note source store (create + draft update).
--
-- 1. app._create_delivery_note (restated from 0561): when p_location_id is given, require an active,
--    non-damaged store of the company (invalid_movement if inactive or damaged; not_found if missing
--    or a site store the caller may not see).
-- 2. app.update_delivery_note_location(delivery_note_id, location_id): changes the source store of a
--    DRAFT delivery note (sales.manage or sales.post). NULL resets to the active default warehouse.
--    Refused on posted / cancelled notes (already_decided), inactive / damaged stores (invalid_movement),
--    unknown or hidden site stores (not_found), or missing active default warehouse (no_default_location).

CREATE OR REPLACE FUNCTION app._create_delivery_note(
  p_customer_id uuid,
  p_lines jsonb,
  p_sales_order_id uuid,
  p_project_id uuid,
  p_location_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    o public.sales_orders%ROWTYPE;
    v_project uuid := p_project_id;
    v_location uuid;
    v_loc_active boolean;
    v_loc_kind app.location_kind;
    v_loc_project uuid;
    v_id uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_sales_order_id IS NOT NULL THEN
      SELECT * INTO o FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_sales_order_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF o.customer_id <> p_customer_id THEN
        RAISE EXCEPTION 'partner_mismatch';
      END IF;
      IF o.status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_project := coalesce(v_project, o.project_id);
    END IF;
    PERFORM app._require_open_project(v_project);
    IF p_location_id IS NOT NULL THEN
      SELECT l.id, l.active, l.kind, l.project_id
        INTO v_location, v_loc_active, v_loc_kind, v_loc_project
        FROM public.locations l
       WHERE l.company_id = v_company AND l.id = p_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_loc_kind = 'site' AND NOT app.can_see_site(v_loc_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT v_loc_active OR v_loc_kind = 'damaged' THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSE
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.delivery_notes (company_id, customer_id, sales_order_id, project_id, delivery_date, location_id, created_by)
    VALUES (v_company, p_customer_id, p_sales_order_id, v_project, app.today(), v_location, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._insert_delivery_lines(v_id, p_sales_order_id, p_lines);
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app._create_delivery_note(uuid, jsonb, uuid, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._create_delivery_note(uuid, jsonb, uuid, uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.update_delivery_note_location(
  p_delivery_note_id uuid,
  p_location_id uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    d public.delivery_notes%ROWTYPE;
    v_location uuid;
    v_loc_active boolean;
    v_loc_kind app.location_kind;
    v_loc_project uuid;
  BEGIN
    PERFORM app.require_any_permission(ARRAY['sales.manage', 'sales.post']);
    SELECT * INTO d
      FROM public.delivery_notes x
     WHERE x.company_id = v_company AND x.id = p_delivery_note_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_location_id IS NOT NULL THEN
      SELECT l.id, l.active, l.kind, l.project_id
        INTO v_location, v_loc_active, v_loc_kind, v_loc_project
        FROM public.locations l
       WHERE l.company_id = v_company AND l.id = p_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_loc_kind = 'site' AND NOT app.can_see_site(v_loc_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT v_loc_active OR v_loc_kind = 'damaged' THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSE
      SELECT l.id INTO v_location
        FROM public.locations l
       WHERE l.company_id = v_company AND l.is_default AND l.active;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
    END IF;
    UPDATE public.delivery_notes
       SET location_id = v_location
     WHERE id = d.id;
  END
  $$;

ALTER FUNCTION app.update_delivery_note_location(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.update_delivery_note_location(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_delivery_note_location(uuid, uuid) TO app_user;
