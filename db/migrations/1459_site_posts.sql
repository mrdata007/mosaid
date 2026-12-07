-- 1459_site_posts: the « Actualités » blog of the public site mosaid.ma.
--
-- The weekly product posts are written by the n8n workflow 11 (Gemini) and ALSO published as articles on the site
-- (Google search, showing Mosaid off). The public API (POST /v1/public/site-posts, protected by the header X-Mosaid-Key =
-- N8N_SITE_POSTS_KEY; GET /v1/public/site-posts) is the only caller.
--
-- public.site_posts: marketing text only. No company, no person, no personal data (plain text, « • » bullets).
-- Row security ENABLED + FORCED, one policy for app_owner (the definer functions); no privilege and no policy for
-- app_user or app_auth: a signed-in tenant can neither read nor write it.
--
-- Same pattern as the demo requests (0190 / 0191): the public route runs SET LOCAL ROLE app_auth, whose only schema is `auth`, so
-- the two functions live in `auth` (SECURITY DEFINER, owner app_owner, search_path set, EXECUTE revoked from PUBLIC,
-- granted to app_auth only):
--   auth.site_post_upsert(slug, title, body, feature, sources, published_at) -> (slug, created)
--     Idempotent: the same slug with the same title and text is the same post (nothing stored, created = false);
--     the same slug with other content gets the next free slug (-2, -3 ...). Every value is checked again
--     (RAISE 'invalid_input').
--   auth.site_posts_list(limit) -> the published posts only (status = 'published', not dated in the future), newest first.

CREATE TABLE public.site_posts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 80 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  body_text     text NOT NULL CHECK (length(btrim(body_text)) BETWEEN 1 AND 4000),
  feature       text CHECK (feature IS NULL OR feature IN ('tva', 'marches', 'stock', 'pointage', 'tresorerie', 'mobile')),
  source_names  text CHECK (source_names IS NULL OR length(source_names) <= 500),
  published_at  timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'hidden')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_posts_published_idx ON public.site_posts (published_at DESC) WHERE status = 'published';

ALTER TABLE public.site_posts OWNER TO app_owner;
ALTER TABLE public.site_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_posts FORCE ROW LEVEL SECURITY;
CREATE POLICY site_posts_owner ON public.site_posts FOR ALL TO app_owner USING (true) WITH CHECK (true);
REVOKE ALL ON public.site_posts FROM PUBLIC;
REVOKE ALL ON public.site_posts FROM app_user;
REVOKE ALL ON public.site_posts FROM app_auth;

CREATE FUNCTION auth.site_post_upsert(
  p_slug text, p_title text, p_body text, p_feature text, p_sources text, p_published_at timestamptz
) RETURNS TABLE (slug text, created boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_base text := btrim(coalesce(p_slug, ''));
    v_title text := btrim(coalesce(p_title, ''));
    v_body text := btrim(coalesce(p_body, ''));
    v_feature text := nullif(btrim(coalesce(p_feature, '')), '');
    v_sources text := nullif(btrim(coalesce(p_sources, '')), '');
    v_try text;
    v_n integer := 1;
    v_row public.site_posts;
  BEGIN
    IF length(v_base) NOT BETWEEN 1 AND 70 OR v_base !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
       OR length(v_title) NOT BETWEEN 1 AND 120
       OR length(v_body) NOT BETWEEN 1 AND 4000
       OR (v_feature IS NOT NULL AND v_feature NOT IN ('tva', 'marches', 'stock', 'pointage', 'tresorerie', 'mobile'))
       OR (v_sources IS NOT NULL AND length(v_sources) > 500) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- Two identical posts at the same moment (an n8n retry): the second waits here, then sees the first.
    PERFORM pg_advisory_xact_lock(hashtext('site_post:' || v_base));

    LOOP
      v_try := CASE WHEN v_n = 1 THEN v_base ELSE v_base || '-' || v_n END;
      SELECT * INTO v_row FROM public.site_posts s WHERE s.slug = v_try;
      IF NOT FOUND THEN
        INSERT INTO public.site_posts (slug, title, body_text, feature, source_names, published_at)
        VALUES (v_try, v_title, v_body, v_feature, v_sources, coalesce(p_published_at, now()));
        RETURN QUERY SELECT v_try, true;
        RETURN;
      END IF;
      IF v_row.title = v_title AND v_row.body_text = v_body THEN
        RETURN QUERY SELECT v_try, false;
        RETURN;
      END IF;
      v_n := v_n + 1;
      IF v_n > 50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
    END LOOP;
  END;
  $$;

CREATE FUNCTION auth.site_posts_list(p_limit integer)
  RETURNS TABLE (slug text, title text, body_text text, feature text, source_names text, published_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT s.slug, s.title, s.body_text, s.feature, s.source_names, s.published_at
      FROM public.site_posts s
     WHERE s.status = 'published' AND s.published_at <= now()
     ORDER BY s.published_at DESC, s.slug
     LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
  $$;

ALTER FUNCTION auth.site_post_upsert(text, text, text, text, text, timestamptz) OWNER TO app_owner;
ALTER FUNCTION auth.site_posts_list(integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.site_post_upsert(text, text, text, text, text, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.site_posts_list(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.site_post_upsert(text, text, text, text, text, timestamptz) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.site_posts_list(integer) TO app_auth;
